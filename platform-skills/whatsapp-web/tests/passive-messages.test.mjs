import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import * as sdk from '@whiskeysockets/baileys';
import pino from 'pino';
import { WhatsAppClient } from '../scripts/client.mjs';
import { allowProtocolCommand, childEnvironment, encryptRecord, identityFromEnv, identityKey, storageDirectory } from '../scripts/core.mjs';
import { dependencyRoot } from '../scripts/dependencies.mjs';
import { atomicWrite, deleteVaultKey, ensurePrivateDirectory, nativeHelper, vaultKey } from '../scripts/native.mjs';
import { parseArguments } from '../scripts/trelio-whatsapp.mjs';
import { monitorWaitCode } from '../scripts/passive-messages.mjs';

const chat = '123@s.whatsapp.net', group = '456-789@g.us', self = '999:1@s.whatsapp.net';
const incoming = (id, conversation, timestamp = 100, remoteJid = chat, participant) => ({
  key: { id, remoteJid, fromMe: false, ...(participant && { participant }) },
  message: { conversation }, messageTimestamp: timestamp,
});
const scan = (cursor, target = chat, limit = 100) => ({ command: 'monitor', chat: target, cursor, limit });
const read = ({ messageId, revision, conversationKey }) => ({ command: 'read-reference', messageId, revision, conversationKey });

// Run Baileys' real normalization, content classification and persistence
// format. Only the device socket is synthetic. Any attempt to issue a read
// receipt fails, and no network transport or real account is available.
async function device(t, { saved, accountScope = 'test', snapshotOnly = false, marker = true } = {}) {
  const socket = { ev: new EventEmitter(), ws: new EventEmitter(), user: { id: self }, end() {},
    async query() { return { tag: 'iq', attrs: { type: 'result' } }; },
    readMessages() { assert.fail('unexpected read receipt'); } };
  const failures = [], snapshots = [];
  const client = new WhatsAppClient({
    sdk: { ...sdk, default: options => {
      assert.equal(options.markOnlineOnConnect, false);
      assert.equal(snapshotOnly, false);
      return socket;
    } }, pino, accountScope, snapshotOnly, saved,
    permit: async () => {}, persist: async bytes => snapshots.push(bytes),
    onPhase() {}, onFatal: code => failures.push(code),
  });
  t.after(() => { client.close(); assert.deepEqual(failures, []); });
  if (!saved) {
    client.data.creds.me = socket.user;
    client.upsert(client.data.chats, [{ id: chat, unreadCount: 4 }, { id: group, unreadCount: 2 }]);
  }
  if (!snapshotOnly) {
    await client.connect();
    socket.ev.emit('connection.update', { connection: 'open', receivedPendingNotifications: marker });
    await setImmediate();
  }
  return { client, socket, snapshots };
}

// Exercise the actual locked Baileys receive queue, including its event
// consolidation and terminal no-upsert branches. No web socket is opened:
// only the transport at the very bottom of the SDK is replaced. The sole
// fake decrypt result models a key that the provider has already consumed.
async function queuedDevice(t, saved) {
  const { WebSocketClient } = await import(new URL('./Socket/Client/websocket.js',
    import.meta.resolve('@whiskeysockets/baileys')));
  t.mock.method(WebSocketClient.prototype, 'connect', function () { this.socket = { readyState: 1 }; });
  t.mock.method(WebSocketClient.prototype, 'send', function (_payload, done) { done?.(); return true; });
  t.mock.method(WebSocketClient.prototype, 'close', async function () { this.socket = null; });
  const failures = [];
  let warn;
  const client = new WhatsAppClient({
    sdk: { ...sdk, default: options => {
      assert.equal(options.logger.level, 'silent');
      warn = options.logger.warn;
      return sdk.default({ ...options, fireInitQueries: false,
        makeSignalRepository: (...args) => {
          const repository = sdk.DEFAULT_CONNECTION_CONFIG.makeSignalRepository(...args);
          // Missing PN mappings would issue an IQ over the deliberately
          // disconnected test transport. Keep the fixture's PN identities.
          repository.lidMapping.getLIDForPN = async () => undefined;
          repository.decryptMessage = async () => { throw Error(sdk.MISSING_KEYS_ERROR_TEXT); };
          return repository;
        },
      });
    } }, pino, saved, accountScope: 'test', permit: async () => {}, persist: async () => {},
    onPhase() {}, onFatal: code => failures.push(code),
  });
  t.after(() => { client.close(); assert.deepEqual(failures, []); });
  client.data.creds.me = { id: self, lid: '999:1@lid', name: 'synthetic' };
  client.data.creds.accountSyncCounter = 1;
  client.upsert(client.data.chats, [{ id: chat }, { id: group }]);
  await client.connect();
  // The SDK schedules its initial buffer on nextTick.
  await setImmediate();
  const { ws, ev } = client.socket;
  ev.emit('connection.update', { connection: 'open' });
  // The real dispatcher emits the first child's event, then the whole
  // frame. Calling just one of them hides missed and duplicate requests.
  const ib = (...content) => {
    const frame = { tag: 'ib', attrs: {}, content };
    ws.emit('frame', frame);
    ws.emit('CB:ib,,' + content[0].tag, frame);
    ws.emit('CB:ib', frame);
  };
  const marker = count => ib({ tag: 'offline', attrs: { count: String(count) } });
  const frame = (id, from, content, extra = {}) => ws.emit('CB:message', {
    tag: 'message', attrs: { id, from, t: '1', offline: '1', type: 'text', ...extra }, content,
  });
  const plain = conversation => [{ tag: 'plaintext', attrs: {}, content: sdk.proto.Message.encode({ conversation }).finish() }];
  // Wait for the actual state transition. A timer is never evidence that
  // either the frames or the consolidated events have been handled.
  const settled = async () => {
    while (!client.notificationsReady || ev.isBuffering() || client.pendingMessages.size) await delay(10, undefined, { signal: t.signal });
    await setImmediate();
  };
  return { client, ws, ev, frame, marker, plain, settled, ib, warn };
}

test('only an explicit offline marker finishes initial sync, including count zero', { timeout: 30000 }, async t => {
  const { client, ib, ev, marker, settled } = await queuedDevice(t);
  const fallback = t.mock.method(client.socket, 'sendNode', async () => {});
  ib({ tag: 'offline_preview', attrs: { count: '0' } });
  ev.flush();
  await setImmediate();
  await assert.rejects(client.passive(scan()), { code: 'monitor_sync_pending', waitCode: 'monitor_offline_marker_pending' });
  assert.equal(fallback.mock.callCount(), 0, 'rc14 already requested this batch');
  assert.equal(client.data.streams, undefined);
  marker(0);
  await settled();
  assert.equal((await client.passive(scan())).baselineOnly, true);
});

for (const scenario of ['no preview', 'non-leading preview']) {
  test('monitor asks for one offline batch with ' + scenario, { timeout: 30000 }, async t => {
    const { client, ib, ev, settled } = await queuedDevice(t);
    const activation = t.mock.method(client.socket, 'query', async () => ({tag: 'iq', attrs: {type: 'result'}}));
    const batches = [];
    t.mock.method(client.socket, 'sendNode', async frame => { batches.push(frame); });
    if (scenario === 'non-leading preview') {
      ib({tag: 'other', attrs: {}}, {tag: 'offline_preview', attrs: {count: '0'}});
    }
    await setImmediate();
    assert.deepEqual(batches, []);
    await assert.rejects(client.passive({...scan(), limit: 0}), /limit_invalid/);
    assert.equal(activation.mock.callCount(), 0);
    assert.deepEqual(batches, []);
    for (const target of [chat, group, chat]) {
      await assert.rejects(client.passive(scan(undefined, target)), {waitCode: 'monitor_offline_marker_pending'});
    }
    assert.deepEqual(batches, [{tag: 'ib', attrs: {}, content: [{tag: 'offline_batch', attrs: {count: '100'}}]}]);
    assert.equal(activation.mock.callCount(), scenario === 'no preview' ? 1 : 0);
    assert.equal(client.data.streams, undefined);
    assert.ok(ev.isBuffering());
    ib({tag: 'other', attrs: {}}, {tag: 'offline', attrs: {count: '0'}});
    await settled();
    assert.equal((await client.passive(scan())).baselineOnly, true);
    assert.equal(batches.length, 1);
  });
}

test('a late compound preview gets its own response and a marker wins over a pending write', async t => {
  const { client, ib, ev, settled } = await queuedDevice(t);
  const previous = Promise.withResolvers();
  const activation = t.mock.method(client.socket, 'query', async () => ({ tag: 'iq', attrs: { type: 'result' } }));
  const batches = t.mock.method(client.socket, 'sendNode', () => previous.promise);
  await setImmediate();
  const poll = () => assert.rejects(client.passive(scan()), { waitCode: 'monitor_offline_marker_pending' });
  await poll();
  assert.deepEqual(activation.mock.calls[0].arguments, [{
    tag: 'iq', attrs: { to: sdk.S_WHATSAPP_NET, xmlns: 'passive', type: 'set' },
    content: [{ tag: 'active', attrs: {} }],
  }]);
  await poll();
  assert.equal(batches.mock.callCount(), 1);
  const routing = { tag: 'edge_routing', attrs: {} }, preview = { tag: 'offline_preview', attrs: {} };
  batches.mock.mockImplementation(async () => {});
  ib(routing, preview);
  previous.reject(Error('stale fallback'));
  await setImmediate();
  await poll();
  assert.equal(batches.mock.callCount(), 2);
  assert.equal(client.diagnostics.snapshot().queue.batch, 'sent');
  assert.equal(client.diagnostics.snapshot().queue.compoundPreview, true);
  assert.equal(client.diagnostics.snapshot().queue.activation, 'accepted');
  assert.equal(client.data.streams, undefined);
  assert.ok(ev.isBuffering());
  ib(routing, preview, { tag: 'offline', attrs: { count: '0' } });
  await settled();
  assert.equal(client.diagnostics.snapshot().queue.compoundMarker, true);
  assert.equal(batches.mock.callCount(), 2);
  assert.equal((await client.passive(scan())).baselineOnly, true);
});

for (const leading of [true, false]) {
  test('a preview does not hide failed device activation, leading=' + leading, async t => {
    const { client, ib, warn, marker, settled } = await queuedDevice(t);
    const iq = t.mock.method(client.socket, 'query', async () => ({ tag: 'iq', attrs: { type: 'result' } }));
    const batch = t.mock.method(client.socket, 'sendNode', async () => {});
    ib(...(leading ? [] : [{ tag: 'edge_routing', attrs: {} }]), { tag: 'offline_preview', attrs: {} });
    warn({ err: Error('private') }, 'failed to send initial passive iq');
    await setImmediate();
    for (const target of [chat, group, chat]) {
      await assert.rejects(client.passive(scan(undefined, target)), { waitCode: 'monitor_offline_marker_pending' });
    }
    assert.equal(iq.mock.callCount(), 1);
    assert.equal(batch.mock.callCount(), leading ? 0 : 1);
    assert.equal(client.diagnostics.snapshot().queue.initialActivationFailed, true);
    assert.equal(client.data.streams, undefined);
    marker(0);
    await settled();
    assert.equal((await client.passive(scan())).baselineOnly, true);
  });
}

for (const outcome of ['rejected', 'unconfirmed']) {
  test('activation ' + outcome + ' never fabricates sync or repeats on polling', async t => {
    const { client, socket } = await device(t, { marker: false });
    const activation = Promise.withResolvers();
    const iq = t.mock.method(socket, 'query', () => activation.promise);
    const batches = socket.sendNode = t.mock.fn(async () => {});
    const poll = () => assert.rejects(client.passive(scan()), { waitCode: 'monitor_offline_marker_pending' });
    await poll();
    await poll();
    assert.equal(client.diagnostics.snapshot().queue.activation, 'pending');
    assert.equal(batches.mock.callCount(), 0);
    if (outcome === 'rejected') activation.reject(Error('private'));
    else activation.resolve(undefined);
    await setImmediate();
    await poll();
    await poll();
    assert.equal(iq.mock.callCount(), 1);
    assert.equal(batches.mock.callCount(), 1);
    assert.equal(client.diagnostics.snapshot().queue.activation, outcome);
    assert.equal(client.data.streams, undefined);
  });
}

test('rc14 drains successive pages after just one preview, even with no incoming message bodies', async t => {
  const { client, ws, ib, marker, settled } = await queuedDevice(t);
  const inFlight = Promise.withResolvers();
  const pages = t.mock.method(client.socket, 'sendNode', () => inFlight.promise);
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  ib({ tag: 'offline_preview', attrs: {} });
  await setImmediate();
  const poll = () => assert.rejects(client.passive(scan()), { waitCode: 'monitor_offline_marker_pending' });
  await poll();
  now = 4900;
  ws.emit('frame', { tag: 'receipt', attrs: { offline: '1' } });
  now = 5100;
  await poll();
  assert.equal(pages.mock.callCount(), 0, 'server is still delivering the first page');
  now = 9900;
  ws.emit('frame', { tag: 'iq', attrs: {} });
  await poll();
  assert.equal(pages.mock.callCount(), 1);
  now += 30000;
  ws.emit('frame', { tag: 'notification', attrs: { offline: '1' } });
  now += 30000;
  await poll();
  assert.equal(pages.mock.callCount(), 1, 'no concurrent page writes');
  inFlight.resolve();
  await setImmediate();
  await poll();
  assert.equal(pages.mock.callCount(), 1);
  now += 5000;
  await poll();
  assert.equal(pages.mock.callCount(), 2);
  assert.equal(client.data.streams, undefined, 'silence is never a baseline');
  for (const call of pages.mock.calls) assert.deepEqual(call.arguments[0], {
    tag: 'ib', attrs: {}, content: [{ tag: 'offline_batch', attrs: { count: '100' } }],
  });
  marker(200);
  await settled();
  now += 30000;
  assert.equal((await client.passive(scan())).baselineOnly, true);
  assert.equal(pages.mock.callCount(), 2, 'stop at the authentic end marker');
});

test('a cold poll drains offline pages even when the server skipped the preview', { timeout: 30000 }, async t => {
  const active = await device(t);
  const { nextCursor } = await active.client.passive(scan());
  active.client.close();
  // The restarted SDK has a new queue. Only the committed stream survives.
  const { client, ws, marker, settled, frame, plain } = await queuedDevice(t, active.snapshots.at(-1));
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(client.socket, 'query', async () => ({ tag: 'iq', attrs: { type: 'result' } }));
  const pages = t.mock.method(client.socket, 'sendNode', async () => {});
  const poll = () => assert.rejects(client.passive(scan(nextCursor)), { waitCode: 'monitor_offline_marker_pending' });
  await poll(); // device activation
  await poll(); // first request without a preview
  now += 5000;
  ws.emit('frame', { tag: 'message', attrs: {} });
  await poll();
  assert.equal(pages.mock.callCount(), 1, 'live traffic alone cannot confirm a queue');
  // A full page of service traffic can precede the first monitored message.
  for (let i = 0; i < 100; i++) ws.emit('frame', { tag: 'receipt', attrs: { offline: '1' } });
  now += 4999;
  await poll();
  assert.equal(pages.mock.callCount(), 1);
  now++;
  await poll();
  assert.equal(pages.mock.callCount(), 2, 'the server is waiting for another offline_batch');
  frame('second-page', chat, plain('after stop'));
  marker(101);
  await settled();
  const result = await client.passive(scan(nextCursor));
  assert.equal(result.events.length, 1);
  assert.equal((await client.passive(read(result.events[0]))).message.text, 'after stop');
  assert.deepEqual((await client.passive(scan(result.nextCursor))).events, []);
  assert.equal(pages.mock.callCount(), 2);
});

test('a failed continuation never advances the cursor or starts a retry loop', async t => {
  const { client, ib } = await queuedDevice(t);
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const pages = t.mock.method(client.socket, 'sendNode', async () => { throw Error('write failed'); });
  ib({ tag: 'offline_preview', attrs: {} });
  await setImmediate();
  now += 5000;
  await assert.rejects(client.passive(scan()), {waitCode: 'monitor_offline_marker_pending'});
  now += 30000;
  await assert.rejects(client.passive(scan()), {code: 'provider_not_connected'});
  assert.equal(pages.mock.callCount(), 1);
  assert.equal(client.data.streams, undefined);
});

test('a failed batch cannot release the barrier or poison a new connection', async t => {
  const {client, socket} = await device(t, {marker: false});
  let count = 0;
  socket.sendNode = async () => { count++; throw Error('private transport error'); };
  await assert.rejects(client.passive(scan()), {waitCode: 'monitor_offline_marker_pending'});
  await assert.rejects(client.passive(scan()), {waitCode: 'monitor_offline_marker_pending'});
  await assert.rejects(client.passive(scan()), {code: 'provider_not_connected'});
  assert.equal(client.data.streams, undefined);
  assert.equal(count, 1);
  // Reconnect with an independent emitter. Neither a delayed marker nor an
  // old send failure may affect this connection's request and baseline.
  const replacement = { ...socket, ev: new EventEmitter(), ws: new EventEmitter(), sendNode: async () => { count++; } };
  client.sdk.default = () => replacement;
  await client.connect();
  replacement.ev.emit('connection.update', {connection: 'open'});
  socket.ws.emit('CB:ib', {content: [{tag: 'offline'}]});
  await setImmediate();
  await assert.rejects(client.passive(scan()), {waitCode: 'monitor_offline_marker_pending'});
  await assert.rejects(client.passive(scan()), {waitCode: 'monitor_offline_marker_pending'});
  assert.equal(count, 2);
  replacement.ev.emit('connection.update', {receivedPendingNotifications: true});
  await setImmediate();
  assert.equal((await client.passive(scan())).baselineOnly, true);
});

test('a compound marker, an open buffer and outstanding deliveries have distinct closed reasons', async t => {
  const { client, socket } = await device(t, { marker: false });
  socket.ws.emit('CB:ib', { content: [{ tag: 'edge_routing' }, { tag: 'offline', attrs: { count: '1' } }] });
  socket.ev.isBuffering = () => true;
  await setImmediate();
  await assert.rejects(client.passive(scan()), { code: 'monitor_sync_pending', waitCode: 'monitor_buffer_pending' });
  socket.ev.isBuffering = () => false;
  socket.ws.emit('CB:message', { attrs: { id: 'same', from: group, participant: '111:5@lid', offline: '1' } });
  socket.ev.emit('messages.upsert', { type: 'append', messages: [
    incoming('same', 'different chat'), incoming('same', 'different sender', 100, group, '222@lid'),
  ] });
  socket.ev.emit('messages.upsert', { type: 'notify', messages: [incoming('same', 'not offline', 100, group, '111@lid')] });
  await setImmediate();
  await assert.rejects(client.passive(scan()), { code: 'monitor_sync_pending', waitCode: 'monitor_delivery_pending' });
  socket.ev.emit('messages.upsert', { type: 'append', messages: [incoming('same', 'exact', 100, group, '111@lid')] });
  await setImmediate();
  assert.equal((await client.passive(scan())).baselineOnly, true);
  assert.equal(monitorWaitCode('sensitive data'), 'monitor_sync_pending');
});

test('rc14 terminal frames leave gaps only in an existing affected stream, without stalling other chats', {
  timeout: 30000,
}, async t => {
  const { client, frame, marker, settled, plain } = await queuedDevice(t);
  marker(0);
  await settled();
  const baseline = await client.passive(scan());
  frame('no-key', chat, [{ tag: 'enc', attrs: { type: 'msg' }, content: new Uint8Array([1]) }]);
  frame('secret', chat, [{ tag: 'enc', attrs: { type: 'msmsg' }, content: new Uint8Array() }]);
  frame('expired', chat, [{ tag: 'unavailable', attrs: { type: 'other' } }]);
  frame('excluded', chat, [{ tag: 'unavailable', attrs: { type: 'bot_unavailable_fanout' } }]);
  // A malformed certificate fails in rc14 before upsert and uses the same
  // 500 NACK as a recoverable decrypt failure.
  frame('broken-certificate', chat, [{ tag: 'verified_name', attrs: {}, content: Uint8Array.of(255) }, ...plain('bad')]);
  frame('own', self, plain('own'), { recipient: chat });
  await settled();
  assert.equal(client.data.streams[chat].sequence, 5);
  await assert.rejects(client.passive(scan(baseline.nextCursor)), /monitor_history_gap/);
  const other = await client.passive(scan(undefined, group));
  frame('secret', group, plain('actual'), { participant: '123:5@lid' });
  await settled();
  const page = await client.passive(scan(other.nextCursor, group));
  assert.deepEqual(page.events.map(event => event.senderUserId), ['123@lid']);
  const recovered = (await device(t, { saved: client.serialize() })).client;
  await assert.rejects(recovered.passive(scan(baseline.nextCursor)), /monitor_history_gap/);
  recovered.ingest(['no-key','secret','expired','excluded','broken-certificate'].map(id => incoming(id, 'recovered')));
  assert.equal((await recovered.passive(scan(baseline.nextCursor))).events.length, 5);
});

test('rc14 history coalescing keeps the exact offline upsert once and excludes unrelated history', {
  timeout: 30000,
}, async t => {
  const { client, ev, frame, marker, settled, plain } = await queuedDevice(t);
  marker(0);
  await settled();
  const baseline = await client.passive(scan());
  ev.buffer();
  const upserts = [];
  ev.on('messages.upsert', batch => upserts.push(...batch.messages));
  ev.emit('messaging-history.set', { chats: [], contacts: [],
    messages: [incoming('overlap','backfill'), incoming('other','only history')] });
  frame('overlap', chat, plain('live body'));
  await setImmediate();
  ev.flush();
  await settled();
  assert.equal(upserts.length, 0);
  const page = await client.passive(scan(baseline.nextCursor));
  assert.equal(page.events.length, 1);
  assert.equal((await client.passive(read(page.events[0]))).message.text, 'live body');
  assert.deepEqual((await client.passive(scan(page.nextCursor))).events, []);
});

test('rc14 group collisions, buffered deletions and malformed envelopes are scoped to exact streams', {
  timeout: 30000,
}, async t => {
  const { client, ev, frame, marker, settled, plain } = await queuedDevice(t);
  marker(0);
  await settled();
  const baseline = await client.passive(scan(undefined, group));
  ev.buffer();
  frame('same', group, plain('first'), { participant: '321:5@lid' });
  frame('same', group, plain('second'), { participant: '987:3@lid' });
  frame('gone', group, plain('removed'), { participant: '987:3@lid' });
  await setImmediate();
  ev.emit('messages.delete', { keys: [incoming('gone', '', 1, group, '987@lid').key] });
  ev.flush();
  await settled();
  const page = await client.passive(scan(baseline.nextCursor, group));
  assert.deepEqual(page.events.map(event => event.senderUserId), ['321@lid', '987@lid']);
  frame('broken', group, plain('no participant'));
  await settled();
  await assert.rejects(client.passive(scan(page.nextCursor, group)), /monitor_history_gap/);
  assert.equal((await client.passive(scan())).baselineOnly, true);
});

test('the Windows protocol device admits only read operations while browser pairing remains separate', () => {
  for (const command of ['me','dialogs','contacts','members','read','unread','search','monitor','read-reference'])
    assert.doesNotThrow(() => allowProtocolCommand(command, 'win32'));
  for (const command of ['send','mark-read','group-join','download','forward','policy','browser-snapshot','other']) {
    assert.throws(() => allowProtocolCommand(command,'win32'), /protocol_read_only_on_windows/);
    assert.doesNotThrow(() => allowProtocolCommand(command,'darwin'));
  }
});

test('passive grammar accepts only exact chat IDs and scoped immutable references', () => {
  const cursor = 'wa1.' + 'a'.repeat(64) + '.42';
  assert.deepEqual(parseArguments(['monitor', '--chat', chat, '--cursor', cursor, '--limit', '100']).packet, scan(cursor));
  for (const id of [group, '123@lid', '123@g.us']) assert.equal(parseArguments(['monitor','--chat',id]).packet.chat, id);
  for (const id of ['name', '123-4@lid', '123-4@s.whatsapp.net', '123@newsletter', 'status@broadcast'])
    assert.throws(() => parseArguments(['monitor','--chat',id]), /exact_chat_id_required/);
  for (const flags of [['--chat',group], ['--limit','101'], ['--cursor','0'], ['--mode','browser'], ['--confirm']])
    assert.throws(() => parseArguments(['monitor','--chat',chat,...flags]));
  assert.throws(() => parseArguments(['read-reference', '--message-id', 'raw']), /reference_invalid/);
});

for (const source of ['phone lookup', 'evicted dialog']) {
  test('after stop the existing stream outlives the original chat selection via ' + source, async t => {
    const active = await device(t);
    const target = source === 'phone lookup' ? '123456789@s.whatsapp.net' : chat;
    if (target !== chat) {
      active.socket.onWhatsApp = async () => [{ exists: true, jid: target }];
      await active.client.execute({ command: 'resolve', phone: '+123456789' });
    } else active.client.ingest([incoming('before', 'old')]);
    assert.equal((await active.client.execute({ command: 'read', chat: target })).chatId, target);
    const { nextCursor } = await active.client.passive(scan(undefined, target));
    assert.deepEqual((await active.client.passive(scan(nextCursor, target))).events, []);
    if (target === chat) {
      // Dialog metadata is bounded independently of stream and message retention.
      active.client.upsert(active.client.data.chats, Array.from({ length: 5000 }, (_, i) => ({ id: (1000 + i) + '@lid' })));
      await active.client.save();
    }
    active.client.close();
    const { client, socket } = await device(t, { saved: active.snapshots.at(-1) });
    // A saved position cannot grant an ordinary lookup or a fresh watch.
    await assert.rejects(client.execute({ command: 'read', chat: target }), /chat_not_in_synced_history/);
    await assert.rejects(client.passive(scan(undefined, target)), /chat_not_in_synced_history/);
    const empty = await client.passive(scan(nextCursor, target));
    assert.equal(empty.baselineOnly, false);
    assert.deepEqual(empty.events, []);
    assert.equal(empty.nextCursor, nextCursor);
    await assert.rejects(client.passive(scan(nextCursor, '333@lid')), /cursor_context_mismatch/);
    client.ingest([incoming('after', 'new', 101, target)]);
    const page = await client.passive(scan(empty.nextCursor, target));
    assert.equal(page.events.length, 1);
    assert.equal((await client.passive(read(page.events[0]))).message.text, 'new');
    assert.deepEqual((await client.passive(scan(page.nextCursor, target))).events, []);
    socket.ev.emit('chats.delete', [target]);
    await setImmediate();
    await assert.rejects(client.passive(scan(page.nextCursor, target)), /cursor_context_mismatch/);
  });
}

test('offline append, backfill, own messages and redelivery preserve one durable stream across restarts', async t => {
  const { client, socket, snapshots } = await device(t);
  client.ingest([incoming('original', 'old')]);
  const baseline = await client.passive(scan());
  assert.equal(baseline.baselineOnly, true);
  assert.deepEqual(baseline.events, []);
  assert.deepEqual(baseline.stream, { kind: 'chat', chatId: chat });
  assert.match(baseline.nextCursor, /^wa1\.[0-9a-f]{64}\.0$/);
  socket.ws.emit('CB:message', { attrs: { id: 'offline', from: chat, offline: '1' } });
  await setImmediate();
  await assert.rejects(client.passive(scan(baseline.nextCursor)), /monitor_sync_pending/);
  const first = incoming('offline', 'first'), late = incoming('late', 'second', 70);
  const own = incoming('own','not an incoming message'); own.key.fromMe = true;
  socket.ev.emit('messaging-history.set', { chats: [], contacts: [], messages: [incoming('backfill', 'historical')] });
  socket.ev.emit('messages.upsert', { type: 'append', messages: [first, own] });
  socket.ev.emit('messages.upsert', { type: 'notify', messages: [first, late, incoming('original','old'), incoming('tie', 'third', 70)] });
  await setImmediate();
  const page = await client.passive(scan(baseline.nextCursor, chat, 1));
  assert.equal(page.hasMore, true);
  assert.equal(page.events.length, 1);
  assert.equal(page.events[0].senderUserId, chat);
  assert.equal(page.events[0].id, 'message:' + page.events[0].messageId);
  assert.match(page.events[0].messageId, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(page.events).includes('first'), false);
  assert.deepEqual(page.readState, { marksRead: false, readReceiptsSent: false });
  assert.deepEqual(page, await client.passive(scan(baseline.nextCursor, chat, 1)));
  assert.equal(client.data.chats[chat].unreadCount, 4);
  const saved = snapshots.at(-1);
  const restored = (await device(t, { saved })).client;
  restored.ingest([first, late]);
  const next = await restored.passive(scan(page.nextCursor));
  assert.equal(next.hasMore, false);
  assert.equal(next.events.length, 2);
  assert.deepEqual((await restored.passive(scan(next.nextCursor))).events, []);
  // A later baseline does not reset the shared generation or the older cursor.
  assert.equal((await restored.passive(scan())).nextCursor, next.nextCursor);
  assert.equal((await restored.passive(scan(baseline.nextCursor))).events.length, 3);
  const reader = (await device(t, { saved, snapshotOnly: true })).client;
  const rows = await Promise.all([...page.events, ...next.events].map(event => reader.passive(read(event))));
  assert.deepEqual(rows.map(row => row.message.text), ['first', 'second', 'third']);
  assert.equal(rows[0].protocol, 'whatsapp-message-read/v1');
  assert.equal(rows[0].reference.senderUserId, chat);
  assert.equal(rows[0].message.id, page.events[0].messageId);
  await assert.rejects(reader.passive(scan()), /unsupported_option/);
  const different = (await device(t, { saved, accountScope: 'other company' })).client;
  await assert.rejects(different.passive(scan(page.nextCursor)), /cursor_context_mismatch/);
  await assert.rejects(different.passive(read(page.events[0])), /reference_not_found/);
});

test('protobuf timestamps, captioned attachments and replies retain their exact revision in the vault', async t => {
  const { client } = await device(t);
  const baseline = await client.passive(scan());
  const incomingMedia = sdk.proto.WebMessageInfo.fromObject({
    ...incoming('caption', '', 1730012345),
    message: { imageMessage: { mimetype: 'image/jpeg', fileLength: 1024, caption: 'captioned',
      contextInfo: { stanzaId: 'parent' } } },
  });
  client.ingest([incomingMedia]);
  const page = await client.passive(scan(baseline.nextCursor));
  const reader = (await device(t, { saved:client.serialize(), snapshotOnly:true })).client;
  const result = await reader.passive(read(page.events[0]));
  assert.equal(result.message.timestamp, 1730012345);
  assert.equal(result.message.text, 'captioned');
  assert.equal(result.message.attachment.size, 1024);
  assert.equal(result.message.replyTo, 'parent');
});

test('groups isolate senders and exact reads validate the current revision only for the requested message', async t => {
  const { client, socket } = await device(t);
  const baseline = await client.passive(scan(undefined, group));
  const one = incoming('same','one', 80, group, '111:4@lid'), two = incoming('same','two', 80, group, '222@s.whatsapp.net');
  client.ingest([one, two]);
  const page = await client.passive(scan(baseline.nextCursor, group));
  const [a, b] = page.events;
  assert.deepEqual([a.senderUserId,b.senderUserId], ['111@lid', '222@s.whatsapp.net']);
  assert.notEqual(a.messageId, b.messageId);
  await assert.rejects(client.passive({ ...read(a), chat }), /reference_not_found/);
  socket.ev.emit('messages.update', [{ key: one.key, update: {
    message: { editedMessage: { message: { conversation: 'changed' } } } } }]);
  await setImmediate();
  await assert.rejects(client.passive(read(a)), /reference_changed/);
  const changed = await client.passive({ ...read(a), chat: group });
  assert.equal(changed.unavailable, 'changed');
  assert.equal(Object.hasOwn(changed, 'message'), false);
  await assert.rejects(client.passive({ ...read(a), chat: group, revision: '0'.repeat(64) }), /reference_changed/);
  client.ingest([one], false);
  client.ingest([one]);
  await assert.rejects(client.passive(read(a)), /reference_changed/);
  socket.ev.emit('messages.update', [{ key: one.key, update: { message: null } }]);
  await setImmediate();
  await assert.rejects(client.passive(read(a)), /reference_not_found/);
  const deleted = await client.passive({ ...read(a), chat: group });
  assert.equal(deleted.unavailable, 'deleted');
  assert.equal(Object.hasOwn(deleted, 'message'), false);
  await assert.rejects(client.passive({ ...read(a), chat: group, messageId: '0'.repeat(64) }), /reference_not_found/);
  assert.equal((await client.passive(read(b))).message.text, 'two');
  assert.deepEqual((await client.passive(scan(baseline.nextCursor, group))).events, [b]);
  assert.deepEqual((await client.passive(scan(page.nextCursor, group))).events, []);
});

test('revoke and whole-chat clear advance only confirmed deletions, ciphertext waits for its exact payload', async t => {
  const { client, socket } = await device(t);
  const baseline = await client.passive(scan());
  const a = incoming('1','one'), b = incoming('2','two'), c = incoming('3','three');
  client.ingest([a, b, c]);
  socket.ev.emit('messages.delete', { keys: [c.key, a.key, b.key] });
  await setImmediate();
  assert.deepEqual(client.data.streams[chat].deleted, [[1,3]]);
  const page = await client.passive(scan(baseline.nextCursor));
  assert.deepEqual(page.events, []);
  assert.notEqual(page.nextCursor, baseline.nextCursor);
  const d = incoming('4','four');
  client.ingest([{ key:d.key, messageStubType:sdk.proto.WebMessageInfo.StubType.CIPHERTEXT }]);
  await assert.rejects(client.passive(scan(page.nextCursor)), /monitor_history_gap/);
  client.ingest([d]);
  assert.equal((await client.passive(scan(page.nextCursor))).events.length, 1);
  socket.ev.emit('messages.delete', { all:true, jid:chat });
  await setImmediate();
  assert.deepEqual((await client.passive(scan(page.nextCursor))).events, []);
  client.ingest([incoming('5', 'new')]);
  const restored = (await device(t, { saved:client.serialize() })).client;
  const after = await restored.passive(scan(baseline.nextCursor));
  assert.equal(after.events.length, 1);
  assert.equal((await restored.passive(read(after.events[0]))).message.text, 'new');
});

test('lost coverage, re-pair, incomplete sync and failed persistence cannot advance a checkpoint', async t => {
  const { client, socket } = await device(t);
  const baseline = await client.passive(scan());
  client.ingest([incoming('removed','not retained')]);
  client.data.messages = {};
  await assert.rejects(client.passive(scan(baseline.nextCursor)), /monitor_history_gap/);
  delete client.data.streams[chat];
  await assert.rejects(client.passive(scan(baseline.nextCursor)), /cursor_context_mismatch/);
  socket.ev.isBuffering = () => true;
  await assert.rejects(client.passive(scan()), /monitor_sync_pending/);
  socket.ev.isBuffering = () => false;
  client.persist = async () => { throw Error('disk unavailable'); };
  await assert.rejects(client.passive(scan()), /disk unavailable/);
});

// A throwaway dependency tree intercepts the socket constructor only in the
// synthetic account's config root. The actual CLI, host mutex, native guard,
// encrypted vault, worker framing and cleanup all run unchanged in CI.
async function stagedSocket(root) {
  const base = await dependencyRoot(root);
  const dependencies = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url))).dependencies;
  for (const [name, version] of Object.entries(dependencies)) {
    const directory = path.join(base, 'node_modules', name);
    await fs.mkdir(directory, { recursive: true });
    const module = name === '@whiskeysockets/baileys';
    await fs.writeFile(path.join(directory,'package.json'), JSON.stringify({ name, version, main:'index.js', type: module ? 'module' : 'commonjs' }));
    if (!module) {
      await fs.writeFile(path.join(directory,'index.js'), name === 'pino' ? 'module.exports = () => ({});' : 'module.exports = {};');
      continue;
    }
    // Read a synthetic event for this one connection. A second connection
    // for read-reference would add a line and fail the connection count.
    await fs.writeFile(path.join(directory,'index.js'), `
      export * from ${JSON.stringify(import.meta.resolve('@whiskeysockets/baileys'))};
      import { proto } from ${JSON.stringify(import.meta.resolve('@whiskeysockets/baileys'))};
      import { EventEmitter } from 'node:events';
      import fs from 'node:fs';
      export const fetchLatestWaWebVersion = async () => ({ version: [2, 3, 4], isLatest: false });
      export default ({ auth }) => {
        const ev = new EventEmitter(), ws = new EventEmitter();
        fs.appendFileSync(${JSON.stringify(path.join(root,'connections'))}, '+');
        setImmediate(() => {
          const messages = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(root,'events.json'))},'utf8'));
          for (const {key} of messages) ws.emit('CB:message', { tag: 'message', attrs: {
            id: key.id, from: key.remoteJid, offline: '1', t: '100',
          } });
          // Both a cold service and a shared one can be ready before its
          // decryption queue finishes. Simulate that ordering at native IPC.
          ev.emit('connection.update', { connection: 'open', receivedPendingNotifications: true });
          setImmediate(() => ev.emit('messages.upsert', {
            type: 'append', messages: messages.map(item => proto.WebMessageInfo.fromObject(item)),
          }));
        });
        return { ev, ws, user: auth.creds.me, end() {},
          async onWhatsApp() { return [{ exists: true, jid: '123456789@s.whatsapp.net' }]; } };
      };
    `);
  }
}

test('native CLI uses one linked protocol device for cold polls, exact reads and active chat leases', {
  skip: !['darwin','win32'].includes(process.platform), timeout: 240_000,
}, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'wa-sub-')));
  const env = { ...childEnvironment(), TRELIO_CONFIG_HOME: root, TRELIO_SKILL_ID: 'whatsapp-web',
    TRELIO_SKILL_COMPANY_ID: randomUUID(), TRELIO_SKILL_MEMBER_ID: randomUUID(),
    TRELIO_SKILL_ACCOUNT_JSON: JSON.stringify({ id: randomUUID(), companyBinding: 'a'.repeat(64), providerRef: null }),
    TRELIO_BROWSER_SESSION_MODULE_URL: new URL('../../../_contracts/agent-workspaces-runtime/host-runtime/scripts/trelio-browser-session.mjs', import.meta.url).href };
  const identity = identityFromEnv(env), directory = storageDirectory(root, identity);
  const cli = fileURLToPath(new URL('../scripts/trelio-whatsapp.mjs', import.meta.url));
  const invoke = async (args, owner, nodeOptions = []) => JSON.parse((await promisify(execFile)(process.execPath, [...nodeOptions,cli,...args], {
    env: owner ? { ...env, TRELIO_SKILL_RUNTIME_SESSION_ID: owner } : env, timeout: 180000, windowsHide: true,
  })).stdout);
  const poll = ['monitor','--chat',chat,'--limit','100'];
  const owner = randomUUID();
  let helper, key, active;
  try {
    helper = await nativeHelper(root);
    await ensurePrivateDirectory(directory, helper);
    await assert.rejects(invoke(poll), error => error.stderr.includes('protocol_login_required'));
    await assert.rejects(fs.access(path.join(directory,'session.json')), { code:'ENOENT' });
    await stagedSocket(root);
    const { client } = await device(t);
    key = await vaultKey(helper, directory, identityKey(identity), true);
    const ciphertext = encryptRecord(key, identity, { schema: 1, serialized: client.serialize() });
    await atomicWrite(path.join(directory,'session.json'), ciphertext, helper);
    const events = path.join(root, 'events.json');
    await fs.writeFile(events, '[]');
    const baseline = await invoke(poll);
    assert.equal(baseline.baselineOnly, true);
    await fs.writeFile(events, JSON.stringify([incoming('synthetic-id', 'synthetic body')]));
    const page = await invoke([...poll,'--cursor',baseline.nextCursor]);
    assert.equal(page.events.length, 1);
    const [event] = page.events;
    assert.equal((await fs.readFile(path.join(directory,'session.json'),'utf8')).includes('synthetic body'), false);
    const exact = ['read-reference','--message-id',event.messageId,'--expected-revision',event.revision,
      '--expected-conversation-key',event.conversationKey];
    const result = await invoke(exact);
    assert.equal(result.message.text, 'synthetic body');
    assert.equal(await fs.readFile(path.join(root,'connections'),'utf8'), '++');
    await assert.rejects(fs.access(path.join(directory,'lease.json')), { code:'ENOENT' });
    await fs.writeFile(events, JSON.stringify([incoming('synthetic-id', 'synthetic body'), incoming('borrowed', 'new')]));
    active = await invoke(['start'], owner);
    const borrowed = await invoke([...poll,'--cursor',page.nextCursor]);
    assert.equal(borrowed.events.length, 1);
    assert.notEqual(borrowed.events[0].messageId, event.messageId);
    assert.deepEqual((await invoke([...poll,'--cursor',borrowed.nextCursor])).events, []);
    assert.equal((await invoke([...exact,'--chat',chat])).message.id, event.messageId);
    assert.equal((await invoke(['status','--session',active.sessionId], owner)).phase, 'ready');
    const input = path.join(directory, 'request.json');
    await atomicWrite(input, JSON.stringify({ command: 'dialogs' }), helper);
    const request = ['request', '--session', active.sessionId, '--input', input];
    assert.equal((await invoke(request, owner)).dialogs[0].id, chat);
    if (process.platform === 'win32') {
      await atomicWrite(input, JSON.stringify({ command:'mark-read', chat, dryRun:true, requestId:randomUUID() }), helper);
      await assert.rejects(invoke(request, owner), error => error.stderr.includes('protocol_read_only_on_windows'));
    }
    // Only macOS supports provider phone lookup. Start the watch while
    // its proof is in memory, then require a brand new process per poll.
    let continuation = [...poll, '--cursor', borrowed.nextCursor];
    if (process.platform === 'darwin') {
      await atomicWrite(input, JSON.stringify({ command: 'resolve', phone: '+123456789' }), helper);
      const { chatId } = await invoke(request, owner);
      const target = ['monitor', '--chat', chatId];
      continuation = [...target, '--cursor', (await invoke(target)).nextCursor];
    }
    assert.equal(await fs.readFile(path.join(root,'connections'),'utf8'), '+++');
    assert.equal((await invoke(['stop','--session',active.sessionId], owner)).phase, 'closed');
    active = null;
    await fs.writeFile(events, '[]');
    // A cold CLI must observe the new worker before dispatching monitor.
    // Break the first loopback request in that CLI only. No control key,
    // request body or response leaves the process. The very same native
    // worker must complete this poll, with no second device connection.
    const interrupt = path.join(root, 'interrupt.cjs');
    const interrupted = path.join(root, 'interrupted');
    await fs.writeFile(interrupt, `
      const channel = require('node:diagnostics_channel').channel('http.client.request.start');
      function disconnect({ request }) {
        if (request.host !== '127.0.0.1') return;
        channel.unsubscribe(disconnect);
        require('node:fs').writeFileSync(${JSON.stringify(interrupted)}, 'once');
        request.destroy();
      }
      channel.subscribe(disconnect);
    `);
    const empty = await invoke(continuation, undefined, ['--require', interrupt]);
    assert.equal(await fs.readFile(interrupted, 'utf8'), 'once');
    assert.equal(await fs.readFile(path.join(root,'connections'),'utf8'), '++++');
    assert.equal(empty.nextCursor, continuation.at(-1));
    assert.deepEqual(empty.events, []);
    await fs.writeFile(events, JSON.stringify([incoming('post-stop', 'new after stop', 101, continuation[2])]));
    const afterStop = await invoke(continuation);
    assert.equal(afterStop.events.length, 1);
    continuation[continuation.length - 1] = afterStop.nextCursor;
    assert.deepEqual((await invoke(continuation)).events, []);
    assert.equal(await fs.readFile(path.join(root,'connections'),'utf8'), '++++++');
    await assert.rejects(fs.access(path.join(directory,'lease.json')), { code:'ENOENT' });
  } finally {
    if (active) await invoke(['stop','--session',active.sessionId], owner).catch(() => {});
    if (key) {
      key.fill(0);
      await deleteVaultKey(helper,directory,identityKey(identity));
      if (process.platform === 'darwin') {
        await assert.rejects(vaultKey(helper, directory, identityKey(identity)), { code: 'native_keychain_key_missing' });
      } else {
        await assert.rejects(fs.access(path.join(directory, 'key.dpapi')), { code:'ENOENT' });
      }
    }
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
