// Exercise the same session implementation as the signed host.
process.env.TRELIO_BROWSER_SESSION_MODULE_URL = new URL('../../_contracts/agent-workspaces-runtime/host-runtime/scripts/trelio-browser-session.mjs', import.meta.url).href;
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import { buildRuntimePackage } from './build-runtime-package.mjs';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const sessionId = '11111111-1111-4111-8111-111111111111';
const providers = { gosuslugi: 'trelio-gosuslugi', 't-bank': 'trelio-t-bank',
  'whatsapp-web': 'trelio-whatsapp', 'gas-pravosudie': 'trelio-gas-pravosudie' };
const options = { '--session': sessionId, '--after-phase': 'credentials_required', '--timeout-seconds': '1' };

for (const [skill, cli] of Object.entries(providers)) {
  const runtime = await import(`../${skill}/scripts/session-wait.mjs`);
  const parser = await import(`../${skill}/scripts/${cli}.mjs`);
  test(`${skill}: recover the first dropped status, never retry a dispatched action`, async t => {
    const calls = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        const packet = JSON.parse(body);
        calls.push(packet.command);
        assert.equal(packet.sessionId, sessionId);
        if (calls.length !== 2) return res.socket.destroy();
        res.end(JSON.stringify({ sessionId, phase: 'ready' }));
      });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    const control = { port: server.address().port, token: 'b'.repeat(64) };
    const result = await runtime.waitForSessionChange(
      ms => parser.requestControl(control, { command: 'status', sessionId }, ms),
      { ...options, '--timeout-seconds': '5' });
    assert.equal(result.phase, 'ready');
    await assert.rejects(parser.requestControl(control, { command: 'resume', sessionId }),
      { code: 'session_unreachable' });
    assert.deepEqual(calls, ['status', 'status', 'resume']);
  });
  test(`${skill}: submit completion is observable without a chat message or replay`, async () => {
    let clock = 0, reads = 0;
    const result = await runtime.waitForSessionChange(async budget => {
      assert.ok(Number.isInteger(budget) && budget > 0 && budget <= 1000);
      return { sessionId, phase: ++reads === 1 ? 'credentials_required' : 'configured', expiresAt: 12345 };
    }, options, { now: () => clock, sleep: async ms => { clock += ms; } });
    assert.equal(reads, 2);
    assert.equal(result.phase, 'configured');
    assert.equal(result.expiresAt, 12345, 'wait must not renew the procedure');
    assert.deepEqual(result.wait, { changed: true, timedOut: false });
    assert.equal(result.continuation, undefined);
  });
  test(`${skill}: pending returns a bounded exact continuation; another step returns immediately`, async () => {
    let clock = 0;
    const state = { sessionId, phase: 'credentials_required', expiresAt: 12345 };
    const pending = await runtime.waitForSessionChange(async () => state, options,
      { now: () => clock, sleep: async ms => { clock += ms; } });
    assert.equal(clock, 1000);
    assert.deepEqual(pending.wait, { changed: false, timedOut: true });
    const parsed = parser.parseArguments(pending.continuation.arguments);
    assert.equal(parsed.command, 'wait');
    assert.equal(parsed.options['--session'], sessionId);
    const challenge = await runtime.waitForSessionChange(async () => ({ ...state, phase: 'code_required' }), options);
    assert.equal(challenge.phase, 'code_required');
    assert.equal(challenge.wait.timedOut, false);
    assert.equal(challenge.continuation.arguments[4], 'code_required');
    assert.equal(runtime.withSessionContinuation(state).continuation.arguments[4], 'credentials_required');
    const ready = { sessionId, phase: 'ready' };
    assert.equal(runtime.withSessionContinuation(ready), ready, 'reused ready session needs no continuation');
    for (const seconds of ['0', '31', '1.5', '01', '-1']) assert.throws(() =>
      parser.parseArguments(['wait', '--session', sessionId, '--after-phase', 'starting', '--timeout-seconds', seconds]));
    assert.throws(() => parser.parseArguments(['wait', '--session', sessionId]));
    assert.throws(() => parser.parseArguments([...pending.continuation.arguments, '--confirm']));
  });
  test(`${skill}: terminal failure, expiry and session mismatch never become successful input`, async () => {
    for (const phase of ['closed', 'failed', 'authorization_failed']) {
      const failure = await runtime.waitForSessionChange(async () => ({ sessionId, phase, error: 'session_expired' }), options);
      assert.equal(failure.error, 'session_expired');
      assert.equal(failure.continuation, undefined);
    }
    await assert.rejects(runtime.waitForSessionChange(async () => ({ sessionId: 'other', phase: 'ready' }), options),
      /exact_session_required/);
    const denied = Object.assign(new Error('scope_denied'), { code: 'scope_denied' });
    let calls = 0;
    await assert.rejects(runtime.waitForSessionChange(async () => { calls++; throw denied; }, options), /scope_denied/);
    assert.equal(calls, 1, 'authority errors must not be retried');
    assert.equal(runtime.finishedReceiptPhase({ sessionId, phase: 'configured' }, sessionId), 'configured');
    assert.equal(runtime.finishedReceiptPhase({ sessionId, phase: 'configured', error: 'storage_failed' }, sessionId), 'closed');
    assert.equal(runtime.finishedReceiptPhase({ sessionId, phase: 'ready' }, sessionId), 'closed');
    assert.equal(runtime.finishedReceiptPhase({ sessionId: 'other', phase: 'configured' }, sessionId), 'closed');
  });
  test(`${skill}: waiting code is delivered in the signed package`, async () => {
    const built = buildRuntimePackage(fileURLToPath(new URL(`../${skill}/`, import.meta.url)));
    const pkg = JSON.parse(built.packageBytes.toString('utf8'));
    const source = await fs.readFile(new URL(`../${skill}/scripts/session-wait.mjs`, import.meta.url));
    const packaged = pkg.files.find(file => file.path === 'scripts/session-wait.mjs');
    assert.ok(packaged);
    assert.deepEqual(Buffer.from(packaged.contentBase64, 'base64'), source);
  });
}

test('safe status retries are bounded and never replay a different command', async () => {
  const { waitForSessionChange } = await import('../gosuslugi/scripts/session-wait.mjs');
  let clock = 0, calls = 0;
  const result = await waitForSessionChange(async () => {
    if (++calls <= 3) throw Object.assign(new Error('session_unreachable'), { code: 'session_unreachable' });
    return { sessionId, phase: 'ready' };
  }, { ...options, '--timeout-seconds': '30' }, { now: () => clock, sleep: async ms => { clock += ms; } });
  assert.equal(calls, 4); assert.equal(result.phase, 'ready'); assert.equal(clock, 1500);
});

for (const [skill, cli] of [['max-web', 'trelio-max'], ['telegram-web', 'trelio-telegram-web']]) {
  test(`${skill}: only exact assisted status recovers, click and stop run once`, async t => {
    const { requestAssistControl } = await import(`../${skill}/scripts/${cli}.mjs`);
    const calls = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        const packet = JSON.parse(body);
        calls.push(packet.command);
        if (calls.length !== 2 && calls.length !== 3) return res.socket.destroy();
        res.end(JSON.stringify({ sessionId: calls.length === 2 ? sessionId : 'other', phase: 'active' }));
      });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    const record = { sessionId, port: server.address().port, token: 'c'.repeat(64) };
    assert.equal((await requestAssistControl(record, 'status')).phase, 'active');
    for (const command of ['status', 'click', 'stop']) {
      await assert.rejects(requestAssistControl(record, command), { code: /ASSIST_SESSION_UNAVAILABLE$/ });
    }
    assert.deepEqual(calls, ['status', 'status', 'status', 'click', 'stop']);
  });
}

for (const skill of ['gosuslugi', 't-bank']) {
  test(`${skill}: a standalone Playwright client sends exactly the native permit check`, async t => {
    const { requestPermit } = await import(`../${skill}/scripts/transport.mjs`);
    const calls = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        calls.push(JSON.parse(body));
        if (calls.length === 2) return res.socket.destroy();
        res.end(JSON.stringify({ permitted: true }));
      });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    // Only the external SDK can run without a host. Never take an import
    // target from the browser callback's peer-supplied descriptor.
    const control = { port: server.address().port, token: 'a'.repeat(64), leaseId: sessionId,
      browserSessionModuleUrl: 'file:///invalid-peer-path.mjs' };
    const host = process.env.TRELIO_BROWSER_SESSION_MODULE_URL;
    try {
      delete process.env.TRELIO_BROWSER_SESSION_MODULE_URL;
      assert.deepEqual(await requestPermit(control), { permitted: true });
      await assert.rejects(requestPermit(control), { code: 'session_unreachable' });
    } finally {
      process.env.TRELIO_BROWSER_SESSION_MODULE_URL = host;
    }
    const expected = { command: 'authorization-permit', sessionId };
    assert.deepEqual(calls, [expected, expected]);
  });
}
