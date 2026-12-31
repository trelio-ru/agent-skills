import { parallelSessionRuntime, requireThat, RuntimeError } from './core.mjs';
import { portalAuthResumeState } from './auth-safety.mjs';

const COMPLETE = new Set(['ready', 'configured', 'forgotten', 'authorized', 'closed', 'failed', 'authorization_failed']);

function authRecoveryState(state) {
  // Only a fresh worker-issued marker permits this model-facing continuation.
  // Revalidate the scope and deadline here as well: a stale/closed receipt,
  // external failure or a similarly named provider error cannot grant resume.
  if (!['resume_available', 'resume_exhausted'].includes(state.authRecovery)) return null;
  return portalAuthResumeState(state, { hasRecord: true, used: state.authRecovery === 'resume_exhausted' });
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
    interrupt: authRecoveryState,
  });
  return withSessionContinuation(state);
}

export function withSessionContinuation(state) {
  // Reusing a live start can return an input phase as well as "starting".
  // Completed operations need no more observation; a fresh wait is only a
  // continuation of the same exact procedure, never permission to restart it.
  requireThat(state?.sessionId && /^[a-z][a-z_]{0,63}$/.test(state.phase || ''), 'local_state_invalid');
  if (COMPLETE.has(state.phase)) return state;
  const recovery = authRecoveryState(state);
  if (recovery === 'resume_available') return { ...state, continuation: {
    arguments: ['resume', '--session', state.sessionId] } };
  // Repeated ambiguity needs bounded diagnosis, not an endless wait/resume
  // cycle or an invented request for fingerprint/password/manual login.
  if (recovery === 'resume_exhausted') return state;
  if (state.phase === 'user_required' && state.roleChoiceRequired &&
    state.authorization?.status === 'user_required') {
    // The next step is an independent fresh inspection, not a human question.
    // A read-only review only suggests resume for the already-authorized
    // default personal intent. Explicit organisation intent stays separate.
    const review = state.roleReview?.state;
    const command = review === 'personal_available' && state.loginRole === 'personal' ? 'resume'
      : review ? 'wait' : 'review-role';
    if (command !== 'wait') return { ...state, continuation: {
      arguments: [command, '--session', state.sessionId] } };
  }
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
