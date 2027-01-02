import { parallelSessionRuntime, requireThat, RuntimeError } from './core.mjs';

const COMPLETE = new Set(['ready', 'configured', 'forgotten', 'authorized', 'closed', 'failed', 'authorization_failed']);

// Хост уже различает недопустимый адрес и неготовую сессию. Уточнение
// относится к конкретному переходу в этом браузере, как и причины остановки
// на PIN. Не выдаём цель запроса, параметры возврата или тело ошибки.
export function cabinetFailureReason(error, cabinetReturn) {
  if (error === 'unexpected_provider_origin' && cabinetReturn === 'blocked') return 'auth_navigation_blocked';
  if (error === 'session_not_ready' && cabinetReturn === 'checking') return 'bank_return_unverified';
  return null;
}

// Статус описывает наблюдение, а не предполагаемое действие банка. Только
// распознанная форма кода допускает подсказку о его вводе. В остальных случаях
// агент не должен придумывать подтверждение по одному признаку user_required.
export function manualLoginAction(reason, delegated) {
  switch (reason) {
    case 'quick_pin_unavailable':
      return 'Предложение быстрого входа осталось открытым. Если доступно «Не сейчас», выберите его без установки кода, затем вызовите resume.';
    case 'quick_pin_result_unresolved':
      return 'После «Не сейчас» переход не завершился. Проверьте то же окно без повторного нажатия и установки кода, затем вызовите resume.';
    case 'provider_rejected_credentials':
      return 'На странице входа показана ошибка введённых данных или лимит попыток. Не повторяйте отправку.';
    case 'consent_required':
      return 'В открытом окне T‑ID нужно выбрать, какие данные передать. Решение принимает пользователь.';
    case 'manual_code_required':
    case 'totp_not_configured':
      return 'Введите запрошенный код в открытом окне T‑ID. После этого вызовите resume.';
    case 'totp_result_unresolved':
      return 'Результат отправки кода пока неизвестен. Не вводите его повторно.';
    case 'auth_timeout':
      return 'Истекло время ожидания входа. Открытие кабинета не подтверждено.';
    default:
      return delegated ? 'Автовход остановился. Уточните, какой шаг показан в окне T‑ID, без передачи кода или пароля.'
        : 'Автовход остановился. Уточните, какой заголовок виден в окне Т‑Банка, без передачи кода или пароля.';
  }
}

export function validateWaitOptions(options) {
  requireThat(/^[a-f0-9-]{36}$/.test(options['--session'] || ''), 'exact_session_required');
  requireThat(/^[a-z][a-z_]{0,63}$/.test(options['--after-phase'] || ''), 'wait_phase_required');
  const seconds = options['--timeout-seconds'] ?? '30';
  requireThat(/^(?:[1-9]|[12][0-9]|30)$/.test(seconds), 'wait_timeout_invalid');
  return Number(seconds) * 1000;
}

// The host owns timing, exact-session checks and bounded status recovery.
// Only this provider knows which phases require a different continuation.
export async function waitForSessionChange(readStatus, options, clock) {
  const timeoutMs = validateWaitOptions(options);
  const host = await parallelSessionRuntime();
  const state = await host.waitForSessionChange(readStatus, {
    ...clock, sessionId: options['--session'], afterPhase: options['--after-phase'],
    timeoutMs, ErrorType: RuntimeError, complete: COMPLETE,
  });
  return withSessionContinuation(state);
}

export function withSessionContinuation(state) {
  // Reusing a live start can return an input phase as well as "starting".
  // Completed operations need no more observation; a fresh wait is only a
  // continuation of the same exact procedure, never permission to restart it.
  requireThat(state?.sessionId && /^[a-z][a-z_]{0,63}$/.test(state.phase || ''), 'local_state_invalid');
  if (COMPLETE.has(state.phase)) return state;
  return { ...state, continuation: { arguments: ['wait', '--session', state.sessionId,
    '--after-phase', state.phase, '--timeout-seconds', '30'] } };
}

// A configured/forgotten receipt describes a completed operation, not a live
// browser. Cleanup must retain that result. Former active phases remain closed
// after guardian exit; an error always takes precedence over a success label.
export function finishedReceiptPhase(receipt, sessionId) {
  return receipt?.sessionId === sessionId && !receipt.error &&
    ['configured', 'forgotten', 'authorized'].includes(receipt.phase) ? receipt.phase : 'closed';
}
