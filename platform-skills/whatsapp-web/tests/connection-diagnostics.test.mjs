import './http-host-fixture.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import * as sdk from '@whiskeysockets/baileys';
import pino from 'pino';
import { WhatsAppClient } from '../scripts/client.mjs';
import { RuntimeError } from '../scripts/core.mjs';
import { requestControl } from '../scripts/trelio-whatsapp.mjs';
import { readSessionStatus, waitForSessionChange, withSessionContinuation } from '../scripts/session-wait.mjs';
import { ConnectionDiagnostics, disconnectEvidence, connectionDiagnosticsFields, connectionRequiredAction } from '../scripts/connection-diagnostics.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture({ saved, fetchVersion, permit = async () => {} } = {}) {
  const sockets = [], phases = [], fatals = [];
  const client = new WhatsAppClient({ sdk: { ...sdk, default: options => {
    const socket = { ev: new EventEmitter(), ws: new EventEmitter(), end: () => {}, options };
    sockets.push(socket); return socket;
  } }, pino, saved, fetchVersion, permit, persist: async () => {}, onQr: async () => {},
  onPhase: phase => phases.push(phase), onFatal: code => fatals.push(code) });
  const close = (code, extra = {}, socket = sockets.at(-1)) => socket.ev.emit('connection.update', {
    connection: 'close', lastDisconnect: { error: { output: { statusCode: code }, ...extra } },
  });
  return { client, sockets, phases, fatals, close };
}

test('a saved device advertises the live WhatsApp revision and reaches ready with its original credentials', async t => {
  const version = [2, 3000, 1057361001];
  const original = fixture();
  original.client.data.creds.registered = true;
  const saved = original.client.serialize();
  original.client.close();
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://web.whatsapp.com/sw.js');
    assert.equal(options.method, 'GET');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    return new Response(`{"client_revision":${version[2]}}`);
  });
  const { client, sockets, phases } = fixture({ saved, fetchVersion: sdk.fetchLatestWaWebVersion });
  t.after(() => client.close());
  await client.connect();
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(sockets[0].options.version, version);
  assert.equal(sockets[0].options.auth.creds, client.data.creds);
  assert.equal(client.serialize(), saved);
  sockets[0].ev.emit('connection.update', { connection: 'open' });
  await tick();
  assert.equal(phases.at(-1), 'ready');
});

test('a failed public version read leaves the SDK connection defaults available', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const { client, sockets } = fixture({ fetchVersion: sdk.fetchLatestWaWebVersion });
  t.after(() => client.close());
  await client.connect();
  assert.equal(Object.hasOwn(sockets[0].options, 'version'), false);
  assert.equal(client.diagnostics.snapshot().attempts, 1);
});

test('stop aborts the version lookup and a late response cannot open a socket', async () => {
  let resolveVersion;
  let signal;
  const { client, sockets } = fixture({ fetchVersion: options => {
    signal = options.signal;
    return new Promise(resolve => { resolveVersion = resolve; });
  } });
  const connecting = client.connect();
  await tick();
  client.close();
  assert.equal(signal.aborted, true);
  resolveVersion({ isLatest: true, version: [2, 3000, 1057361001] });
  await connecting;
  assert.equal(sockets.length, 0);
  assert.equal(client.diagnostics.snapshot().attempts, 0);
});

test('a live revision cannot open a socket after the native permit expires', async t => {
  let permitActive = true;
  const { client, sockets } = fixture({
    permit: async () => {
      if (!permitActive) throw new RuntimeError('session_expired');
    },
    fetchVersion: async () => {
      permitActive = false;
      return { isLatest: true, version: [2, 3000, 1057361001] };
    },
  });
  t.after(() => client.close());
  await assert.rejects(client.connect(), { code: 'session_expired' });
  assert.equal(sockets.length, 0);
});

test('diagnostics classify only numeric disconnect reasons and known transport codes', () => {
  const cases = [[401, 'logged_out'], [403, 'forbidden'], [408, 'connection_lost_or_timed_out'],
    [411, 'multidevice_mismatch'], [428, 'connection_closed'], [440, 'connection_replaced'],
    [500, 'bad_session'], [503, 'service_unavailable'], [515, 'restart_required'], [405, 'unknown']];
  for (const [code, reason] of cases) assert.equal(disconnectEvidence({ output: { statusCode: code } }).reason, reason);
  assert.equal(disconnectEvidence({ output: { statusCode: '401' }, message: 'loggedOut' }).statusCode, null);
  assert.deepEqual(disconnectEvidence({ output: { statusCode: 500 }, data: { code: 'ENOTFOUND', host: 'PRIVATE' } }), {
    statusCode: 500, reason: 'transport_error', category: 'transport', transportCode: 'ENOTFOUND', nextAction: 'check_network_then_retry',
  });
  assert.equal(disconnectEvidence({ code: 'PRIVATE_TOKEN' }).transportCode, null);
});

test('queue observations survive closure but never reconnect or share mutable state', () => {
  const diagnostics = new ConnectionDiagnostics();
  diagnostics.connecting();
  assert.equal(Object.hasOwn(diagnostics.snapshot(), 'queue'), false);
  const queue = { success: true, ib: true, preview: true, compoundPreview: true, marker: true,
    compoundMarker: true, offlineMessage: true, initialActivationFailed: true,
    activation: 'accepted', batch: 'sent' };
  diagnostics.queue(queue);
  const expected = { ...queue };
  queue.marker = false;
  diagnostics.snapshot().queue.preview = false;
  diagnostics.phase('closed');
  assert.deepEqual(diagnostics.snapshot().queue, expected);
  diagnostics.connecting();
  assert.equal(Object.hasOwn(diagnostics.snapshot(), 'queue'), false);
  diagnostics.queue({ success: true });
  assert.equal(diagnostics.snapshot().queue.marker, false);
});

test('queue diagnostics reproject only exact booleans and closed enums at both boundaries', () => {
  const diagnostics = new ConnectionDiagnostics();
  diagnostics.connecting();
  const raw = { success: 'true', ib: 1, marker: { body: 'PRIVATE_BODY' }, preview: ['PRIVATE_ADDR'],
    offlineMessage: true, activation: 'PRIVATE_IQ', batch: { data: 'PRIVATE_DATA' }, packet: 'PRIVATE_PACKET' };
  const safe = { success: false, ib: false, marker: false, compoundMarker: false, preview: false,
    compoundPreview: false, initialActivationFailed: false, offlineMessage: true, activation: 'idle', batch: 'idle' };
  diagnostics.queue(raw);
  assert.deepEqual(diagnostics.snapshot().queue, safe);
  const receipt = { ...diagnostics.snapshot(), queue: raw };
  assert.deepEqual(connectionDiagnosticsFields({ connectionDiagnostics: receipt }).connectionDiagnostics.queue, safe);
  for (const [activation, batch] of [['pending', 'requested'], ['rejected', 'failed'], ['unconfirmed', 'idle']]) {
    diagnostics.queue({ activation, batch });
    assert.deepEqual(diagnostics.snapshot().queue, { ...safe, offlineMessage: false, activation, batch });
  }
});

test('real connection events retain the final reason after exactly three retries without duplicate sockets', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { client, sockets, phases, close } = fixture();
  t.after(() => client.close());
  await client.connect();
  for (let index = 0; index < 4; index++) {
    const socket = sockets.at(-1);
    close(408, { data: { code: 'ECONNRESET', token: 'PRIVATE_TOKEN' } }, socket);
    close(401, {}, socket); // Late duplicate must not override evidence or schedule another connection.
    await tick();
    let diagnostic = client.diagnostics.snapshot();
    assert.equal(diagnostic.lastFailure.statusCode, 408);
    assert.equal(diagnostic.reconnectAttempts, Math.min(index + 1, 3));
    assert.equal(diagnostic.lastFailure.willRetry, index < 3);
    t.mock.timers.tick(5000); await tick();
    assert.equal(sockets.length, Math.min(index + 2, 4));
  }
  const diagnostic = client.diagnostics.snapshot();
  assert.equal(phases.at(-1), 'disconnected'); assert.equal(diagnostic.attempts, 4);
  assert.equal(diagnostic.lastFailure.retryDelayMs, 0); assert.equal(diagnostic.recentFailures.length, 4);
  assert.ok(connectionRequiredAction(diagnostic));
  assert.ok(!JSON.stringify(diagnostic).includes('PRIVATE'));
});

test('pairing restart has its own one-shot budget and terminal codes never reset credentials', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { client, sockets, phases, close } = fixture(); t.after(() => client.close());
  await client.connect(); const creds = client.data.creds;
  close(515); await tick(); t.mock.timers.tick(1000); await tick();
  assert.equal(sockets.length, 2); assert.equal(client.diagnostics.snapshot().reconnectAttempts, 0);
  close(515); await tick(); t.mock.timers.tick(60000); await tick();
  assert.equal(sockets.length, 2); assert.equal(phases.at(-1), 'disconnected');
  assert.equal(client.diagnostics.snapshot().pairingRestartUsed, true); assert.equal(client.data.creds, creds);
  assert.deepEqual(client.data.attempts, {});
  for (const code of [401, 403, 411, 440, 500, 405, undefined]) {
    await client.connect(); close(code); await tick();
    assert.equal(phases.at(-1), code === 401 ? 'relink_required' : 'disconnected');
    assert.equal(client.diagnostics.snapshot().lastFailure.statusCode, code ?? null);
    assert.equal(client.data.creds, creds);
  }
});

test('recovery keeps previous failure evidence and reports readiness independently', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { client, sockets, close } = fixture(); t.after(() => client.close());
  await client.connect(); close(428); await tick(); t.mock.timers.tick(1500); await tick();
  sockets.at(-1).ev.emit('connection.update', { connection: 'open' }); await tick();
  const diagnostic = client.diagnostics.snapshot();
  assert.equal(diagnostic.stage, 'ready'); assert.equal(diagnostic.everConnected, true);
  assert.ok(diagnostic.lastConnectedAt); assert.equal(diagnostic.lastFailure.statusCode, 428);
  assert.equal(connectionRequiredAction(diagnostic), null);
});

test('receipt, exception and HTTP boundaries reproject only bounded safe evidence', async () => {
  const diagnostics = new ConnectionDiagnostics(); diagnostics.connecting();
  for (let index = 0; index < 9; index++) diagnostics.disconnected({ output: { statusCode: 440 }, message: 'PRIVATE_ERROR',
    data: { token: 'PRIVATE_TOKEN', packet: { body: 'PRIVATE_BODY' } } }, {
    willRetry: false, retryDelayMs: 0, reconnectAttempts: 0, pairingRestartUsed: false,
  });
  diagnostics.phase('disconnected');
  const raw = { ...diagnostics.snapshot(), message: 'PRIVATE_MESSAGE', recentFailures: diagnostics.snapshot().recentFailures.map(failure => ({
    ...failure, reason: 'PRIVATE_REASON', nextAction: 'PRIVATE_ACTION', raw: 'PRIVATE_RAW',
  })) };
  const safe = connectionDiagnosticsFields({ connectionDiagnostics: raw });
  assert.equal(safe.connectionDiagnostics.recentFailures.length, 5);
  assert.equal(safe.connectionDiagnostics.lastFailure.reason, 'connection_replaced');
  assert.ok(!JSON.stringify(safe).includes('PRIVATE'));
  assert.deepEqual(connectionDiagnosticsFields({ connectionDiagnostics: { ...raw, attempts: Infinity } }), {});
  const error = new RuntimeError('session_not_ready', { connectionDiagnostics: raw });
  assert.deepEqual(connectionDiagnosticsFields(error), safe);
  const server = http.createServer((_req, response) => { response.writeHead(400); response.end(JSON.stringify({ error: 'session_not_ready', connectionDiagnostics: raw })); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await assert.rejects(requestControl({ port: server.address().port, token: 'a'.repeat(64) }, { command: 'status' }), error => {
      assert.deepEqual(connectionDiagnosticsFields(error), safe); return true;
    });
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('a dropped local status is retried within its original budget and only for the same worker', async () => {
  const sessionId = '10000000-0000-4000-8000-000000000001';
  let time = 0;
  const clock = { now: () => time, sleep: async ms => { time += ms; } };
  const attempts = [];
  const lost = async remaining => {
    attempts.push(remaining);
    throw new RuntimeError('session_unreachable');
  };
  await assert.rejects(readSessionStatus(lost, sessionId, 60_000, clock), /session_unreachable/);
  assert.deepEqual(attempts, [30_000, 30_000, 30_000, 30_000]);
  assert.equal(time, 1500);
  attempts.length = 0;
  await assert.rejects(readSessionStatus(lost, sessionId, time + 400, clock), /session_unreachable/);
  assert.deepEqual(attempts, [400, 150]);
  assert.equal(time, 1900);

  attempts.length = 0;
  await assert.rejects(readSessionStatus(async remaining => {
    if (!attempts.length) return lost(remaining);
    return { phase: 'ready', sessionId: 'other' };
  }, sessionId, 10_000, clock), /exact_session_required/);
  for (const code of ['control_result_incomplete', 'control_rejected', 'no_active_session', 'session_not_ready']) {
    let calls = 0;
    await assert.rejects(readSessionStatus(async () => {
      calls++;
      throw new RuntimeError(code);
    }, sessionId, 10_000, clock), { code });
    assert.equal(calls, 1);
  }
});

test('local status and the following read never share an idle socket', async () => {
  const sockets = new Set();
  const server = http.createServer((request, response) => {
    sockets.add(request.socket);
    request.resume();
    response.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const endpoint = { port: server.address().port, token: 'a'.repeat(64) };
    await requestControl(endpoint, { command: 'status' });
    await requestControl(endpoint, { command: 'monitor' });
    assert.equal(sockets.size, 2);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('terminal connection failures finish wait with diagnostics instead of another pending loop', async () => {
  for (const phase of ['disconnected', 'relink_required']) {
    const sessionId = '10000000-0000-4000-8000-000000000001';
    const diagnostics = new ConnectionDiagnostics(); diagnostics.connecting();
    diagnostics.disconnected({ output: { statusCode: 401 } }, { willRetry: false,
      retryDelayMs: 0, reconnectAttempts: 0, pairingRestartUsed: false }); diagnostics.phase(phase);
    const state = { sessionId, phase, connectionDiagnostics: diagnostics.snapshot() };
    const result = await waitForSessionChange(async () => state, { '--session': sessionId, '--after-phase': phase });
    assert.equal(result.continuation, undefined); assert.equal(result.connectionDiagnostics.lastFailure.statusCode, 401);
    assert.equal(withSessionContinuation(state).continuation, undefined);
  }
});

test('async provider exceptions retain a safe source without returning exception text', async () => {
  const { client, sockets, fatals } = fixture();
  await client.connect();
  client.save = async () => { throw Object.assign(new Error('PRIVATE_PACKET'), { output: { statusCode: 503 }, data: { token: 'PRIVATE_TOKEN' } }); };
  sockets.at(-1).ev.emit('creds.update', {}); await tick();
  const diagnostic = client.diagnostics.snapshot();
  assert.equal(diagnostic.stage, 'failed'); assert.equal(diagnostic.lastFailure.source, 'operation');
  assert.equal(diagnostic.lastFailure.statusCode, 503); assert.equal(diagnostic.lastFailure.willRetry, false);
  assert.deepEqual(fatals, ['provider_operation_failed']); assert.ok(!JSON.stringify(diagnostic).includes('PRIVATE'));
  client.close();
});
