import { parallelSessionRuntime, requireThat, RuntimeError } from './core.mjs';

// A stopped recovery loop cannot make progress through another wait. Return its
// diagnostic receipt once, without teaching the caller an endless continuation.
const COMPLETE = new Set(['ready', 'configured', 'forgotten', 'authorized', 'closed', 'failed', 'authorization_failed', 'disconnected', 'relink_required']);

export function validateWaitOptions(options) {
  requireThat(/^[a-f0-9-]{36}$/.test(options['--session'] || ''), 'exact_session_required');
  requireThat(/^[a-z][a-z_]{0,63}$/.test(options['--after-phase'] || ''), 'wait_phase_required');
  const seconds = options['--timeout-seconds'] ?? '30';
  requireThat(/^(?:[1-9]|[12][0-9]|30)$/.test(seconds), 'wait_timeout_invalid');
  return Number(seconds) * 1000;
}

// A cold poll uses the same status-only recovery as interactive wait, but
// the original synchronisation deadline includes any previous queue work.
export async function readSessionStatus(readStatus, sessionId, deadline, clock) {
  const host = await parallelSessionRuntime();
  return host.readSessionStatus(readStatus, sessionId, deadline, { ...clock, ErrorType: RuntimeError });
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
