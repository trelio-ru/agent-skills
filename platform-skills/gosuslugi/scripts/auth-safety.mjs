import { authOrigin, requireThat, RuntimeError, serviceHttpFailure, UUID } from './core.mjs';

// This is a continuation of the live ordinary portal, not a new login or a
// retry of a credential/submit operation. Only the owning worker knows that
// the unlocked record and the original sent flags still exist. Its one-use
// marker must not survive cleanup or authorize a failed external transaction.
export function portalAuthResumeState(state, { hasRecord = false, busy = false, used = false, now = Date.now() } = {}) {
  if (!hasRecord || busy || state.phase !== 'review_required' || state.error !== 'auth_submit_ambiguous' ||
      state.failureStage !== 'portal_authentication' || state.authorization || state.credentialGate ||
      state.manualReason || state.roleChoiceRequired || state.review?.pageKind !== 'official_auth' ||
      !authOrigin(state.review.origin) || !Number.isSafeInteger(state.expiresAt) || state.expiresAt <= now) return null;
  return used ? 'resume_exhausted' : 'resume_available';
}

// Recovery is a human verification flow, not another automatic login. Keep
// its public address in trusted source: an auth page or old status file must
// never supply a link carrying OAuth values, account data or a phishing host.
export const ACCOUNT_RECOVERY_URL = 'https://www.gosuslugi.ru/679557/1/form';
export function accountRecoveryHelp(reason) {
  if (reason !== 'account_temporarily_blocked') return null;
  return { url: ACCOUNT_RECOVERY_URL, requiresUserAction: true,
    instruction: 'Госуслуги ограничили доступ; вход во внешний сервис может быть заблокирован, даже если сам портал работает. ' +
      `Для досрочного восстановления откройте ${ACCOUNT_RECOVERY_URL} и самостоятельно пройдите проверку. ` +
      'После успешной проверки сообщите о снятии ограничения. Автоматический повтор входа остановлен.' };
}

// These recognizers consume private ESIA text, but return only fixed reasons
// and a bounded duration. Neither the provider message nor account data is
// copied into the vault, status endpoint, diagnostic error or agent prompt.
export function accountBlock(text) {
  const normalized = String(text).slice(0, 16000).replace(/\s+/g, ' ');
  if (!/доступ\s+временно\s+заблокирован|уч[её]тная\s+запись\s+(?:временно\s+)?заблокирована/i.test(normalized)) return null;
  const match = /(?:доступ|уч[её]тная\s+запись)\s+будет\s+разблокирован[ао]?\s+в\s+течени[её]\s+(\d{1,3})\s+час/i.exec(normalized);
  const hours = match ? Number(match[1]) : null;
  return { reason: 'account_temporarily_blocked',
    retryAfterHours: Number.isInteger(hours) && hours >= 1 && hours <= 168 ? hours : null };
}

export function credentialsRejected(text) {
  const message = String(text).slice(0, 16000);
  if (/неверн.*(пароль|код)|неправильн.*(пароль|код)/i.test(message)) return true;

  // A rejection is persisted in the encrypted account across browser sessions.
  // Chromium also says "слишком много раз" after a redirect loop. Require
  // evidence of a login attempt or a credential limit before saving a refusal.
  // Keep the caller's actual account block and sent flags independent of this.
  const limit = message.replace(/\s+/gu, ' ');
  return /слишком много (?:(?:неудачных|неверных|ошибочных|последовательных) )?(?:попыток|входов|паролей|кодов)/iu.test(limit) ||
    /слишком много раз (?:пытал[аи]сь войти|(?:вв[её]л[аи]?|вводил[аи]?|введ[её]н) (?:пароль|код|логин))/iu.test(limit) ||
    /(?:пароль|код|логин) (?:был )?введ[её]н слишком много раз/iu.test(limit);
}

export function credentialGate(reason, retryAfterHours = null, now = Date.now()) {
  requireThat(['account_temporarily_blocked', 'credentials_rejected'].includes(reason), 'auth_gate_invalid');
  requireThat(Number.isSafeInteger(now) && now > 0, 'auth_gate_invalid');
  requireThat(retryAfterHours === null || reason === 'account_temporarily_blocked' &&
    Number.isInteger(retryAfterHours) && retryAfterHours >= 1 && retryAfterHours <= 168, 'auth_gate_invalid');
  return { schema: 1, reason, observedAt: now,
    retryAt: retryAfterHours === null ? null : now + retryAfterHours * 3600000 };
}

export function activeCredentialGate(value, now = Date.now()) {
  if (value === undefined || value === null) return null;
  requireThat(value.schema === 1 && ['account_temporarily_blocked', 'credentials_rejected'].includes(value.reason) &&
    Number.isSafeInteger(value.observedAt) && value.observedAt > 0 &&
    (value.retryAt === null || value.reason === 'account_temporarily_blocked' && Number.isSafeInteger(value.retryAt) &&
      value.retryAt > value.observedAt && value.retryAt - value.observedAt <= 168 * 3600000), 'auth_gate_invalid');
  if (value.retryAt !== null && now >= value.retryAt) return null;
  return { reason: value.reason, retryAt: value.retryAt };
}

// A refusal belongs to the attempt that observed it. Older releases stored
// rejected passwords, codes and even some transport errors under the same
// indefinite reason. Only a new confirmed login that has unlocked the OS key
// can retire it. A parallel worker started before the refusal must still see
// it, even if its system prompt was answered later. Provider account blocks
// have their own recovery rules and are never retired here.
export function previousLoginRefusal(gate, { mode, startedAt }) {
  return (mode === 'start' || mode === 'authorize') &&
    gate?.reason === 'credentials_rejected' && gate.observedAt < startedAt;
}

export function recoveredCredentialGate(value, userReportedRecovery) {
  requireThat(userReportedRecovery === true, 'account_recovery_confirmation_required');
  activeCredentialGate(value);
  // This is an explicit report from the operator, never a timeout/network
  // inference. It releases only the account-block latch; rejected credentials
  // still require their own correction or a verified manual login.
  return value?.reason === 'account_temporarily_blocked' ? undefined : value;
}

// The ordinary Gosuslugi portal and one caller-owned OAuth transaction are
// independent results. Retain the exact attempt after its broker disappears:
// restoring the ordinary portal must never erase a failed external login.
export class AuthorizationAttempt {
  constructor(request) {
    this.request = request;
    this.status = 'pending';
  }
  observePhase(phase, manualReason = null) {
    if (this.status === 'failed' || this.status === 'callback_verified') return;
    if (phase === 'authorized') this.status = 'callback_verified';
    else if (phase === 'user_required') { this.status = 'user_required'; this.manualReason = manualReason; }
    else if (['authorization_check', 'unlock_required', 'authenticating'].includes(phase)) {
      this.status = 'pending'; this.manualReason = null;
    }
  }
  fail(error) {
    if (this.status === 'callback_verified') return;
    this.status = 'failed'; this.manualReason = null;
    this.error = error instanceof RuntimeError && /^[a-z_]{1,80}$/.test(error.code) ? error.code : 'authorization_result_unknown';
    this.httpFailure = serviceHttpFailure({ ...error, code: this.error });
  }
  requireResume() {
    requireThat(this.status !== 'failed', 'authorization_retry_required');
    requireThat(this.status !== 'callback_verified', 'authorization_already_completed');
  }
  publicState() {
    return { origin: this.request.origin, browserSessionId: this.request.sessionId,
      requestId: this.request.requestId, status: this.status,
      ...(this.status === 'failed' ? { error: this.error, ...this.httpFailure } : {}),
      ...(this.status === 'user_required' && this.manualReason ? { manualReason: this.manualReason } : {}) };
  }
}

// A lost local transport has no evidence about the upstream response. Preserve
// a precise safe peer error when available, otherwise report only the loss.
export function authorizationFailure(error) {
  if (!(error instanceof RuntimeError)) return new RuntimeError('authorization_result_unknown');
  if (['session_unreachable', 'authorization_closed'].includes(error.code)) return new RuntimeError('authorization_session_lost');
  return error;
}

// status.json outlives its process. Project only the bounded public receipt,
// never a former control capability, arbitrary field or exception message.
export function closedDiagnostics(value) {
  const result = {};
  if (/^[a-z_]{1,80}$/.test(value?.error ?? '')) {
    result.error = value.error; Object.assign(result, serviceHttpFailure(value));
    if (['authorization_validation', 'vault_validation', 'authorization_claim', 'vault_unlock', 'vault_read',
      'browser_launch', 'credential_setup', 'portal_open', 'portal_authentication', 'authorization', 'vault_write'].includes(value.failureStage))
      result.failureStage = value.failureStage;
  }
  const auth = value?.authorization;
  try {
    const origin = new URL(auth?.origin);
    if (origin.protocol === 'https:' && origin.origin === auth.origin && !origin.username && !origin.password && !origin.port &&
      UUID.test(auth.browserSessionId) && UUID.test(auth.requestId) &&
      ['pending', 'user_required', 'failed', 'callback_verified'].includes(auth.status)) {
      result.authorization = { origin: auth.origin, browserSessionId: auth.browserSessionId,
        requestId: auth.requestId, status: auth.status };
      if (auth.status === 'failed' && /^[a-z_]{1,80}$/.test(auth.error ?? ''))
        Object.assign(result.authorization, { error: auth.error }, serviceHttpFailure(auth));
      if (auth.status === 'user_required' && ['account_temporarily_blocked', 'credentials_rejected', 'consent_required',
        'role_choice_required', 'challenge_required', 'code_required', 'auth_timeout'].includes(auth.manualReason))
        result.authorization.manualReason = auth.manualReason;
    }
  } catch {}
  const gate = value?.credentialGate;
  if (['account_temporarily_blocked', 'credentials_rejected'].includes(gate?.reason) &&
    (gate.retryAt === null || gate.reason === 'account_temporarily_blocked' && Number.isSafeInteger(gate.retryAt) && gate.retryAt > 0))
    result.credentialGate = { reason: gate.reason, retryAt: gate.retryAt };
  // Rebuild guidance from the validated reason, including after guardian exit.
  // Do not copy a caller-supplied recovery object from the persisted receipt.
  const recovery = accountRecoveryHelp(result.credentialGate?.reason ?? result.authorization?.manualReason);
  if (recovery) result.accountRecovery = recovery;
  return result;
}
