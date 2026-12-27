import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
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
async function device(t, { saved, accountScope = 'test', snapshotOnly = false } = {}) {
  const socket = { ev: new EventEmitter(), ws: new EventEmitter(), user: { id: self }, end() {},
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
    socket.ev.emit('connection.update', { connection: 'open', receivedPendingNotifications: true });
    await setImmediate();
  }
  return { client, socket, snapshots };
}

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
        const ev = new EventEmitter();
        fs.appendFileSync(${JSON.stringify(path.join(root,'connections'))}, '+');
        setImmediate(() => {
          const messages = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(root,'events.json'))},'utf8'));
          ev.emit('messages.upsert', { type: 'append', messages: messages.map(item => proto.WebMessageInfo.fromObject(item)) });
          ev.emit('connection.update', { connection: 'open', receivedPendingNotifications: true });
        });
        return { ev, user: auth.creds.me, end() {} };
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
  const invoke = async (args, owner) => JSON.parse((await promisify(execFile)(process.execPath, [cli,...args], {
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
    active = await invoke(['start'], owner);
    assert.deepEqual((await invoke([...poll,'--cursor',page.nextCursor])).events, []);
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
    assert.equal(await fs.readFile(path.join(root,'connections'),'utf8'), '+++');
    assert.equal((await invoke(['stop','--session',active.sessionId], owner)).phase, 'closed');
    active = null;
  } finally {
    if (active) await invoke(['stop','--session',active.sessionId], owner).catch(() => {});
    if (key) { key.fill(0); await deleteVaultKey(helper,directory,identityKey(identity)); }
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
