import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { posix } from 'node:path';
import { createHash } from 'node:crypto';
import { createDiagnostics, prepareDiagnostics } from './skill-diagnostics.mjs';

const table = JSON.parse(readFileSync(new URL('diagnostic-codes.json', import.meta.url), 'utf8'));
const python = new URL('skill_diagnostics.py', import.meta.url);
const pythonImport = "from pathlib import Path as _DiagnosticPath\nfrom runpy import run_path as _load_diagnostics\nskill_failure, SkillArgumentParser = _load_diagnostics(\n    str(_DiagnosticPath(__file__).resolve().parents[2] / \"tools\" / \"skill_diagnostics.py\")\n)[\"prepare_diagnostics\"](__file__, __name__)\n\n";
const diagnosticPath = 'trelio-diagnostics.json';
const scenarios = {
  missing_dependency: 'SKILL_DEPENDENCY_MISSING', access_denied: 'SKILL_ACCESS_DENIED',
  expired_session: 'SKILL_SESSION_EXPIRED', provider_5xx: 'SKILL_HTTP_5XX',
  timeout: 'SKILL_REQUEST_TIMEOUT', malformed_result: 'SKILL_RESULT_MALFORMED',
  process_failure: 'SKILL_PROCESS_START_FAILED', ambiguous_mutation: 'SKILL_MUTATION_REPLY_LOST',
};

function content(source) {
  const bytes = Buffer.from(source);
  return { sha256: createHash('sha256').update(bytes).digest('hex'), contentBase64: bytes.toString('base64') };
}

function pythonEvidence(config) {
  // Выполняем только собственный стандартный сериализатор, без импорта
  // собираемого провайдера, без release inputs и без пользовательского HOME.
  const driver = 'import json,runpy,sys\nrunpy.run_path(sys.argv[1])["prepare_diagnostics"]("", "", json.load(sys.stdin), probe=True)';
  const { status, stdout } = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
    ['-I', '-B', '-c', driver, fileURLToPath(python)], {
      encoding: 'utf8', input: JSON.stringify(config), maxBuffer: 65536, timeout: 15000,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    });
  if (status !== 0) throw Error('Python diagnostic serializer failed');
  return JSON.parse(stdout);
}

export function validateDiagnosticTests(proof, version) {
  if (proof?.contract !== 'trelio.skill-diagnostic/v1' || proof.mode !== 'diagnose'
    || !proof.readOnly || !proof.redaction || !proof.bounded || Buffer.byteLength(JSON.stringify(proof)) > 65536)
    throw Error('Invalid skill diagnostic evidence');
  for (const [scenario, code] of Object.entries(scenarios)) {
    const result = proof.tests?.[scenario];
    if (result?.code !== code || result.versions.skill !== version || result.contract !== proof.contract
        || !result.checks.some(check => check.result === 'failed') || !result.recovery.diagnosticComplete
        || scenario === 'provider_5xx' && result.evidence.httpStatus !== 503
        || scenario === 'timeout' && result.evidence.timedOut !== true
        || scenario === 'ambiguous_mutation' && (result.operationKind !== 'write'
          || result.outcome !== 'unknown' || result.recovery.retry !== 'forbidden'))
      throw Error('Missing or incorrect skill diagnostic scenario: ' + scenario);
  }
}

// Исходные CLI импортируют общий модуль из tools. В подписанном пакете
// заменяем ровно этот импорт и включаем только словарь выбранного адаптера.
// Сборка вычисляет хеши уже после подстановки. Существующие опубликованные
// пакеты и capability-модель не меняются. Проверка CLI выполняется в CI.
export function attachDiagnostics(definition, files, seen) {
  if (seen.has(diagnosticPath)) throw Error('Reserved trelio-diagnostics.json must be generated from the serializer');
  const skill = definition.runtime.version;
  const config = { skill, codes: table[definition.catalogSlug] ?? [],
    evidencePath: posix.relative(posix.dirname(definition.entrypointPath), diagnosticPath) };
  const entry = files.find(f => f.path === definition.entrypointPath);
  const source = f => Buffer.from(f.contentBase64, 'base64').toString('utf8').replaceAll('\r\n', '\n');
  const cli = source(entry);
  let evidence;
  if (definition.runtime.entrypoint.interpreter === 'node') {
    const hook = /^import \{ prepareDiagnostics \} from '(?:\.\.\/){1,2}tools\/skill-diagnostics\.mjs';\nconst skillFailure = prepareDiagnostics\(import\.meta\.url\);$/mu;
    if (!hook.test(cli) || !cli.includes('skillFailure(')) throw Error('Missing Node skill diagnostics');
    const inline = [createDiagnostics, prepareDiagnostics, 'const skillFailure = prepareDiagnostics(import.meta.url, '
      + JSON.stringify(config) + ');'].join('\n').replaceAll('\r\n', '\n');
    Object.assign(entry, content(cli.replace(hook, () => inline)));
    evidence = createDiagnostics(config).diagnose();
  } else if (definition.runtime.entrypoint.interpreter === 'python') {
    const modules = files.filter(f => f.path.endsWith('.py') && source(f).includes(pythonImport));
    if (!modules.includes(entry) || !modules.some(f => source(f).includes('skill_failure(')))
      throw Error('Missing Python skill diagnostics');
    const inline = readFileSync(python, 'utf8').replaceAll('\r\n', '\n')
      + '\nskill_failure, SkillArgumentParser = prepare_diagnostics(__file__, __name__, ' + JSON.stringify(config) + ')\n\n';
    for (const file of modules) Object.assign(file, content(source(file).replace(pythonImport, () => inline)));
    evidence = pythonEvidence(config);
  } else throw Error('A native entrypoint needs verified serializer evidence');
  validateDiagnosticTests(evidence, skill);
  files.push({ path: diagnosticPath, mode: 0o644, ...content(JSON.stringify(evidence)) });
}
