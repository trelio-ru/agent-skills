import { isDeepStrictEqual } from 'node:util';
import { parallelSessionRuntime, credentialStateRevision as credentialRevision, reconcileCredentialState } from './core.mjs';
import { showOwnedPage } from './windows.mjs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { decryptRecord, encryptRecord, guardianConfig, identityKey, LEASE_MS, normalizeCredentials, requireThat, RuntimeError, serviceHttpFailure } from './core.mjs';
import { atomicWrite, deleteVaultKey, vaultKey, verifyPrivate } from './native.mjs';
import { loadPlaywright, launchOwnedBrowser, Portal, loginRole, reusableRoleStorage } from './browser.mjs';
import { boundedJson, createPrompt } from './prompt.mjs';
import { EsiaAuthorizer } from './esia-authorizer.mjs';
import { validatedAuthorizationRequest } from './transport.mjs';
import { accountRecoveryHelp, activeCredentialGate, AuthorizationAttempt, authorizationFailure, credentialGate, previousLoginRefusal, recoveredCredentialGate, portalAuthResumeState } from './auth-safety.mjs';

// Only this native-supervised process opens the encrypted record/key. During
// delegated login, bounded input values also pass through the private browser
// broker's RAM; CLI, agent and business skills never receive those values.
const lines = readline.createInterface({ input: process.stdin });
const first = new Promise(resolve => lines.once('line', resolve));
let sequence = 0; const pending = new Map();
lines.on('line', line => {
  try { const packet = JSON.parse(line); if (packet.ok === true && Number.isInteger(packet.id)) {
    pending.get(packet.id)?.resolve(); pending.delete(packet.id);
  } } catch {}
});
async function permit(op = 'permit', extra = {}) {
  requireThat(!stopping, 'session_closed');
  requireThat(!config || Date.now() < config.expiresAt, 'session_expired');
  if (key && record && snapshotCredentials !== null) {
    const saved = await readVaultCiphertext();
    requireThat(saved !== null && credentialRevision(decryptRecord(key, config.identity, saved)) === snapshotCredentials,
      'saved_credentials_changed');
  }
  const id = ++sequence;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new RuntimeError('guardian_unavailable')); void stop(); }, 2000);
    pending.set(id, { resolve: () => { clearTimeout(timer); resolve(); }, reject });
    process.stdout.write(`${JSON.stringify({ op, id, ...extra })}\n`);
  });

}
let stopping = false, config, server, owned, portal, localPage, localContext, prompt, key, record, phase = 'starting';
let delegatedAuthorization = null, delegatedPortal = null, delegatedLoginRole = 'personal';
let busy = false, finalError = null, finalHttpFailure = {}, reviewContext = null;
let authorizationAttempt = null, portalReady = false, failureStage = null, stoppedCredentialGate = null;
let portalAuthResumeUsed = false;
const activeAuthorization = () => config.authorization || delegatedAuthorization;
const activeAuthorizer = () => config.authorization ? portal : delegatedPortal || portal;
const sameAuthorization = (left, right) => ['schema', 'sessionId', 'requestId', 'origin', 'company', 'member',
  'startedAt', 'expiresAt', 'brokerPid', 'port', 'token'].every(field => left?.[field] === right?.[field]);
function redactAuthSecrets(value) {
  return [record.credentials.login, record.credentials.password, record.credentials.totp].filter(Boolean)
    .reduce((text, secret) => text.split(secret).join('[redacted]'), value);
}
const token = crypto.randomBytes(32).toString('hex');
const state = () => {
  const gate = getCredentialGate();
  const recovery = accountRecoveryHelp(activeAuthorizer()?.manualReason) ?? accountRecoveryHelp(gate?.reason);
  const result = { sessionId: config.leaseId, phase, expiresAt: config.expiresAt,
  portalReady,
  loginRole: delegatedAuthorization ? delegatedLoginRole : loginRole(config.loginRole),
  roleChoiceRequired: Boolean(activeAuthorizer()?.roleChoiceRequired),
  ...(!activeAuthorization() && portal?.organizationRole ? { organizationRole: portal.organizationRole } : {}),
  ...(authorizationAttempt ? { authorization: authorizationAttempt.publicState() } : {}),
  ...(gate ? { credentialGate: gate } : {}),
  ...(recovery ? { accountRecovery: recovery } : {}),
  ...(phase === 'user_required' && activeAuthorizer()?.manualReason
    ? { manualReason: activeAuthorizer().manualReason } : {}),
  ...(phase === 'review_required' && reviewContext ? { review: reviewContext } : {}),
  requiredAction: ({
    unlock_required: 'Подтвердите разблокировку в системном окне.', credentials_required: 'Введите данные на локальной странице.',
    code_required: 'Введите запрошенный Госуслугами код на локальной странице.',
    authorization_failed: recovery?.instruction || 'Вход во внешний сервис не подтверждён. Проверьте ошибку помощника и текущую страницу вызывающего браузера; не запускайте новый вход автоматически.',
    review_required: 'Получите snapshot этой же сессии и определите следующий шаг по безопасному содержимому страницы. Не запрашивайте действие пользователя без конкретного распознанного challenge.',
    user_required: activeAuthorizer()?.manualReason === 'account_temporarily_blocked'
      ? recovery.instruction
      : activeAuthorizer()?.manualReason === 'credentials_rejected'
      ? 'Попытка входа остановлена. Не повторяйте ввод в этой сессии. По просьбе пользователя можно начать новый вход с системной разблокировкой.'
      : activeAuthorization() && activeAuthorizer()?.roleChoiceRequired
      ? 'Сначала самостоятельно проверьте текущий экран через review-role этой auth-сессии. При personal_available выполните resume; ошибка неподходящей команды не требует действия пользователя.'
      : portal?.roleChoiceRequired && !activeAuthorization()
      ? 'Получите roles; выбирайте вариант только по указанию оператора. После выбора выполните resume.'
      : 'Продолжите ручную проверку в том же окне сервиса или Госуслуг, затем вызовите resume.',
    failed: 'Операция остановлена. Проверьте безопасный код ошибки, не повторяйте отправку автоматически.' })[phase] || null,
  ...(finalError ? { error: finalError, ...serviceHttpFailure({ ...finalHttpFailure, code: finalError }),
    ...(failureStage ? { failureStage } : {}) } : {}) };
  const authRecovery = portalAuthResumeState(result, { hasRecord: Boolean(record), busy, used: portalAuthResumeUsed });
  if (authRecovery) Object.assign(result, { authRecovery, requiredAction: authRecovery === 'resume_available'
    ? 'Сразу выполните continuation.arguments: один resume этой же сессии без вопроса пользователю. Сохранены прежние sent-флаги и разблокировка; новый start, ввод уже отправленных данных и повтор submit запрещены.'
    : 'Одно штатное продолжение уже выполнено; автоматический цикл resume остановлен. Проверьте безопасный код и состояние той же сессии. Не запускайте новый вход и не просите ручной шаг без распознанного challenge.' });
  return result;
};
async function setPhase(next) {
  const changed = phase !== next;
  phase = next;
  if (activeAuthorization()) authorizationAttempt?.observePhase(next, activeAuthorizer()?.manualReason);
  if (!config.authorization && !delegatedAuthorization && next === 'ready') portalReady = true;
  // A human challenge may reveal the same owned window once. Repeated status,
  // and polling never pull it back over the user's current app.
  if (changed && portal && !finalError) {
    if (next === 'user_required' && !portal.roleChoiceRequired && !activeAuthorization()) { await permit(); await showOwnedPage(portal.page); }
  }
  await atomicWrite(path.join(config.liveDirectory || config.directory, 'status.json'), JSON.stringify(state()), config.helper);
}
// Shared ciphertext stays in the account vault; the host serializes only
// short state transactions and compares the exact base read by this worker.
let snapshotRevision = null, snapshotCredentials = null;
const parallelHost = () => parallelSessionRuntime({ TRELIO_BROWSER_SESSION_MODULE_URL: config.browserSessionModuleUrl });
async function readVaultCiphertext() {
  const file = path.join(config.directory, 'vault.json');
  try {
    await verifyPrivate(file, config.helper);
    requireThat((await fs.stat(file)).size < 6 * 1024 * 1024, 'vault_too_large');
    return await fs.readFile(file, 'utf8');
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function publishVault(encrypted, next) {
  const runtime = await parallelHost();
  let metadataOnly = false;
  const result = await runtime.saveBrowserAccountSnapshot({
    accountDirectory: config.directory, revision: snapshotRevision, bytes: encrypted,
    read: readVaultCiphertext,
    write: bytes => atomicWrite(path.join(config.directory, 'vault.json'), bytes, config.helper),
    retain: bytes => atomicWrite(path.join(config.liveDirectory || config.directory, 'vault-candidate.json'), bytes, config.helper),
    reconcile: current => {
      if (credentialRevision(next) === snapshotCredentials) return null;
      const encrypted = reconcileCredentialState(key, config.identity, current, next, snapshotCredentials);
      metadataOnly = true;
      return encrypted;
    },
  });
  requireThat(result.published || credentialRevision(next) === snapshotCredentials, 'saved_credentials_changed');
  // Reconciled metadata does not bless this worker's older browser snapshot.
  // Its subsequent storage save must still conflict against the original base.
  if (!metadataOnly) snapshotRevision = result.revision;
  snapshotCredentials = credentialRevision(next);
}
async function save(storage = record.storage, base = record) {
  await permit();
  // Preserve unknown encrypted legacy fields, but only the Gosuslugi storage
  // is read or updated here. External-site sessions are no longer our data.
  const next = { ...base, schema: 1, credentials: base.credentials, storage,
    storageRole: config.authorization || !portal ? base.storageRole ?? null :
      portal.selectedRoleKind === 'personal' ? 'personal' : null };
  // The host compares opaque ciphertext revisions. Re-encrypting an
  // unchanged read with a fresh IV would consume the version on which a
  // sibling is refreshing its login. Credentials and refusal fences can
  // change in memory before save(), so compare their pinned revision too.
  if (credentialRevision(next) === snapshotCredentials && isDeepStrictEqual(next, record)) return;
  const encrypted = encryptRecord(key, config.identity, next);
  await publishVault(encrypted, next); record = next;
}
const getCredentialGate = () => activeCredentialGate(record?.authGate ?? stoppedCredentialGate);
async function onAuthRefused(reason, retryAfterHours = null) {
  // Re-reading the same blocked screen must not roll its deadline forward.
  // A credential warning cannot downgrade an active provider account block
  // into a refusal which the next unlocked login could retire.
  const current = getCredentialGate();
  if (current?.reason === reason || current?.reason === 'account_temporarily_blocked') return;
  record = { ...record, authGate: credentialGate(reason, retryAfterHours) };
  await save();
}
async function clearCredentialGate() {
  if (!record?.authGate) return;
  // Keep the refusal active in RAM until the ciphertext is durable. A failed
  // write cannot silently authorize the next credential input in this lease.
  await save(record.storage, { ...record, authGate: undefined });
}
async function acknowledgeAccountRecovery() {
  const previous = record?.authGate;
  const next = recoveredCredentialGate(previous, true);
  if (previous === next) return;
  await save(record.storage, { ...record, authGate: next });
}
async function failAuthorization(error) {
  const safe = error instanceof RuntimeError ? error : new RuntimeError('authorization_result_unknown');
  if (authorizationAttempt?.status === 'callback_verified') {
    // The external callback is already a fact even if the local gate update
    // fails afterwards. Keep its proof, preserve the old gate and expose the
    // storage failure separately; never invite another login to repair it.
    finalError = 'credential_gate_update_failed'; finalHttpFailure = {}; failureStage = 'vault_write';
    await closeDelegatedAuthorization({ cancel: false });
    await setPhase(config.authorization ? 'authorized' : 'ready');
    return;
  }
  authorizationAttempt?.fail(safe);
  finalError = safe.code; finalHttpFailure = serviceHttpFailure(safe);
  failureStage = 'authorization';
  await closeDelegatedAuthorization();
  await setPhase('authorization_failed');
}
async function closePrompt() {
  prompt?.close(); prompt = null;
  await localContext?.close().catch(() => {}); localPage = null; localContext = null;
}
async function input(kind) {
  await permit();
  if (!prompt) {
    localContext = await owned.browser.newContext({ viewport: null, acceptDownloads: false, serviceWorkers: 'block' });
    localPage = await localContext.newPage();
    prompt = await createPrompt({ open: url => localPage.goto(url, { waitUntil: 'domcontentloaded' }),
      timeoutMs: Math.min(300000, config.expiresAt - Date.now()), onCancel: () => { void stop(); } });
    localPage.on('close', () => { if (prompt) void stop(); });
  }
  // Focus happens only for an actual request for human input. Merely checking
  // status, thinking, snapshotting or issuing the next action never focuses it.
  const answer = prompt.ask(kind); await showOwnedPage(localPage);
  return answer;
}
async function authenticate() {
  requireThat(!busy && portal && (record || config.authorization && portal.returnOnly), 'session_busy'); busy = true;
  try {
    reviewContext = null;
    const ready = await portal.authenticate(record?.credentials ?? null, loginRole(config.loginRole));
    if (ready) {
      // An existing Gosuslugi cookie/header can remain usable while ESIA blocks
      // a new login. It is not evidence that the account block was lifted.
      if (config.authorization) await clearCredentialGate();
      await closePrompt(); if (config.authorization) await stop();
    }
    else if (phase === 'review_required') {
      reviewContext = portal.reviewContext();
      await setPhase('review_required');
    }
  } catch (error) {
    if (config.authorization) { await failAuthorization(authorizationFailure(error)); await closePrompt(); await stop(); return; }
    finalError = error instanceof RuntimeError ? error.code : 'provider_result_unknown';
    finalHttpFailure = serviceHttpFailure(error);
    reviewContext = portal.reviewContext();
    await setPhase('review_required'); await closePrompt();
  } finally { busy = false; }
}
async function closeDelegatedAuthorization({ cancel = true } = {}) {
  const current = delegatedPortal;
  delegatedPortal = null; delegatedAuthorization = null; delegatedLoginRole = 'personal';
  if (cancel) await current?.close().catch(() => {});
}
async function authenticateDelegated() {
  requireThat(!busy && delegatedPortal && delegatedAuthorization && record?.credentials, 'session_busy');
  busy = true;
  try {
    const ready = await delegatedPortal.authenticate(record.credentials, delegatedLoginRole);
    if (ready) {
      // EsiaAuthorizer.finish already consumed the exact caller capability.
      // Clear only this temporary authorizer and restore the normal ready
      // session; its browser, cookies and unsaved page state remain untouched.
      await clearCredentialGate();
      await closeDelegatedAuthorization({ cancel: false });
      finalError = null; finalHttpFailure = {};
      await setPhase('ready');
    }
  } catch (error) {
    await failAuthorization(authorizationFailure(error));
  } finally { busy = false; }
}
async function beginDelegatedAuthorization(authorization, requestedRole, accountRecovered = false) {
  // The control handler acquires `busy` before crossing any async boundary;
  // this helper therefore validates the session state without trying to
  // acquire the same lock a second time.
  requireThat(phase !== 'authorization_failed', 'authorization_retry_required');
  requireThat(!config.authorization && phase === 'ready' && !delegatedPortal && record?.credentials,
    delegatedPortal ? 'authorization_already_started' : 'session_not_ready');
  validatedAuthorizationRequest(authorization, config.identity);
  delegatedAuthorization = authorization;
  authorizationAttempt = new AuthorizationAttempt(authorization);
  delegatedLoginRole = loginRole(requestedRole);
  delegatedPortal = new EsiaAuthorizer({ ...config, authorization,
    authorizerControl: { leaseId: config.leaseId, port: server.address().port, token } },
  { permit, onPhase: setPhase, onAuthRefused, getCredentialGate });
  finalError = null; finalHttpFailure = {}; failureStage = null;
  try {
    await setPhase('authorization_check');
    await delegatedPortal.claim();
    if (accountRecovered) await acknowledgeAccountRecovery();
    if (delegatedPortal.completed) {
      await clearCredentialGate();
      await closeDelegatedAuthorization({ cancel: false });
      await setPhase('ready');
      return false;
    }
    delegatedPortal.watchPeer({ isBusy: () => busy || stopping,
      onReturned: async () => { if (record && delegatedPortal) await authenticateDelegated(); },
      onProgress: async () => {
        // The user can finish CAPTCHA or a code in the owned browser while the
        // agent is paused. Continue that same transaction after its POST.
        if (record && delegatedPortal && !busy && !stopping) await authenticateDelegated();
      },
      onLost: async error => {
        if (!delegatedPortal || busy || stopping) return;
        await failAuthorization(authorizationFailure(error));
      } });
    await setPhase('authenticating');
    return true;
  } catch (error) {
    await failAuthorization(authorizationFailure(error));
    throw error;
  }
}
async function initialize() {
  failureStage = 'authorization_validation';
  if (config.authorization) {
    validatedAuthorizationRequest(config.authorization, config.identity);
    authorizationAttempt = new AuthorizationAttempt(config.authorization);
  }
  await permit();
  // The caller can already have a verified return. Finish that exact
  // callback without claiming a profile, opening storage or delaying it
  // behind another chat. The peer watcher still cancels a lost caller.
  if (config.authorization) {
    await setPhase('authorization_check');
    config.authorizerControl = { leaseId: config.leaseId, port: server.address().port, token };
    portal = new EsiaAuthorizer(config, { permit, onPhase: setPhase, onAuthRefused, getCredentialGate });
    failureStage = 'authorization_claim';
    await portal.claim();
    if (portal.completed) return stop();
    portal.watchPeer({ isBusy: () => busy || stopping,
      onReturned: async () => { if (record || portal.returnOnly) await authenticate(); },
      onLost: async error => { await failAuthorization(authorizationFailure(error)); await stop(); } });
    if (portal.returnOnly) {
      // Callback input is already revoked. Complete the same transaction under
      // its native lease without reading the key/vault or requiring credentials.
      // A role/manual wait remains resumable with record=null; browser ownership
      // and the callback/document completion checks stay with the caller.
      failureStage = 'authorization'; await authenticate(); return;
    }
  }
  const runtime = await parallelHost();
  const vault = path.join(config.directory, 'vault.json');
  let exists = false;
  failureStage = 'vault_validation';
  try {
    await verifyPrivate(vault, config.helper);
    requireThat((await fs.stat(vault)).size < 6 * 1024 * 1024, 'vault_too_large'); exists = true;
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (config.mode === 'forget') {
    // Deleting the exact local key is crypto-erasure, not a provider logout.
    // No browser or source/legacy credential file is opened for this operation.
    await deleteVaultKey(config.helper, config.keyHelper, config.directory,
      identityKey(config.identity), config.requestTitle);
    await fs.rm(vault, { force: true }); await setPhase('forgotten'); return stop();
  }
  if (config.authorization) requireThat(exists, 'credentials_required');
  await setPhase('unlock_required');
  // Existing immutable keys need fresh OS consent for THIS worker, but no
  // account metadata lock is held during the dialog. Read the current
  // ciphertext after consent, under the host lock. Destructive/setup leases
  // are already excluded atomically by the CLI's account reservation.
  if (exists) {
    failureStage = 'vault_unlock';
    key = await vaultKey(config.helper, config.keyHelper, config.directory,
      identityKey(config.identity), false, config.requestTitle);
    await permit();
  }
  await runtime.withBrowserAccountState(config.directory, async () => {
    const initialCiphertext = await readVaultCiphertext();
    requireThat(!exists || initialCiphertext !== null, 'saved_credentials_changed');
    exists = initialCiphertext !== null;
    failureStage = 'vault_unlock';
    if (!key) {
      key = await vaultKey(config.helper, config.keyHelper, config.directory,
        identityKey(config.identity), !exists, config.requestTitle);
      await permit();
    }
    if (exists) {
      failureStage = 'vault_read';
      record = decryptRecord(key, config.identity, initialCiphertext);
      requireThat(record.schema === 1 && (record.credentials === null || typeof record.credentials?.password === 'string'), 'vault_schema_invalid');
      if (!record.credentials) record = null;
      else record.credentials = normalizeCredentials({ ...record.credentials, totp: record.credentials.totp ?? '' });
      if (record) activeCredentialGate(record.authGate);
    } else {
      // Persist an encrypted empty record before opening the form. Cancelling
      // setup can then reuse the already-created OS key on the next attempt.
      // An OS key is never silently overwritten to recover an ambiguous failure.
      await atomicWrite(vault, encryptRecord(key, config.identity, { schema: 1, credentials: null, storage: null }), config.helper);
    }
    snapshotRevision = runtime.browserSnapshotRevision(await readVaultCiphertext());
    snapshotCredentials = credentialRevision(record);
  });
  // Only this startup path has just completed vaultKey and read the current
  // record under the host lock. Reusing a lease, resume and attaching a caller
  // never reach it. Use the normal revision-checked write outside the read
  // lock so a newer refusal or a concurrent credential update always wins.
  if (previousLoginRefusal(record?.authGate, config)) await clearCredentialGate();
  if (record && config.accountRecovered === true) await acknowledgeAccountRecovery();
  if (config.authorization) {
    requireThat(record?.credentials, 'credentials_required');
    failureStage = 'authorization'; await authenticate(); return;
  }
  failureStage = 'browser_launch';
  owned = await launchOwnedBrowser({ playwright: await loadPlaywright(config.root), permit, channel: config.channel });
  owned.server.on('close', () => { void stop(); });
  if (!record || config.mode === 'configure') {
    failureStage = 'credential_setup';
    await setPhase('credentials_required'); const credentials = await input('credentials');
    // Explicit replacement releases a rejected-credential gate, but must not
    // erase an account block, legacy encrypted fields or another site's data.
    const retainedGate = record?.authGate?.reason === 'account_temporarily_blocked' ? record.authGate : undefined;
    record = { ...record, schema: 1, credentials, storage: null, authGate: retainedGate }; await save();
    if (config.mode === 'configure') { await closePrompt(); await setPhase('configured'); return stop(); }
  }
  portal = new Portal(owned.browser, permit, { onPhase: value => { void setPhase(value).catch(() => stop()); },
    helper: config.helper, organizationId: config.organizationId, askCode: () => input('code'), onAuthRefused, getCredentialGate,
    persist: storage => save(storage) });
  failureStage = 'portal_open';
  await setPhase('opening_portal');
  // Reuse is safe only with positive evidence that this is the requested
  // personal role. Older cookies have no role binding. An explicit alternative
  // starts the normal ESIA flow using saved credentials, without asking for
  // setup again or inheriting a prior organisation identity.
  const storage = reusableRoleStorage(record, loginRole(config.loginRole));
  portal.selectedRoleKind = storage ? 'personal' : null;
  await portal.open(storage);
  portal.page.on('close', () => { void stop(); });
  failureStage = 'portal_authentication'; await authenticate();
}
async function stop() {
  if (stopping) return; stopping = true;
  if (authorizationAttempt && ['pending', 'user_required'].includes(authorizationAttempt.status)) {
    authorizationAttempt.fail(new RuntimeError('authorization_cancelled'));
    finalError ||= 'authorization_cancelled';
  }
  if (config?.authorization) await portal?.close().catch(() => {});
  await closeDelegatedAuthorization().catch(() => {});
  // Native guardian is the hard fallback; a hung browser close cannot prolong
  // shutdown. Killing the worker closes its pipe and makes the guardian reap
  // its owned browser group / Windows Job.
  setTimeout(() => process.exit(1), 2000).unref();
  server?.close(); server?.closeAllConnections();
  prompt?.close(); prompt = null;
  stoppedCredentialGate = record?.authGate ?? null; portalReady = false;
  key?.fill(0); key = null; record = null;
  await owned?.browser.close().catch(() => {});
  await owned?.server.close().catch(() => {});
  if (config) {
    for (const name of ['control.json', 'lease.json']) {
      const file = path.join(config.liveDirectory || config.directory, name);
      try { if (JSON.parse(await fs.readFile(file, 'utf8')).leaseId === config.leaseId) await fs.rm(file); } catch {}
    }
    if (!['configured', 'forgotten', 'authorized'].includes(phase)) { phase = 'closed'; await setPhase(phase).catch(() => {}); }
  }
  process.exit(0);
}
lines.on('close', () => { void stop(); });
process.on('SIGTERM', () => { void stop(); }); process.on('SIGINT', () => { void stop(); });
process.on('uncaughtException', () => { void stop(); }); process.on('unhandledRejection', () => { void stop(); });

try {
  config = guardianConfig(await first);
  requireThat(config.expiresAt > Date.now() && config.expiresAt - config.startedAt === LEASE_MS &&
    config.expiresAt - Date.now() <= LEASE_MS && path.isAbsolute(config.directory), 'guardian_config_invalid');
  await permit();
  server = http.createServer(async (req, res) => {
    const respond = (code, value) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
    try {
      // Browser JS cannot invoke the command plane: no CORS, no Origin and an
      // owner-only random bearer required. The bearer is never a provider token.
      requireThat(req.socket.remoteAddress === '127.0.0.1' && req.socket.localAddress === '127.0.0.1' &&
        req.headers.host === `127.0.0.1:${server.address().port}` && !req.headers.origin &&
        req.headers.authorization === `Bearer ${token}` && req.method === 'POST' && req.url === '/', 'control_rejected');
      await permit(); const packet = await boundedJson(req, 16384);
      requireThat(packet.sessionId === config.leaseId, 'session_mismatch');
      if (packet.command === 'authorization-permit') {
        // The private caller-side input adapter must cross the native deadline
        // for every character/action, even while authenticate awaits its RPC.
        // This narrow callback never grants process ownership or starts login.
        requireThat(activeAuthorization() && Object.keys(packet).sort().join() === 'command,sessionId', 'control_rejected');
        respond(200, { permitted: true }); return;
      }
      if (packet.command === 'status') { respond(200, state()); return; }
      if (packet.command === 'stop') { respond(200, { ...state(), phase: 'closing' }); setImmediate(() => { void stop(); }); return; }
      if (packet.command === 'authorize') {
        requireThat(Object.keys(packet).sort().join() === (packet.accountRecovered === true
          ? 'accountRecovered,authorization,command,loginRole,sessionId' : 'authorization,command,loginRole,sessionId'), 'control_rejected');
        // A caller may retry after losing the first local response. Return the
        // state only for the byte-equivalent capability; a different request
        // cannot replace or join the in-flight transaction.
        if (delegatedAuthorization) {
          requireThat(!packet.accountRecovered, 'account_recovery_requires_resume');
          validatedAuthorizationRequest(packet.authorization, config.identity);
          requireThat(sameAuthorization(packet.authorization, delegatedAuthorization), 'authorization_already_started');
          respond(200, state()); return;
        }
        requireThat(!busy, 'session_busy'); busy = true;
        let shouldAuthenticate = false;
        try {
          shouldAuthenticate = await beginDelegatedAuthorization(packet.authorization, packet.loginRole, packet.accountRecovered === true);
          respond(200, state());
        } finally { busy = false; }
        if (shouldAuthenticate) setImmediate(() => { void authenticateDelegated(); });
        return;
      }
      if (packet.command === 'resume') {
        requireThat(Object.keys(packet).sort().join() === (packet.accountRecovered === true
          ? 'accountRecovered,command,sessionId' : 'command,sessionId'), 'control_rejected');
        // A terminal external failure cannot fall through to the independent
        // portal and clear the error. Resume only an existing live attempt.
        if (authorizationAttempt && !delegatedPortal && !config.authorization && authorizationAttempt.status === 'failed')
          authorizationAttempt.requireResume();
        if (activeAuthorization()) authorizationAttempt?.requireResume();
        requireThat(!busy && (delegatedPortal || portal) &&
          (record || config.authorization && portal.returnOnly), 'session_busy');
        // Acquire the same operation lock before the encrypted recovery write.
        // Sent flags remain intact: an earlier submitted password/OTP is never
        // replayed merely because the operator reported an account recovery.
        if (packet.accountRecovered === true) {
          busy = true;
          try { await acknowledgeAccountRecovery(); } finally { busy = false; }
        }
        // Consume before scheduling work or replying: losing this local reply
        // must not offer another automatic recovery. Keep the SAME Portal,
        // record, sent flags and native deadline; no key/vault read occurs.
        if (state().authRecovery === 'resume_available') portalAuthResumeUsed = true;
        finalError = null; finalHttpFailure = {}; reviewContext = null;
        respond(200, { ...state(), phase: 'authenticating' });
        if (delegatedPortal) void authenticateDelegated(); else void authenticate();
        return;
      }
      if (packet.command === 'review-role') {
        requireThat(Object.keys(packet).sort().join() === 'command,sessionId', 'role_review_invalid');
        requireThat(!busy && activeAuthorization() && activeAuthorizer()?.roleChoiceRequired &&
          phase === 'user_required', 'role_review_unavailable');
        busy = true;
        try { respond(200, { ...state(), roleReview: await activeAuthorizer().reviewRole() }); }
        finally { busy = false; }
        return;
      }
      if (['roles', 'choose-role', 'snapshot', 'page'].includes(packet.command)) requireThat(!activeAuthorization(), 'external_browser_owned_by_caller');
      if (['roles', 'choose-role'].includes(packet.command)) {
        requireThat(!busy && portal && record && phase === 'user_required', 'role_chooser_required');
        busy = true;
        try {
          if (packet.command === 'roles') {
            const result = await portal.roles();
            respond(200, { ...result, choices: result.choices.map(choice => ({ ...choice, label: redactAuthSecrets(choice.label) })) });
          }
          else {
            requireThat(packet.confirmed === true && Object.keys(packet).sort().join() === 'command,confirmed,ref,sessionId', 'explicit_role_choice_required');
            await portal.selectRole(packet.ref);
            // Every subsequent role step belongs to this explicit operator
            // choice, so automatic personal selection is disabled for the
            // remainder of this lease only. Nothing persists that override.
            config.loginRole = 'manual';
            respond(200, { ...state(), selected: true, requiredAction: 'Проверьте результат через resume этой же сессии.' });
          }
        } finally { busy = false; }
        return;
      }
      // An unclassified public page is sent to the model as redacted text and
      // bounded controls. That state never steals focus or becomes a generic
      // request for user intervention. The same safe page-action surface may
      // be used before resume when the model identifies an exact next step.
      requireThat(!busy && (['ready', 'review_required'].includes(phase) ||
        phase === 'authorization_failed' && portalReady), 'session_not_ready'); busy = true;
      try {
        if (packet.command === 'snapshot') {
          respond(200, await portal.snapshot(redactAuthSecrets));
        } else if (packet.command === 'page') {
          const result = await portal.action(packet, redactAuthSecrets);
          // Reading a review has no browser effect. Preserve its exact ref
          // and return the text directly, without a vault write or an OK
          // receipt that could be mistaken for a dispatched click.
          if (result?.clicked === false) return respond(200, result);
          try { await save(await portal.storage()); }
          catch (error) {
            // A failed vault save means the caller never receives the path.
            // Do not strand a private document that nobody can retrieve.
            if (result?.download) {
              await fs.rm(result.download.filePath, { force: true }).catch(() => {});
              await fs.rmdir(path.dirname(result.download.filePath)).catch(() => {});
            }
            throw error;
          }
          // Only the generated local result path and size can leave the
          // download adapter. Never echo a source URL, filename or upload path.
          respond(200, { ok: true, ...(result?.inputVerified === true ? { inputVerified: true } : {}),
            ...(result?.download ? { download: result.download } : {}),
            ...(result?.fileAttached === true ? { fileAttached: true } : {}) });
        }
        else throw new RuntimeError('unknown_command');
      } finally { busy = false; }
    } catch (error) { respond(400, { error: error instanceof RuntimeError ? error.code : 'operation_result_unknown',
      ...serviceHttpFailure(error) }); }
  });
  server.requestTimeout = 5000; server.headersTimeout = 5000;
  server.on('connection', socket => socket.setTimeout(15000, () => socket.destroy()));
  server.on('clientError', (_error, socket) => socket.destroy());
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  await atomicWrite(path.join(config.liveDirectory || config.directory, 'control.json'), JSON.stringify({ leaseId: config.leaseId, port: server.address().port, token }), config.helper);
  await setPhase('starting');
  void initialize().catch(async error => {
    if (stopping) return; // A user stop may have interrupted startup.
    finalError = error instanceof RuntimeError ? error.code : 'initialization_failed';
    finalHttpFailure = serviceHttpFailure(error);
    authorizationAttempt?.fail(error instanceof RuntimeError ? error : new RuntimeError('initialization_failed'));
    await setPhase('failed').catch(() => {}); await stop();
  });
} catch { await stop(); }
