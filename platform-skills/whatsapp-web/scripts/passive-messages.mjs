import { randomUUID } from 'node:crypto';
import { digest, requireThat, RuntimeError } from './core.mjs';

export const isChatId = value => typeof value === 'string' && /^(?:\d+@(?:s\.whatsapp\.net|lid)|\d+(?:-\d+)?@g\.us)$/.test(value);
const hash = value => digest(JSON.stringify(value));
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const cursorPattern = /^wa1\.([a-f0-9]{64})\.(0|[1-9]\d*)$/;
// The same retention as the encrypted message cache applies to evidence
// of deleted references. Expired evidence becomes "unknown", never success.
export const MAX_MESSAGES = 10000;
const readState = { marksRead: false, readReceiptsSent: false };

// The public commands and the worker share one exact DTO. Never dispatch a
// mutation, accept a display name or infer a chat from the newest message.
export function validatePassive(packet) {
  const scan = packet.command === 'monitor';
  const fields = scan ? ['limit', 'cursor'] : ['messageId', 'revision', 'conversationKey'];
  requireThat(Object.keys(packet).every(key => ['command','sessionId','chat',...fields].includes(key)), 'unsupported_option');
  if (scan || packet.chat !== undefined) requireThat(isChatId(packet.chat), 'exact_chat_id_required');
  if (scan) {
    requireThat(Number.isInteger(packet.limit) && packet.limit >= 1 && packet.limit <= 100, 'limit_invalid');
    if (packet.cursor !== undefined) requireThat(typeof packet.cursor === 'string' && cursorPattern.test(packet.cursor), 'cursor_invalid');
  } else {
    requireThat(packet.command === 'read-reference' && hex(packet.messageId) && hex(packet.revision) &&
      typeof packet.conversationKey === 'string' && /^whatsapp-conversation\/v1\.[a-f0-9]{64}$/.test(packet.conversationKey), 'reference_invalid');
  }
  return packet;
}

export function passiveArguments(command, options) {
  const flags = command === 'monitor' ? { '--limit':'limit', '--cursor':'cursor' }
    : { '--message-id':'messageId', '--expected-revision':'revision', '--expected-conversation-key':'conversationKey' };
  flags['--chat'] = 'chat';
  const packet = { command };
  for (let i = 0; i < options.length; i += 2) {
    const name = options[i], value = options[i + 1];
    requireThat(Object.hasOwn(flags, name) && value !== undefined && !Object.hasOwn(packet, flags[name]), 'unsupported_option');
    if (name === '--limit') requireThat(/^[1-9]\d*$/.test(value), 'limit_invalid');
    packet[flags[name]] = name === '--limit' ? Number(value) : value;
  }
  if (command === 'monitor') packet.limit ??= 100;
  return validatePassive(packet);
}

// Use arrival order in the encrypted device history. Timestamps can repeat
// or move backwards, and a history import can contain arbitrarily old rows.
// Only a new SDK upsert (notify or offline append) gets a sequence number.
// Delivery/status changes and a replay of a cached message retain its number.
export function arrival(client, raw, previous, live) {
  if (previous) return previous.passiveOrder;
  const stream = client.data.streams?.[raw.key.remoteJid];
  if (!stream || !live || raw.key.fromMe !== false) return;
  // A placeholder occupies its position until the SDK supplies the body.
  // Losing it must look like missing coverage, never a successful empty poll.
  if (!raw.message && raw.messageStubType === client.sdk.proto.WebMessageInfo.StubType.CIPHERTEXT)
    return ++stream.sequence;
  if (raw.message && client.sdk.isRealMessage(raw) && !raw.message.editedMessage) return ++stream.sequence;
}

// Explicit source deletions and cache eviction have very different meanings.
// Preserve only ranges of revoked sequence numbers, never the deleted body.
// A range also lets a whole-chat clear advance the next poll in one step.
export function recordDeletion(client, raw) {
  const order = raw?.passiveOrder;
  if (!order) return;
  const stream = client.data.streams[raw.key.remoteJid];
  if (raw.passiveProof) {
    // Retain an opaque digest only for an exact reference we actually
    // returned. An unknown ID must never authorize skipping a lost event.
    const proofs = client.data.deletedReferences ??= [];
    proofs.push(raw.passiveProof);
    if (proofs.length > MAX_MESSAGES) proofs.splice(0, proofs.length - MAX_MESSAGES);
  }
  const ranges = stream.deleted ??= [];
  let start = order, end = order, index = 0;
  while (index < ranges.length && ranges[index][1] < start - 1) index++;
  while (index < ranges.length && ranges[index][0] <= end + 1) {
    const [range] = ranges.splice(index, 1);
    start = Math.min(range[0], start);
    end = Math.max(range[1], end);
  }
  ranges.splice(index, 0, [start, end]);
}

// A random generation lives in the authenticated vault. Re-pairing or deleting
// a chat cannot silently resume an old cursor, even for the same telephone.
// Neither a JID nor an arbitrary provider string enters the chat notification.
function scope(client, chat, stream) {
  const self = client.selfChatId(client.socket?.user?.id || client.data.creds.me?.id);
  requireThat(self && client.accountScope, 'self_identity_unavailable');
  return hash(['wa1', client.accountScope, self, chat, stream.generation]);
}

function identity(client, chat, binding, raw) {
  const senderUserId = chat.endsWith('@g.us') ? client.sdk.jidNormalizedUser(raw.key.participant || '') : chat;
  return { senderUserId, messageId: hash([binding, senderUserId, raw.key.id]) };
}

function reference(client, chat, binding, raw, { senderUserId, messageId } = identity(client, chat, binding, raw)) {
  requireThat(/^\d+@(s\.whatsapp\.net|lid)$/.test(senderUserId) && raw.key.fromMe === false &&
    typeof raw.key.id === 'string' && raw.key.id && raw.message && client.sdk.isRealMessage(raw), 'monitor_history_gap');
  const view = client.view(raw);
  // Receipts evolve independently of the text. Hash the stable visible
  // content, including captions and reply targets, not the SDK status enum.
  requireThat(typeof view.text === 'string', 'reference_invalid');
  const revision = hash([messageId, view.timestamp, view.type, view.text, view.replyTo, view.attachment]);
  return { id: 'message:' + messageId, messageId, chatId: chat, senderUserId, outgoing: false,
    conversationKey: 'whatsapp-conversation/v1.' + binding, revision };
}

async function monitor(client, { chat, cursor, limit }) {
  const first = cursor === undefined;
  // Select a known chat when starting a watch. A continuation already has
  // an exact JID and must match the account, device, chat and generation
  // stored in the vault below. Repeating discovery would make it depend on
  // a process-local phone lookup (lost on stop) or evictable dialog metadata.
  // A deleted stream still rejects the old cursor and cannot be recreated by it.
  if (first) requireThat(client.exactChat(chat) === chat, 'exact_chat_id_required');
  client.data.streams ??= {};
  if (first && !client.data.streams[chat]) client.data.streams[chat] = { generation: randomUUID(), sequence: 0 };
  const stream = client.data.streams[chat];
  requireThat(stream, 'cursor_context_mismatch');
  const binding = scope(client, chat, stream);
  let position = stream.sequence;
  const events = [];
  if (!first) {
    const [, expected, value] = cursorPattern.exec(cursor);
    requireThat(expected === binding, 'cursor_context_mismatch');
    position = Number(value);
    requireThat(Number.isSafeInteger(position) && position <= stream.sequence, 'cursor_invalid');
    // Only a recorded source deletion can bridge a hole. Missing cache
    // entries after a crash/eviction cannot be skipped or acknowledged.
    const rows = new Map(Object.values(client.data.messages)
      .filter(raw => raw.key.remoteJid === chat && raw.passiveOrder > position).map(raw => [raw.passiveOrder, raw]));
    const deleted = stream.deleted || [];
    let index = 0;
    while (position < stream.sequence && events.length < limit) {
      while (index < deleted.length && deleted[index][1] <= position) index++;
      if (index < deleted.length && deleted[index][0] <= position + 1) {
        position = deleted[index][1];
        continue;
      }
      const raw = rows.get(++position);
      requireThat(raw?.message, 'monitor_history_gap');
      const ref = reference(client, chat, binding, raw);
      raw.passiveProof = proof(ref);
      events.push({ kind: 'new', ...ref });
    }
  }
  const result = { schemaVersion: 1, baselineOnly: first, stream: { kind: 'chat', chatId: chat }, events,
    nextCursor: 'wa1.' + binding + '.' + position, hasMore: position < stream.sequence, readState };
  // Return a position only after the worker has durably stored the underlying
  // encrypted generation and history. A lost host response can safely repeat.
  await client.save();
  return result;
}

function proof({ messageId, conversationKey, revision }) {
  return hash([messageId, conversationKey, revision]);
}

function unavailable({ messageId, chat, revision, conversationKey }, reason) {
  return { schemaVersion: 1, protocol: 'whatsapp-message-read/v1', unavailable: reason, readState,
    reference: { id: 'message:' + messageId, chatId: chat, messageId, outgoing: false, revision, conversationKey } };
}

function readReference(client, packet) {
  const chats = packet.chat ? [packet.chat] : Object.keys(client.data.streams || {});
  for (const chat of chats) {
    const stream = client.data.streams?.[chat];
    if (!stream) continue;
    const binding = scope(client, chat, stream);
    if ('whatsapp-conversation/v1.' + binding !== packet.conversationKey) continue;
    // Only the host's exact-chat form consumes a negative receipt. An agent
    // following a notification without --chat still receives a hard refusal.
    if (packet.chat && client.data.deletedReferences?.includes(proof(packet))) return unavailable(packet, 'deleted');
    for (const raw of Object.values(client.data.messages)) {
      if (raw.key.remoteJid !== chat || !raw.passiveOrder || !raw.message) continue;
      // Older unrelated messages may since have been edited or revoked.
      // Check only the exact referenced item against its revision.
      const candidate = identity(client, chat, binding, raw);
      if (candidate.messageId !== packet.messageId) continue;
      const ref = reference(client, chat, binding, raw, candidate);
      if (ref.revision !== packet.revision && packet.chat && raw.passiveProof === proof(packet))
        return unavailable(packet, 'changed');
      requireThat(ref.revision === packet.revision, 'reference_changed');
      return { schemaVersion: 1, protocol: 'whatsapp-message-read/v1', reference: ref,
        coverage: { textComplete: true }, readState, message: { ...client.view(raw), id: ref.messageId, outgoing: false } };
    }
  }
  requireThat(false, 'reference_not_found');
}

// The CLI retries just one pre-read IPC code. Carry the exact barrier stage
// alongside it so the final deadline reports a closed code without any JID,
// message counts, payload, or SDK details.
export function monitorWaitCode(code) {
  return ['monitor_offline_marker_pending', 'monitor_buffer_pending', 'monitor_delivery_pending'].includes(code)
    ? code : 'monitor_sync_pending';
}

export async function passiveMessage(client, packet) {
  validatePassive(packet);
  // A cold exact reader consumes the vault committed by monitor. It never
  // opens another socket for every candidate in a page. An active worker
  // must finish synchronisation before exposing the current revision.
  if (client.snapshotOnly) requireThat(packet.command === 'read-reference', 'unsupported_option');
  else {
    requireThat(client.connected, 'monitor_sync_pending');
    // Only a validated, authorized poll may initiate an offline batch.
    // A snapshot read never connects, and an ordinary chat need not poll.
    if (packet.command === 'monitor' && !client.notificationsReady) client.requestOfflineBatch();
    const waitCode = !client.notificationsReady ? 'monitor_offline_marker_pending'
      : client.socket.ev.isBuffering?.() ? 'monitor_buffer_pending'
      : client.pendingMessages.size ? 'monitor_delivery_pending' : null;
    if (waitCode) throw Object.assign(new RuntimeError('monitor_sync_pending'), { waitCode });
  }
  return packet.command === 'monitor' ? monitor(client, packet) : readReference(client, packet);
}
