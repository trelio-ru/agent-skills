// Эта функция попадает в подписанный CLI вместе с его собственным словарём.
// Функция не захватывает переменные сборщика. В частности, не копирует его
// окружение, пути, имя аккаунта, входные параметры и исходный текст исключения.
export function createDiagnostics({ skill, codes }, host = null, platform = 'unknown') {
  const contract = 'trelio.skill-diagnostic/v1';
  const versions = {
    skill,
    host: typeof host === 'string' && /^\d+\.\d+\.\d+$/u.test(host) ? host : null,
    platform: ['linux', 'darwin', 'win32'].includes(platform) ? platform : 'unknown',
  };
  const transport = new Map([
    ['ERR_MODULE_NOT_FOUND', 'SKILL_DEPENDENCY_MISSING'], ['MODULE_NOT_FOUND', 'SKILL_DEPENDENCY_MISSING'],
    ['ENOENT', 'SKILL_FILE_NOT_FOUND'], ['EACCES', 'SKILL_ACCESS_DENIED'], ['EPERM', 'SKILL_ACCESS_DENIED'],
    ['ETIMEDOUT', 'SKILL_REQUEST_TIMEOUT'], ['ECONNREFUSED', 'SKILL_CONNECTION_REFUSED'],
    ['ECONNRESET', 'SKILL_CONNECTION_RESET'], ['ENOTFOUND', 'SKILL_DNS_LOOKUP_FAILED'],
    ['EAI_AGAIN', 'SKILL_DNS_LOOKUP_FAILED'],
  ]);
  const browserReasons = new Map([
    ['stale_frame', 'SKILL_BROWSER_STALE_FRAME'], ['session_busy', 'SKILL_SESSION_BUSY'],
    ['browser_process_lost', 'SKILL_BROWSER_PROCESS_LOST'], ['authentication_required', 'SKILL_AUTHENTICATION_REQUIRED'],
    ['lease_expired', 'SKILL_SESSION_EXPIRED'], ['session_expired', 'SKILL_SESSION_EXPIRED'],
    ['invalid_input', 'SKILL_ARGUMENTS_INVALID'], ['invalid_response', 'SKILL_RESULT_MALFORMED'],
  ]);
  function failure(frame, cause) {
    // Сохранить подробное заключение самого адаптера, включая неизвестный
    // результат записи, проверку исполнения и успешную работу до сбоя cleanup.
    // В частности, нельзя считать разрешением на повтор успешный HTTP-ответ.
    const previous = frame.diagnostic?.contract === contract ? frame.diagnostic : undefined;
    const startupDetail = cause?.causeCode || cause?.code === 'browser_spawn_failed' ? cause
      : frame.browser?.detail ?? (!previous ? frame.diagnostic : undefined);
    const reason = frame.reason ?? frame.browserReason ?? frame.browser?.reason;
    // Только типизированные адаптеры с полем error вместо code передают
    // эту строку явно. Не классифицируем текст исключения другого адаптера.
    const legacy = cause?.code && frame.error === cause.code ? cause.code : undefined;
    const raw = previous?.code ?? frame.code ?? frame.errorCode ?? frame.error_code ?? legacy;
    const token = typeof raw === 'string' && /^(?:[a-z][a-z0-9_]*|[A-Z][A-Z0-9_]*)$/u.test(raw)
      ? raw.toUpperCase() : '';
    const status = previous?.evidence?.httpStatus ?? frame.httpStatus ?? frame.details?.httpStatus
      ?? frame.browser?.httpStatus ?? cause?.httpStatus;
    const timedOut = previous?.evidence?.timedOut === true || cause?.code === 'ETIMEDOUT' || cause?.name === 'TimeoutError';
    const evidence = Number.isInteger(status) && status >= 400 && status <= 599 ? { httpStatus: status } : {};
    if (timedOut || startupDetail?.causeCode === 'ETIMEDOUT') evidence.timedOut = true;
    let code = codes.includes(token) ? token : undefined;
    if (!code && cause?.syscall === 'spawn') code = 'SKILL_PROCESS_START_FAILED';
    if (!code && cause?.code === 'ECONNRESET' && frame.writeAttempted === true) code = 'SKILL_MUTATION_REPLY_LOST';
    // Код причины от браузера точнее общей фазы запуска. Сырые details
    // не передаются наружу, из них выбирается только известная константа.
    code ??= transport.get(startupDetail?.causeCode);
    if (!code && startupDetail?.stage === 'redirect' && startupDetail.code === 'origin_not_allowed') code = 'SKILL_REDIRECT_BLOCKED';
    if (!code && startupDetail?.code === 'browser_spawn_failed') code = 'SKILL_BROWSER_SPAWN_FAILED';
    if (!code && startupDetail?.code === 'browser_exited') code = 'SKILL_BROWSER_PROCESS_LOST';
    code ??= browserReasons.get(reason);
    if (!code && evidence.httpStatus) code = status === 401 ? 'SKILL_HTTP_401' : status === 403 ? 'SKILL_HTTP_403'
      : status >= 500 ? 'SKILL_HTTP_5XX' : 'SKILL_HTTP_4XX';
    if (!code && timedOut) code = 'SKILL_REQUEST_TIMEOUT';
    code ??= transport.get(cause?.code);
    // Любой непризнанный отказ остаётся видимым пробелом. Не приписываем
    // библиотеке вымышленный сбой только из-за ненулевого кода завершения.
    if (!code) return frame.schemaVersion === 1 && frame.state === 'error' ? frame : { ...frame, ok: false };
    if (previous?.contract === contract && previous.code === code) return { ...frame, ok: false, code };
    const invalid = code === 'SKILL_ARGUMENTS_INVALID' || /(?:COMMAND_INVALID|INVALID_COMMAND|INVALID_INPUT|INPUT_INVALID|UNKNOWN_COMMAND)$/u.test(code);
    const access = ['SKILL_ACCESS_DENIED', 'SKILL_SESSION_EXPIRED', 'SKILL_AUTHENTICATION_REQUIRED', 'SKILL_HTTP_401', 'SKILL_HTTP_403'].includes(code);
    const startup = startupDetail?.code === 'browser_spawn_failed' || startupDetail?.stage === 'browser_spawn' || ['SKILL_PROCESS_START_FAILED', 'SKILL_DEPENDENCY_MISSING', 'SKILL_BROWSER_SPAWN_FAILED'].includes(code);
    const response = evidence.httpStatus || code === 'SKILL_RESULT_MALFORMED';
    const stage = invalid ? 'preflight' : startup ? 'startup' : response ? 'response'
      : code === 'SKILL_SESSION_EXPIRED' ? 'authentication' : 'request';
    // Когда о dispatch ничего не известно, сохраняем запрет повтора. Имя
    // исходной операции из argv не используем даже при совпадении с шаблоном.
    const operationKind = previous?.operationKind ?? (invalid || startup ? 'read' : 'write');
    const diagnostic = {
      contract, code, category: invalid ? 'validation' : access ? 'access' : response ? 'provider' : 'runtime',
      operationKind, operation: previous?.operation ?? 'skill_run', stage: startup ? 'startup' : previous?.stage ?? stage,
      outcome: previous?.outcome ?? frame.outcome ?? (invalid || startup ? 'not_dispatched' : 'unknown'),
      checks: [...(previous?.checks ?? []), { check: startup ? 'SKILL_STARTUP' : 'SKILL_EXECUTION', result: 'failed', code }],
      evidence, versions: previous?.versions ?? versions,
      recovery: { action: previous?.recovery.action ?? (invalid ? 'none' : startup ? 'report' : 'read_status'), retry: 'forbidden', diagnosticComplete: true },
    };
    // Существующие сценарии восстановления сравнивают lower_snake побайтно.
    // Диагностический контракт использует верхний регистр того же кода.
    const publicCode = frame.code === code.toLowerCase() ? frame.code : code;
    return { ...frame, ok: false, code: publicCode, diagnostic };
  }

  // Один и тот же обработчик сериализует фактический отказ и синтетические
  // сценарии сборки. Пробы не запускают провайдера и не проверяют личный вход.
  function diagnose() {
    const samples = {
      missing_dependency: [{}, { code: 'ERR_MODULE_NOT_FOUND' }],
      access_denied: [{}, { code: 'EACCES' }],
      expired_session: [{ reason: 'session_expired' }],
      provider_5xx: [{ httpStatus: 503 }],
      timeout: [{}, { code: 'ETIMEDOUT' }],
      malformed_result: [{ reason: 'invalid_response' }],
      process_failure: [{}, { syscall: 'spawn', code: 'ENOENT' }],
      ambiguous_mutation: [{ writeAttempted: true }, { code: 'ECONNRESET' }],
    };
    const tests = {};
    for (const [name, args] of Object.entries(samples)) {
      const frame = failure(...args);
      tests[name] = frame.diagnostic;
    }
    return { contract, mode: 'diagnose', readOnly: true, bounded: true, redaction: true, tests };
  }
  return { failure, diagnose, versions };
}

// В исходниках конфигурация приходит из release.json, в установленном пакете
// сборщик подставляет проверенные значения до вычисления хеша entrypoint.
export function prepareDiagnostics(url, supplied) {
  const { readFileSync, realpathSync, writeSync } = process.getBuiltinModule('node:fs');
  let config = supplied;
  if (!config) {
    const releasePath = new URL(url.includes('/scripts/') ? '../release.json' : 'release.json', url);
    const { release, runtime } = JSON.parse(readFileSync(releasePath, 'utf8'));
    const table = JSON.parse(readFileSync(new URL('diagnostic-codes.json', import.meta.url), 'utf8'));
    config = { skill: runtime.version, codes: table[release.catalogSlug ?? release.skillId] };
  }
  const serializer = createDiagnostics(config, process.env.TRELIO_HOST_RUNTIME_VERSION, process.platform);
  if (process.argv.length === 3 && process.argv[2] === 'diagnose' && realpathSync(process.argv[1]) === realpathSync(new URL(url))) {
    // Синхронная запись одного ограниченного документа позволяет закончить
    // диагностику до разбора бизнес-команды, запросов, открытия форм и записи.
    const actual = createDiagnostics(config).diagnose();
    let verified = true;
    if (supplied) {
      try {
        const expected = readFileSync(new URL(config.evidencePath, url), 'utf8');
        verified = expected === JSON.stringify(actual);
      } catch { verified = false; }
    }
    // Матрица содержит искусственные сбои для проверки сериализатора.
    // Не приписываем их пользователю и не заявляем об исправности аккаунта.
    const result = verified ? { ok: true, contract: actual.contract, operation: 'diagnose',
      versions: serializer.versions, checks: [{ check: 'DIAGNOSTIC_SERIALIZER', result: 'passed' },
        { check: 'PROVIDER', result: 'not_checked' }] } : serializer.failure({ reason: 'invalid_response' });
    writeSync(1, JSON.stringify(result) + '\n');
    process.exit(verified ? 0 : 1);
  }
  return serializer.failure;
}
