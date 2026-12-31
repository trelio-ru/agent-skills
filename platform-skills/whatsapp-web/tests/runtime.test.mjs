import './http-host-fixture.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as sdk from '@whiskeysockets/baileys';
import pino from 'pino';
import { encryptRecord, decryptRecord, identityFromEnv, configRoot, RuntimeError, LEASE_MS, RUNTIME_VERSION, childEnvironment } from '../scripts/core.mjs';
import { WhatsAppClient, messageView, validateRequest, providerStatus } from '../scripts/client.mjs';
import { parseArguments, requestControl } from '../scripts/trelio-whatsapp.mjs';
import { createHandoff } from '../scripts/handoff.mjs';
import { nativeHelper, ensurePrivateDirectory, vaultKey, deleteVaultKey } from '../scripts/native.mjs';
import { registerKeychainUpgrade } from '../../../scripts/test-support/keychain-upgrade.mjs';
registerKeychainUpgrade({
  vaultKey, deleteVaultKey, source: new URL('../scripts/native-macos.swift', import.meta.url),
  fingerprint: 'fa4882992e478ce185f8859f237f5c1efed4548978fbfe50edce39d5b8866137',
  // Cache locations from skill-whatsapp-web-v2.3.5, independent of runtime lookup.
  oldCache: {
    arm64: 'd9b9ec409951f7db260649f931ee6fbaf94cf18d6159f8b3077045b8cf911875',
    x64: '185f672aa75ecd23907966b9cf627985e67ac76c4bc14c95cc32751c29046ee3',
  },
});

const chat='12345678901@s.whatsapp.net';
function fixture(policy='confirm') {
  const saved=[], calls=[];
  const client=new WhatsAppClient({sdk,pino,permit:async()=>{},persist:async value=>saved.push(value),onPhase:()=>{},onQr:()=>{},onFatal:()=>{}});
  client.connected=true; client.data.policy=policy;
  client.data.chats[chat]={id:chat,name:'Тест',unreadCount:3};
  client.socket={sendMessage:async(id,message,options)=>{calls.push({id,message,options});return {key:{remoteJid:id,id:options.messageId,fromMe:true},message:{conversation:message.text},messageTimestamp:10};},end:()=>{}};
  return {client,calls,saved};
}
const request=()=>({command:'send',chat,text:'Синтетический текст',requestId:crypto.randomUUID()});
async function authorized(client, packet) {
  const preview=await client.execute({...packet,dryRun:true});
  return client.execute({...packet,confirm:true,approvalHash:preview.approvalHash});
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function eventFixture() {
  const context=fixture(),socket=context.client.socket;
  socket.ev=new EventEmitter();socket.ws=new EventEmitter();
  context.client.sdk={...sdk,default:()=>socket};
  await context.client.connect();
  return {...context,socket};
}

test('the worker lease version follows the package that removes persistent authorization',async()=>{
  const release=JSON.parse(await fs.readFile(new URL('../release.json',import.meta.url),'utf8'));
  assert.equal(RUNTIME_VERSION,release.runtime.version);
  assert.notEqual(RUNTIME_VERSION,'1.2.0');
});
test('me projects only the current authenticated account chat ID without device or raw profile data',async()=>{
  const {client,calls}=fixture('read-only');
  client.socket.user={id:'99999999999:42@s.whatsapp.net',name:'PRIVATE_PROFILE',lid:'PRIVATE_LID',extra:'PRIVATE_METADATA'};
  client.data.contacts[chat]={id:chat,name:'PRIVATE_PROFILE'};
  const result=await client.execute({command:'me'});
  assert.deepEqual(result,{chatId:'99999999999@s.whatsapp.net',isSelf:true});
  assert.deepEqual(calls,[]);
  client.socket.user={id:'888:3@lid'};
  assert.deepEqual(await client.execute({command:'me'}),{chatId:'888@lid',isSelf:true});
  client.close();
});
test('self identity is not inferred from contacts, missing account metadata or a disconnected socket',async()=>{
  const {client}=fixture();
  client.data.contacts[chat]={id:chat,name:'My account'};
  for(const id of [undefined,'','555@g.us','invalid','777@newsletter']){
    client.socket.user={id};
    await assert.rejects(client.execute({command:'me'}),/self_identity_unavailable/);
  }
  client.socket.user={id:chat};client.connected=false;
  await assert.rejects(client.execute({command:'me'}),/provider_not_connected/);
  client.close();
});
test('the exact self chat supports an initial send with no synced dialog and retains the normal preview guard',async()=>{
  const {client,socket,calls}=await eventFixture();client.data.policy='confirm';client.data.chats={};
  socket.user={id:'12345678901:7@s.whatsapp.net'};
  const me=await client.execute({command:'me'});
  assert.deepEqual((await client.execute({command:'read',chat:me.chatId})).messages,[]);
  const packet={...request(),chat:me.chatId};
  await assert.rejects(client.execute(packet),/exact_approval_required/);
  const preview=await client.execute({...packet,dryRun:true});const original=socket.sendMessage;
  socket.sendMessage=async(id,content,options)=>{
    socket.ws.emit('CB:ack,class:message',{attrs:{class:'message',from:id,id:options.messageId}});
    await tick();return original(id,content,options);
  };
  const result=await client.execute({...packet,confirm:true,approvalHash:preview.approvalHash});
  assert.equal(result.serverAcknowledged,true);assert.equal(calls.length,1);assert.equal(calls[0].id,me.chatId);
  await assert.rejects(client.execute({command:'read',chat:'77777777777@s.whatsapp.net'}),/chat_not_in_synced_history/);
  client.close();
});

test('a server ACK received before send resolves survives the pending echo and vault restart',async()=>{
  const {client,socket,saved}=await eventFixture(),packet=request();let sends=0;
  socket.sendMessage=async(id,content,options)=>{
    sends++;
    socket.ws.emit('CB:ack,class:message',{attrs:{class:'message',from:id,id:options.messageId}});
    await tick();
    return sdk.proto.WebMessageInfo.fromObject({key:{remoteJid:id,id:options.messageId,fromMe:true},message:{conversation:content.text},status:1});
  };
  const result=await authorized(client,packet);
  assert.equal(sends,1);assert.equal(result.verified,true);assert.equal(result.serverAcknowledged,true);
  assert.equal(result.delivered,false);assert.equal(result.read,false);assert.equal(result.providerStatus,2);
  const restored=new WhatsAppClient({sdk,pino,saved:saved.at(-1),permit:async()=>{},persist:async()=>{}});
  const after=await restored.execute({command:'result',requestId:packet.requestId});
  assert.equal(after.serverAcknowledged,true);assert.equal(after.delivered,false);assert.equal(after.providerStatus,2);
  client.close();
});
test('delivery before message upsert is retained and protobuf enum names are normalized',async()=>{
  const {client,socket}=await eventFixture(),id=crypto.randomUUID();
  client.data.attempts[id]={chatId:chat,messageId:'OUT',state:'submitted'};
  socket.ev.emit('messages.update',[{key:{remoteJid:chat,id:'OUT',fromMe:true},update:{status:3}}]);
  await tick();
  client.ingest([{key:{remoteJid:chat,id:'OUT',fromMe:true},message:{conversation:'synthetic'},status:'PENDING'}]);
  const result=await client.execute({command:'result',requestId:id});
  assert.equal(result.serverAcknowledged,true);assert.equal(result.delivered,true);assert.equal(result.read,false);
  assert.equal(providerStatus('READ',sdk),4);assert.equal(providerStatus('PENDING',sdk),1);
  assert.equal(providerStatus('unknown',sdk),null);assert.equal(providerStatus('2',sdk),null);
  assert.equal(messageView({key:{id:'M',remoteJid:chat},message:{conversation:'synthetic'},status:'READ'},sdk).status,4);
  client.close();
});
test('send waits for a delayed server ACK but does not turn a group member receipt into delivery to all',async()=>{
  const {client,socket}=await eventFixture(),packet=request();const original=socket.sendMessage;
  socket.sendMessage=async(id,content,options)=>{
    setTimeout(()=>socket.ws.emit('CB:ack,class:message',{attrs:{class:'message',from:id,id:options.messageId}}),20);
    return original(id,content,options);
  };
  const result=await authorized(client,packet);assert.equal(result.serverAcknowledged,true);assert.equal(result.delivered,false);
  const groupRequest=crypto.randomUUID();
  client.data.attempts[groupRequest]={chatId:'555@g.us',messageId:'GROUP',state:'submitted',providerStatus:2};
  socket.ev.emit('message-receipt.update',[{key:{remoteJid:'555@g.us',id:'GROUP',fromMe:true},receipt:{userJid:chat,receiptTimestamp:100}}]);
  await tick();assert.equal(client.confirmation(groupRequest).delivered,false);
  client.close();
});
test('confirmations require exact outgoing ID and chat, or the stored provider LID mapping',async()=>{
  const {client,socket}=await eventFixture(),id=crypto.randomUUID();
  client.data.attempts[id]={chatId:chat,messageId:'OUT',state:'submitted'};
  for(const key of [{remoteJid:chat,id:'OTHER',fromMe:true},{remoteJid:chat,id:'OUT',fromMe:false},
    {remoteJid:'55555555555@s.whatsapp.net',id:'OUT',fromMe:true},{remoteJid:'555@g.us',id:'OUT',fromMe:true}]){
    assert.equal(await client.recordConfirmation(key,3,socket),false);
  }
  const lidKey={remoteJid:'999@lid',id:'OUT',fromMe:true};
  assert.equal(await client.recordConfirmation(lidKey,3,socket),false);
  socket.signalRepository={lidMapping:{getPNForLID:async lid=>lid==='999@lid'?chat:null}};
  assert.equal(await client.recordConfirmation(lidKey,3,socket),true);
  assert.equal(client.confirmation(id).delivered,true);
  client.close();
});
test('negative server ACK is reported without claiming success or replaying the send',async()=>{
  const {client,socket}=await eventFixture(),packet=request();let sends=0;
  socket.sendMessage=async(id,content,options)=>{
    sends++;socket.ws.emit('CB:ack,class:message',{attrs:{class:'message',from:id,id:options.messageId,error:'463'}});
    await tick();
    return {key:{remoteJid:id,id:options.messageId,fromMe:true},message:{conversation:content.text},status:1};
  };
  const result=await authorized(client,packet);
  assert.equal(sends,1);assert.equal(result.verified,false);assert.equal(result.serverAcknowledged,false);
  assert.equal(result.providerRejected,true);assert.equal(result.providerStatus,0);
  await assert.rejects(authorized(client,packet),/request_already_attempted/);
  client.close();
});
test('closing the session ends confirmation waiting without implying acknowledgement',async()=>{
  const {client}=fixture(),id=crypto.randomUUID();client.data.attempts[id]={state:'submitted',chatId:chat,messageId:'WAIT'};
  const pending=client.waitForConfirmation(id);client.close();
  const result=await pending;assert.equal(result.serverAcknowledged,false);assert.equal(client.confirmationWaiters.size,0);
});

test('vault binds identity, detects tampering, and preserves binary SDK keys without plaintext persistence',()=>{
  const key=crypto.randomBytes(32),identity={skill:'whatsapp-web',company:'a',member:'b',connection:'c'};
  const serialized=JSON.stringify({secret:Buffer.from('SYNTHETIC_ONLY')},sdk.BufferJSON.replacer);
  const encrypted=encryptRecord(key,identity,{serialized});
  assert.ok(!encrypted.includes('SYNTHETIC_ONLY'));
  assert.deepEqual(JSON.parse(decryptRecord(key,identity,encrypted).serialized,sdk.BufferJSON.reviver).secret,Buffer.from('SYNTHETIC_ONLY'));
  assert.throws(()=>decryptRecord(key,{...identity,connection:'d'},encrypted));
  const envelope=JSON.parse(encrypted);const bytes=Buffer.from(envelope.data,'base64');bytes[0]^=1;envelope.data=bytes.toString('base64');
  assert.throws(()=>decryptRecord(key,identity,JSON.stringify(envelope)));
});
test('host identity and CLI reject secret/TTL options; only bounded request-file transport exists',()=>{
  assert.throws(()=>identityFromEnv({}));
  assert.equal(configRoot({LOCALAPPDATA:'C:\\Users\\Example\\AppData\\Local'},'win32'),'C:\\Users\\Example\\AppData\\Local\\Trelio');
  assert.throws(()=>configRoot({},'win32'),/config_home_invalid/);
  assert.throws(()=>configRoot({},'linux'),/unsupported_platform/);
  for(const flag of ['--headless','--qr','--password','--ttl','--extend'])assert.throws(()=>parseArguments(['start',flag,'x']));
  assert.equal(LEASE_MS,1800000);
  assert.equal(parseArguments(['request','--session',crypto.randomUUID(),'--input','/tmp/request.json']).command,'request');
  assert.throws(()=>validateRequest({command:'send',chat,text:'hello'}));
  assert.throws(()=>validateRequest({command:'read',chat,script:'process.exit()'}));
  assert.deepEqual(childEnvironment({PATH:'/safe',DEBUG:'*',NODE_OPTIONS:'--inspect',PASSWORD:'x'}),{PATH:'/safe'});
});
test('reads retain unread and partial coverage; equal display names never resolve an action',async()=>{
  const {client,calls}=fixture();
  client.ingest([{key:{remoteJid:chat,id:'IN',fromMe:false},message:{conversation:'Проверка'},messageTimestamp:1}]);
  const result=await client.execute({command:'read',chat});
  assert.equal(result.messages[0].text,'Проверка');assert.equal(result.coverage.complete,false);
  assert.equal(client.data.chats[chat].unreadCount,3);assert.deepEqual(calls,[]);
  client.data.chats['999@g.us']={id:'999@g.us',name:'Тест'};
  await assert.rejects(client.execute({command:'read',chat:'Тест'}),/chat_ambiguous/);
  assert.equal((await client.execute({command:'read',chat})).messages.length,1);
});

test('mark-read submits a single chat app-state patch for an approved personal or group boundary', async t => {
  for (const id of [chat, '22222222222@lid', '111-222@g.us']) await t.test(id, async () => {
    const { client, calls, saved } = fixture();
    const group = id.endsWith('@g.us');
    const participant = '33333333333:2@s.whatsapp.net';
    const key = { remoteJid: id, id: 'LAST', fromMe: false, ...(group ? { participant } : {}) };
    client.data.chats[id] = { id, name: 'Тест', unreadCount: 4, lastMessageRecvTimestamp: '10' };
    const other = '99999999@s.whatsapp.net';
    client.data.chats[other] = { id: other, unreadCount: 2 };
    client.ingest([{ key, messageTimestamp: '10', message: { conversation: 'Синтетическое сообщение' } }]);
    const packet = { command: 'mark-read', chat: id, requestId: crypto.randomUUID() };
    const patches = [];
    client.socket.readMessages = async () => assert.fail('chat state updates must not send message receipts');
    client.socket.chatModify = async (settings, target) => {
      assert.equal(JSON.parse(saved.at(-1)).attempts[packet.requestId].state, 'attempted');
      const patch = sdk.chatModificationToAppPatch(settings, target);
      patches.push(patch);
      // The real SDK may emit a local zero as its own event after submission.
      client.upsert(client.data.chats, [{ id: target, unreadCount: 0 }]);
    };
    const preview = await client.execute({ ...packet, dryRun: true });
    assert.deepEqual(preview.payload.settings, {
      markRead: true, lastMessages: [{ key, messageTimestamp: 10 }],
    });
    assert.equal((await client.execute({ command: 'read', chat: id })).messages.length, 1);
    assert.equal(client.data.chats[id].unreadCount, 4);
    assert.equal(patches.length, 0);
    const confirmed = { ...packet, confirm: true, approvalHash: preview.approvalHash };
    const outcome = await client.execute(confirmed);
    assert.equal(patches.length, 1);
    assert.deepEqual(patches[0].index, ['markChatAsRead', id]);
    const action = patches[0].syncAction.markChatAsReadAction;
    assert.equal(action.read, true);
    assert.equal(action.messageRange.lastMessageTimestamp, 10);
    assert.equal(action.messageRange.messages[0].key.remoteJid, id);
    if (group) {
      assert.equal(action.messageRange.messages[0].key.participant, '33333333333@s.whatsapp.net');
      assert.equal(client.exactMessage(id, 'LAST').key.participant, participant);
    }
    assert.deepEqual(outcome.readThrough, { messageId: 'LAST', timestamp: 10 });
    assert.equal(outcome.state, 'submitted');
    assert.equal(outcome.verified, false);
    assert.equal(client.data.chats[other].unreadCount, 2);
    assert.deepEqual(calls, []);
    const restored = new WhatsAppClient({ sdk, pino, saved: saved.at(-1),
      permit: async () => {}, persist: async () => assert.fail('reading the journal must not write') });
    assert.deepEqual(await restored.execute({ command: 'result', requestId: packet.requestId }), {
      requestId: packet.requestId, chatId: id, state: 'submitted', readThrough: outcome.readThrough, verified: false,
    });
    await assert.rejects(client.execute(confirmed), /exact_approval_required/);
    assert.equal(patches.length, 1);
  });
});

test('mark-read requires a current group key and approval and refuses replay after an ambiguous write', async () => {
  const { client, saved } = fixture('read-only');
  const group = '111-222@g.us';
  const participant = '33333333333@s.whatsapp.net';
  const ingest = (id, timestamp, sender) => client.ingest([{ key: { remoteJid: group, id, fromMe: false, participant: sender },
    messageTimestamp: timestamp, message: { conversation: 'Синтетическое сообщение' } }]);
  client.data.chats[group] = { id: group, name: 'Группа', unreadCount: 3, conversationTimestamp: 11 };
  const packet = { command: 'mark-read', chat: group, requestId: crypto.randomUUID() };
  const preview = () => client.execute({ ...packet, dryRun: true });
  const confirm = hash => client.execute({ ...packet, confirm: true, approvalHash: hash });
  let writes = 0;
  client.socket.chatModify = async () => { writes++; throw new Error('simulated lost app-state update result'); };
  await assert.rejects(preview(), /read_only_policy/);
  await assert.rejects(confirm('unused'), /read_only_policy/);
  assert.throws(() => validateRequest({ ...packet, chat: 'Группа' }), /exact_chat_id_required/);
  assert.throws(() => validateRequest({ ...packet, limit: 1 }), /unsupported_option/);
  client.data.policy = 'confirm';
  ingest('OLDER', 10, participant);
  await assert.rejects(preview(), /chat_history_required_for_mark_read/);
  ingest('CURRENT', 11);
  await assert.rejects(preview(), /chat_history_required_for_mark_read/);
  ingest('CURRENT', 11, participant);
  const old = await preview();
  ingest('NEW', 12, participant);
  await assert.rejects(confirm(old.approvalHash), /exact_approval_required/);
  assert.equal(writes, 0);
  const fresh = await preview();
  await assert.rejects(confirm(fresh.approvalHash), /mutation_result_ambiguous/);
  const stored = JSON.parse(saved.at(-1)).attempts[packet.requestId];
  assert.equal(stored.state, 'ambiguous');
  assert.deepEqual(stored.readThrough, { messageId: 'NEW', timestamp: 12 });
  const retry = await preview();
  await assert.rejects(confirm(retry.approvalHash), /request_already_attempted/);
  assert.equal((await client.execute({ command: 'result', requestId: packet.requestId })).state, 'ambiguous');
  assert.equal(writes, 1);
});
test('recent dialogs find a differently named contractor beyond the former first page without changing unread',async()=>{
  const {client,calls,saved}=fixture('read-only');
  for(let i=0;i<40;i++){
    const id=`${10000000000+i}@s.whatsapp.net`;
    client.data.chats[id]={id,name:`Синтетический контакт ${i}`,unreadCount:i===0?5:0};
    client.ingest([{key:{remoteJid:id,id:`OLD${i}`},message:{conversation:'Старая переписка'},messageTimestamp:100+i}]);
  }
  const contractor='99999999999@s.whatsapp.net';
  client.data.chats[contractor]={id:contractor,name:'Подрядчик',unreadCount:1};
  client.ingest([{key:{remoteJid:contractor,id:'LATEST'},message:{conversation:'Предложение по работам'},messageTimestamp:1000}]);
  assert.deepEqual((await client.execute({command:'dialogs',query:'Предполагаемое имя'})).dialogs,[]);
  const result=await client.execute({command:'dialogs',limit:2});
  assert.equal(result.dialogs[0].id,contractor);assert.equal(result.dialogs[0].lastMessageTimestamp,1000);
  assert.equal(result.dialogs[0].lastMessageId,'LATEST');assert.equal(result.coverage.order,'newest');
  assert.equal(result.coverage.historyReceivedThisSession,false);assert.equal(result.coverage.hasMore,true);
  assert.equal(client.data.chats[contractor].unreadCount,1);assert.deepEqual(calls,[]);assert.deepEqual(saved,[]);
  client.close();
});
test('dialog activity separates provider metadata from locally stored bodies and puts unknown dates last',async()=>{
  const {client}=fixture();
  client.data.chats[chat].conversationTimestamp=500;
  client.ingest([{key:{remoteJid:chat,id:'KNOWN'},message:{conversation:'Синтетический текст'},messageTimestamp:9}]);
  const unknown='999@lid',metadata='888@lid';
  client.data.chats[unknown]={id:unknown};
  client.data.chats[metadata]={id:metadata,conversationTimestamp:{toNumber:()=>1000}};
  const result=await client.execute({command:'dialogs'});
  assert.deepEqual(result.dialogs.map(row=>row.id),[metadata,chat,unknown]);
  assert.equal(result.dialogs[0].lastMessageTimestamp,null);assert.equal(result.dialogs[0].lastActivityTimestamp,1000);
  assert.equal(result.dialogs[1].lastMessageTimestamp,9);assert.equal(result.dialogs[1].lastActivityTimestamp,500);
  assert.deepEqual((await client.execute({command:'dialogs',order:'oldest'})).dialogs.map(row=>row.id),[chat,metadata,unknown]);
  assert.deepEqual((await client.execute({command:'dialogs',until:'1970-01-01T00:08:20Z'})).dialogs.map(row=>row.id),[chat]);
  client.close();
});
test('date-only search includes captionless media, filenames and live updates without a history batch',async()=>{
  const {client,calls,saved}=fixture('read-only');
  const timestamp=Date.parse('2026-01-15T10:00:00+03:00')/1000;
  client.ingest([
    {key:{remoteJid:chat,id:'OLD'},message:{conversation:'Вчерашний текст'},messageTimestamp:timestamp-86400},
    {key:{remoteJid:chat,id:'TEXT'},message:{conversation:'Цена работ'},messageTimestamp:timestamp},
    {key:{remoteJid:chat,id:'FILE'},message:{documentMessage:{fileName:'Предложение.pdf',url:'https://private.example',mediaKey:Buffer.from('PRIVATE')}},messageTimestamp:timestamp+1},
    {key:{remoteJid:chat,id:'VIDEO'},message:{videoMessage:{mimetype:'video/mp4'}},messageTimestamp:timestamp+2}
  ]);
  const range={since:'2026-01-15T00:00:00+03:00',until:'2026-01-15T23:59:59+03:00'};
  for(const query of [undefined,'','   ']){
    const result=await client.execute({command:'search',...range,...(query===undefined?{}:{query})});
    assert.deepEqual(result.messages.map(row=>row.id),['VIDEO','FILE','TEXT']);
    assert.equal(result.coverage.historyReceivedThisSession,false);assert.equal(result.coverage.complete,false);
    assert.ok(!JSON.stringify(result).includes('PRIVATE')&&!JSON.stringify(result).includes('private.example'));
  }
  assert.deepEqual((await client.execute({command:'search',query:'предложение.pdf',...range})).messages.map(row=>row.id),['FILE']);
  assert.equal(client.data.chats[chat].unreadCount,3);assert.deepEqual(calls,[]);assert.deepEqual(saved,[]);
  client.close();
});
test('recent search uses numeric timestamps and stable bounded pages with date and ordering guards',async()=>{
  const {client}=fixture();
  for(const [id,time] of [['NINE',9],['TEN',10],['TIE',10],['UNKNOWN',null]])
    client.ingest([{key:{remoteJid:chat,id},message:{conversation:'Синтетический текст'},messageTimestamp:time}]);
  const first=await client.execute({command:'search',limit:1});
  assert.equal(first.messages[0].timestamp,10);assert.equal(first.coverage.hasMore,true);
  const seen=[first.messages[0].id];let cursor=first.coverage.nextCursor;
  while(cursor){
    const next=await client.execute({command:'search',limit:1,cursor});
    seen.push(...next.messages.map(row=>row.id));cursor=next.coverage.nextCursor;
  }
  assert.deepEqual(new Set(seen),new Set(['TEN','TIE','NINE','UNKNOWN']));assert.equal(seen.length,4);
  assert.deepEqual((await client.execute({command:'search',order:'oldest'})).messages.map(row=>row.timestamp),[9,10,10,null]);
  await assert.rejects(client.execute({command:'search',cursor:first.coverage.nextCursor,order:'oldest'}),/cursor_context_mismatch/);
  await assert.rejects(client.execute({command:'search',cursor:first.coverage.nextCursor,query:'другой'}),/cursor_context_mismatch/);
  assert.deepEqual((await client.execute({command:'search',until:'1970-01-01T00:00:09Z'})).messages.map(row=>row.id),['NINE']);
  await assert.rejects(client.execute({command:'search',since:'2026-01-16T00:00:00Z',until:'2026-01-15T00:00:00Z'}),/search_date_range_invalid/);
  await assert.rejects(client.execute({command:'dialogs',since:'2026-01-15'}),/search_date_invalid/);
  assert.throws(()=>validateRequest({command:'search',order:'invalid'}),/invalid_order/);
  assert.throws(()=>validateRequest({command:'read',chat,order:'oldest'}),/invalid_order/);
  client.close();
});
test('recent dialog pagination binds dates and direction and keeps timestamp ties distinct',async()=>{
  const {client}=fixture();client.data.chats={};
  for(const [id,time] of [['1@lid',9],['2@lid',10],['3@lid',10],['4@lid',null]])client.data.chats[id]={id,conversationTimestamp:time};
  const first=await client.execute({command:'dialogs',limit:2});
  assert.deepEqual(first.dialogs.map(row=>row.id),['2@lid','3@lid']);
  const next=await client.execute({command:'dialogs',limit:2,cursor:first.coverage.nextCursor});
  assert.deepEqual(next.dialogs.map(row=>row.id),['1@lid','4@lid']);assert.equal(next.coverage.hasMore,false);
  await assert.rejects(client.execute({command:'dialogs',cursor:first.coverage.nextCursor,order:'oldest'}),/cursor_context_mismatch/);
  await assert.rejects(client.execute({command:'dialogs',cursor:first.coverage.nextCursor,since:'1970-01-01T00:00:09Z'}),/cursor_context_mismatch/);
  client.close();
});
test('current messages supersede old on-demand snapshots during recent discovery',async()=>{
  const {client}=fixture();
  const message={key:{remoteJid:chat,id:'SAME'},message:{conversation:'Прежний текст'},messageTimestamp:9};
  client.data.historyRequests.extra={messages:[message]};
  client.ingest([{...message,message:{conversation:'Обновлённый текст'},messageTimestamp:10}]);
  const result=await client.execute({command:'search'});
  assert.equal(result.messages.length,1);assert.equal(result.messages[0].text,'Обновлённый текст');
  assert.equal((await client.execute({command:'dialogs'})).dialogs[0].lastMessageTimestamp,10);
  client.close();
});
test('message projection excludes media URL and keys and retains reply/author identity',()=>{
  const raw={key:{remoteJid:chat,id:'M',participant:'999@lid'},message:{imageMessage:{caption:'Фото',url:'https://private.example',mediaKey:Buffer.from('PRIVATE'),fileSha256:Buffer.from('PRIVATE'),contextInfo:{stanzaId:'REPLY'}}}};
  const result=messageView(raw,sdk),json=JSON.stringify(result);
  assert.equal(result.text,'Фото');assert.equal(result.replyTo,'REPLY');assert.equal(result.author,'999@lid');assert.ok(!json.includes('PRIVATE')&&!json.includes('private.example'));
});
test('long history pages preserve complete bodies and a usable cursor within control byte budget',async()=>{
  const {client}=fixture();
  client.ingest(Array.from({length:100},(_,i)=>({key:{remoteJid:chat,id:`M${i}`,fromMe:false},
    message:{conversation:'я'.repeat(20000)},messageTimestamp:i+1})));
  const first=await client.execute({command:'read',chat,limit:100});
  assert.ok(Buffer.byteLength(JSON.stringify(first))<1024*1024);
  assert.equal(first.coverage.hasMore,true);assert.equal(first.messages.at(-1).id,'M99');
  assert.ok(first.messages.every(m=>m.text.length===20000));
  const second=await client.execute({command:'read',chat,limit:100,before:first.coverage.nextBeforeId});
  assert.ok(!second.messages.some(m=>first.messages.some(previous=>previous.id===m.id)));
  const recent=await client.execute({command:'search',limit:100});
  assert.ok(Buffer.byteLength(JSON.stringify(recent))<1024*1024);assert.equal(recent.coverage.hasMore,true);
  assert.equal(recent.messages[0].id,'M99');assert.ok(recent.messages.every(m=>m.text.length===20000));
  const older=await client.execute({command:'search',limit:100,cursor:recent.coverage.nextCursor});
  assert.ok(!older.messages.some(m=>recent.messages.some(previous=>previous.id===m.id)));
  client.data.chats['999@g.us']={id:'999@g.us'};
  const unread=await client.execute({command:'unread'});
  assert.equal(unread.coverage.unknownUnreadChats,1);
  assert.equal(client.data.chats[chat].unreadCount,3);
});
test('nested disappearing view-once media cannot be downloaded or forwarded',async()=>{
  const {client,calls}=fixture();
  client.ingest([{key:{remoteJid:chat,id:'ONCE',fromMe:false},message:{ephemeralMessage:{message:{
    viewOnceMessageV2:{message:{imageMessage:{fileLength:10,mimetype:'image/jpeg'}}}}}},messageTimestamp:1}]);
  await assert.rejects(client.execute({command:'download',chat,messageId:'ONCE',output:'/unused'}),/view_once_not_exportable/);
  await assert.rejects(client.execute({command:'forward',chat,target:chat,messageId:'ONCE',requestId:crypto.randomUUID(),dryRun:true}),/view_once_not_exportable/);
  assert.equal(calls.length,0);
});
test('partial local control responses reject promptly without retrying the operation',async()=>{
  let calls=0;
  const server=http.createServer((req,res)=>{calls++;res.writeHead(200,{'Content-Type':'application/json'});
    res.write('{"incomplete":');setImmediate(()=>res.destroy());});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    await assert.rejects(requestControl({port:server.address().port,token:'a'.repeat(64)},{command:'status'}),/control_result_incomplete|session_unreachable/);
    assert.equal(calls,1);
  } finally {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
test('send requires exact preview; changed text rejected; successful submission is not claimed delivered',async()=>{
  const {client,calls}=fixture(),packet=request();
  await assert.rejects(client.execute(packet),/exact_approval_required/);
  const preview=await client.execute({...packet,dryRun:true});assert.equal(calls.length,0);
  await assert.rejects(client.execute({...packet,text:'Changed',confirm:true,approvalHash:preview.approvalHash}),/exact_approval_required/);
  const result=await client.execute({...packet,confirm:true,approvalHash:preview.approvalHash});
  assert.equal(calls.length,1);assert.equal(result.state,'submitted');assert.equal(result.verified,false);
  assert.equal(client.data.chats[chat].unreadCount,3);
});
test('timeout never repeats an outgoing request, including after a new process restores the vault',async()=>{
  const {client}=fixture();let calls=0;
  client.socket.sendMessage=async()=>{calls++;throw Error('SIMULATED_NETWORK_TIMEOUT');};
  const packet=request();await assert.rejects(authorized(client,packet),/mutation_result_ambiguous/);
  const restored=new WhatsAppClient({sdk,pino,saved:client.serialize(),permit:async()=>{},persist:async()=>{},onFatal:()=>{}});
  restored.connected=true;restored.socket=client.socket;
  await assert.rejects(authorized(restored,packet),/request_already_attempted/);assert.equal(calls,1);
});
test('ambiguous submission retains the durable provider ID and can correlate a later exact acknowledgement',async()=>{
  const {client,saved}=fixture();const packet=request();let providerId;
  client.socket.sendMessage=async(id,_content,options)=>{
    providerId=options.messageId;
    const claim=JSON.parse(saved.at(-1),sdk.BufferJSON.reviver).attempts[packet.requestId];
    assert.equal(claim.chatId,id);assert.equal(claim.messageId,providerId);assert.equal(claim.state,'attempted');
    throw Error('SYNTHETIC_LOST_RESPONSE');
  };
  await assert.rejects(authorized(client,packet),/mutation_result_ambiguous/);
  const restored=new WhatsAppClient({sdk,pino,saved:client.serialize(),permit:async()=>{},persist:async()=>{}});
  const before=await restored.execute({command:'result',requestId:packet.requestId});
  assert.equal(before.chatId,chat);assert.equal(before.messageId,providerId);assert.equal(before.state,'ambiguous');
  assert.equal(before.serverAcknowledged,false);
  restored.ingest([{key:{remoteJid:chat,id:providerId,fromMe:false},message:{conversation:'synthetic'},status:3}]);
  assert.equal((await restored.execute({command:'result',requestId:packet.requestId})).serverAcknowledged,false);
  restored.ingest([{key:{remoteJid:chat,id:providerId,fromMe:true},message:{conversation:'synthetic'},status:sdk.proto.WebMessageInfo.Status.SERVER_ACK}]);
  assert.equal((await restored.execute({command:'result',requestId:packet.requestId})).serverAcknowledged,true);
  const legacy=crypto.randomUUID();restored.data.attempts[legacy]={state:'attempted'};
  assert.equal((await restored.execute({command:'result',requestId:legacy})).messageId,null);
});

test('SDK diagnostics cannot leak synthetic state or corrupt the guardian pipe',async()=>{
  const stdioUrl=new URL('../scripts/worker-stdio.mjs',import.meta.url).href;
  const signalUrl=new URL('../node_modules/libsignal/src/session_record.js',import.meta.url).href;
  const script=`
    const {guardianRequest}=await import(${JSON.stringify(stdioUrl)});
    const {default:Record}=await import(${JSON.stringify(signalUrl)});
    const record=new Record();
    record.closeSession({indexInfo:{closed:-1},synthetic:'SYNTHETIC_PRIVATE_STATE'});
    console.log({[Symbol.for('nodejs.util.inspect.custom')](){process.exit(42)}});
    await new Promise(r=>process.stdout.write('SYNTHETIC_STDOUT',r));
    await new Promise(r=>process.stderr.write('SYNTHETIC_STDERR','utf8',r));
    guardianRequest('permit',1);
    guardianRequest('own',2,123);
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',script],{stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';child.stdout.on('data',c=>stdout+=c);child.stderr.on('data',c=>stderr+=c);
  const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
  assert.equal(code,0);assert.equal(stderr,'');
  assert.deepEqual(stdout.trim().split('\n').map(JSON.parse),[{op:'permit',id:1},{op:'own',id:2,pid:123}]);
});
test('read-only remains enforced and persistent autonomous cannot be enabled',async()=>{
  const {client,calls}=fixture('read-only');
  await assert.rejects(client.execute({...request(),dryRun:true}),/read_only_policy/);
  await assert.rejects(client.execute({command:'policy',mode:'autonomous',confirm:true}),/policy_confirmation_required/);
  assert.equal(calls.length,0);
});

test('legacy autonomous is normalized without losing state and never authorizes a later call',async()=>{
  const {client,saved}=fixture();
  client.data.policy='autonomous';
  client.data.attempts['legacy']={state:'ambiguous',chatId:chat,messageId:'KEPT'};
  const restored=new WhatsAppClient({sdk,pino,saved:client.serialize(),permit:async()=>{},persist:async value=>saved.push(value)});
  restored.connected=true;restored.socket=client.socket;
  assert.deepEqual(await restored.execute({command:'policy'}),{policy:'confirm'});
  assert.equal(restored.data.attempts.legacy.messageId,'KEPT');
  const packet=request();
  await assert.rejects(restored.execute(packet),/exact_approval_required/);
  await authorized(restored,packet);
  // Neither the completed invocation nor its persisted journal is a grant.
  await assert.rejects(restored.execute(request()),/exact_approval_required/);
  assert.equal(JSON.parse(saved.at(-1)).policy,'confirm');
  const next=new WhatsAppClient({sdk,pino,saved:saved.at(-1),permit:async()=>{},persist:async()=>{}});
  next.connected=true;next.socket=client.socket;
  await assert.rejects(next.execute(request()),/exact_approval_required/);
});

function get(url,headers={},method='GET') {
  return new Promise((resolve,reject)=>{const req=http.request(url,{method,headers},res=>{let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve({status:res.statusCode,text}));});req.on('error',reject);req.end();});
}
test('QR refresh replaces only an unpaired socket and ignores retired socket events',async()=>{
  const sockets=[],phases=[],codes=[];
  const fakeSdk={...sdk,default:()=>{const socket={ev:new EventEmitter(),end:()=>{socket.ended=true;}};sockets.push(socket);return socket;}};
  const client=new WhatsAppClient({sdk:fakeSdk,pino,permit:async()=>{},persist:async()=>{},onPhase:p=>phases.push(p),onQr:async q=>codes.push(q),onFatal:()=>assert.fail('unexpected fatal')});
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  await client.connect();sockets[0].ev.emit('connection.update',{qr:'SYNTHETIC_OLD'});await tick();
  const creds=client.data.creds;
  await client.refreshQr();assert.equal(sockets.length,2);assert.equal(sockets[0].ended,true);assert.equal(client.data.creds,creds);
  sockets[0].ev.emit('creds.update',{registered:true});sockets[0].ev.emit('connection.update',{qr:'SYNTHETIC_STALE',connection:'open'});
  sockets[1].ev.emit('connection.update',{qr:'SYNTHETIC_NEW'});await tick();
  assert.deepEqual(codes,['SYNTHETIC_OLD','SYNTHETIC_NEW']);assert.equal(client.connected,false);assert.equal(client.data.creds.registered,false);
  client.data.creds.registered=true;
  await assert.rejects(client.refreshQr(),/qr_refresh_unavailable/);assert.equal(sockets.length,2);
  client.close();await assert.rejects(client.refreshQr(),/qr_refresh_unavailable/);
});
test('QR refresh binds revision and origin, clears the old image, and rejects replay after pairing',async()=>{
  let url,refreshes=0,resolveRefresh;
  const handoff=await createHandoff({open:async u=>{url=u;},qrcode:{toString:async()=>'<svg>SYNTHETIC</svg>'},remainingMs:10000,onCancel:()=>{},
    onRefresh:()=>{refreshes++;return new Promise(resolve=>{resolveRefresh=resolve;});}});
  try {
    await get(url,{'sec-fetch-mode':'navigate','sec-fetch-dest':'document','sec-fetch-site':'none'});
    handoff.update('SYNTHETIC_OLD');
    const headers={'sec-fetch-site':'same-origin',origin:new URL(url).origin};
    assert.equal((await get(url+'/refresh?v=1',{...headers,origin:'https://foreign.example'},'POST')).status,403);
    assert.equal((await get(url+'/refresh?v=1',headers,'POST')).status,202);
    assert.equal((await get(url+'/refresh?v=1',headers,'POST')).status,403);
    assert.equal((await get(url+'/qr?v=1',headers)).status,403);assert.equal(refreshes,1);
    const pending=JSON.parse((await get(url+'/state',headers)).text);assert.equal(pending.phase,'refreshing');assert.equal(pending.hasQr,false);assert.equal(pending.canRefresh,false);
    handoff.update('SYNTHETIC_NEW');resolveRefresh();
    assert.equal((await get(url+'/qr?v=3',headers)).status,200);
    handoff.ready();assert.equal((await get(url+'/refresh?v=4',headers,'POST')).status,403);
  } finally {handoff.close();}
});
test('synthetic browser refresh keeps one page and replaces the QR without a reload',{skip:process.platform!=='darwin'},async()=>{
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage();page.setDefaultTimeout(5000);let handoff,refreshes=0;
  try {
    handoff=await createHandoff({open:u=>page.goto(u),qrcode:{toString:async()=>'<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#e5f2eb"/><text x="80" y="150">TEST QR</text></svg>'},remainingMs:10000,onCancel:()=>{},
      onRefresh:async()=>{refreshes++;setTimeout(()=>handoff.update('SYNTHETIC_NEW'),100);}});
    handoff.update('SYNTHETIC_OLD');
    await page.waitForFunction(()=>!document.getElementById('refresh').disabled && document.querySelector('#qr').getAttribute('src')?.endsWith('v=1'));
    const initialUrl=page.url();
    await page.getByRole('button',{name:'Обновить QR-код',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('#qr').getAttribute('src')?.endsWith('v=3'));
    assert.equal(refreshes,1);assert.equal(page.url(),initialUrl);assert.equal(browser.contexts()[0].pages().length,1);
    await page.screenshot({path:path.join(os.tmpdir(),'trelio-whatsapp-qr-refresh-synthetic.png')});
    handoff.ready();await page.waitForFunction(()=>document.querySelector('#refresh').hidden);
  } finally {handoff?.close();await browser.close();}
});
test('QR handoff binds owner page, rejects foreign origins/replay, clears pairing credential on success',async()=>{
  let url,cancelled=false;
  const handoff=await createHandoff({open:async value=>{url=value;},qrcode:{toString:async()=>'<svg>SYNTHETIC_QR</svg>'},remainingMs:10000,onCancel:()=>{cancelled=true;}});
  try {
    assert.equal((await get(url)).status,403);
    const headers={'sec-fetch-mode':'navigate','sec-fetch-dest':'document','sec-fetch-site':'none'};
    assert.equal((await get(url,headers)).status,200);assert.equal((await get(url,headers)).status,403);
    handoff.update('synthetic-pairing-secret');
    assert.equal((await get(url+'/state',{'sec-fetch-site':'cross-site'})).status,403);
    const state=await get(url+'/state',{'sec-fetch-site':'same-origin'});assert.equal(state.status,200);assert.ok(!state.text.includes('synthetic-pairing-secret'));
    assert.equal((await get(url+'/qr?v=1',{'sec-fetch-site':'same-origin'})).status,200);
    assert.equal((await get(url+'/cancel',{'sec-fetch-site':'same-origin',origin:'https://foreign.example'},'POST')).status,403);assert.equal(cancelled,false);
    handoff.ready();assert.equal((await get(url+'/qr?v=2',{'sec-fetch-site':'same-origin'})).status,403);
  } finally { handoff.close(); }
});
test('real native supervisor kills a stalled worker at its absolute synthetic deadline',{skip:!['darwin','win32'].includes(process.platform)},async()=>{
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'whatsapp-native-'));
  try {
    const helper=await nativeHelper(root),worker=path.join(root,'fixture.mjs');
    await fs.writeFile(worker,"process.stdin.once('data',()=>{while(true){}});",{mode:0o600});
    const started=Date.now();const child=spawn(helper,['guard',process.execPath,worker,'700'],{detached:true,stdio:['pipe','ignore','ignore']});
    child.stdin.end('{}\n');
    await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{child.kill();reject(Error('native deadline failed'));},5000);child.on('exit',()=>{clearTimeout(timer);resolve();});});
    assert.ok(Date.now()-started<4000);
  } finally { await fs.rm(root,{recursive:true,force:true}); }
});

test('native guardian accepts permits after real libsignal diagnostics',{skip:process.platform!=='darwin'},async()=>{
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'whatsapp-stdio-native-'));
  let child;
  try {
    const helper=await nativeHelper(root),worker=path.join(root,'fixture.mjs'),proof=path.join(root,'ack');
    const stdioUrl=new URL('../scripts/worker-stdio.mjs',import.meta.url).href;
    const signalUrl=new URL('../node_modules/libsignal/src/session_record.js',import.meta.url).href;
    await fs.writeFile(worker,`
      import {guardianRequest} from ${JSON.stringify(stdioUrl)};
      import Record from ${JSON.stringify(signalUrl)};
      import fs from 'node:fs';
      let configured=false;
      process.stdin.on('data',chunk=>{
        if(!configured){configured=true;new Record().closeSession({indexInfo:{closed:-1},synthetic:'TEST_ONLY'});guardianRequest('permit',1);}
        else if(JSON.parse(chunk.toString()).ok===true)fs.writeFileSync(${JSON.stringify(proof)},'ack',{mode:0o600});
      });
    `,{mode:0o600});
    child=spawn(helper,['guard',process.execPath,worker,'1500'],{detached:true,stdio:['pipe','ignore','ignore']});
    child.stdin.end('{}\n');
    await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('guardian did not stop')),5000);
      child.on('error',reject);child.on('exit',()=>{clearTimeout(timer);resolve();});});
    assert.equal(await fs.readFile(proof,'utf8'),'ack');
  } finally {if(child?.exitCode===null && child?.signalCode===null)try{process.kill(-child.pid,'SIGKILL');}catch{}
    await fs.rm(root,{recursive:true,force:true});}
});

test('simultaneous macOS bootstraps keep the first installed Keychain caller', {
  skip: process.platform !== 'darwin',
}, async t => {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'whatsapp-key-bootstrap-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  // Capture the installed inode as each bootstrap completes. Comparing only
  // paths would miss a second rename over the binary already trusted by macOS.
  // Hold no credentials and exercise the real compiler and probe on a cold cache.
  const open = async () => {
    const helper = await nativeHelper(root);
    return { helper, inode: (await fs.stat(helper)).ino };
  };
  const results = await Promise.allSettled([open(), open()]);
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  const installed = await open();
  for (const result of results) assert.deepEqual(result.value, installed);
  assert.deepEqual(await fs.readdir(path.dirname(installed.helper)), ['Fippo']);
});

test('non-financial native key store reuses a synthetic key with encryption and exact identity',{skip:!['darwin','win32'].includes(process.platform)},async()=>{
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'whatsapp-key-store-'));
  const account=crypto.randomBytes(32).toString('hex');let helper,directory,created=false,key,restored;
  try {
    helper=await nativeHelper(root);
    if (process.platform === 'darwin') assert.equal(path.basename(helper), 'Fippo');
    directory=path.join(root,'store'); await ensurePrivateDirectory(directory,helper);
    key=await vaultKey(helper,directory,account,true);created=true;
    restored=await vaultKey(helper,directory,account,false);assert.deepEqual(restored,key);
    const identity={skill:'whatsapp-web',company:'synthetic',member:'synthetic',connection:account};
    const ciphertext=encryptRecord(key,identity,{test:'synthetic native roundtrip'});
    assert.equal(decryptRecord(restored,identity,ciphertext).test,'synthetic native roundtrip');
    assert.throws(()=>decryptRecord(restored,{...identity,member:'other'},ciphertext));
  } finally {
    key?.fill(0);restored?.fill(0);
    if(created)await deleteVaultKey(helper,directory,account);
    await fs.rm(root,{recursive:true,force:true});
  }
});

test('two real WhatsApp chat CLIs share a queued service but cannot stop each other', {
  skip: !['darwin', 'win32'].includes(process.platform), timeout: 60000,
}, async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { fileURLToPath } = await import('node:url');
  const { storageDirectory } = await import('../scripts/core.mjs');
  const { atomicWrite } = await import('../scripts/native.mjs');
  const execute = promisify(execFile);
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'whatsapp-parallel-cli-')));
  const moduleUrl = new URL('../../../_contracts/agent-workspaces-runtime/host-runtime/scripts/trelio-browser-session.mjs', import.meta.url).href;
  const company = crypto.randomUUID(), member = crypto.randomUUID(), connection = crypto.randomUUID();
  const identity = identityFromEnv({ TRELIO_SKILL_ID: 'whatsapp-web', TRELIO_SKILL_COMPANY_ID: company,
    TRELIO_SKILL_MEMBER_ID: member, TRELIO_SKILL_CONNECTION_ID: connection });
  const physical = crypto.randomUUID(), owners = [crypto.randomUUID(), crypto.randomUUID()];
  let guardian, guardianClosed, server, stops = 0, activeRequests = 0, requests = 0;
  try {
    const helper = await nativeHelper(root), directory = storageDirectory(root, identity);
    await ensurePrivateDirectory(directory, helper);
    guardian = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { windowsHide: true, stdio: 'ignore', shell: false });
    guardianClosed = new Promise(resolve => guardian.once('close', resolve));
    await new Promise((resolve, reject) => { guardian.once('spawn', resolve); guardian.once('error', reject); });
    const expiresAt = Date.now() + 60000;
    server = http.createServer(async (request, response) => {
      let body = ''; for await (const chunk of request) body += chunk;
      const packet = JSON.parse(body); assert.equal(packet.sessionId, physical);
      if (packet.command === 'stop') { stops++; guardian.kill(); }
      if (packet.command === 'dialogs') {
        activeRequests++; assert.equal(activeRequests, 1, 'the common host queue spans separate provider processes');
        await new Promise(resolve => setTimeout(resolve, 30)); requests++; activeRequests--;
      }
      response.end(JSON.stringify({ phase: packet.command === 'stop' ? 'closed' : 'ready', sessionId: physical, expiresAt }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    await atomicWrite(path.join(directory, 'lease.json'), JSON.stringify({ leaseId: physical, runtimeVersion: RUNTIME_VERSION,
      transport: 'browser', browserStorage: 'local_profile', headless: false, startedAt: Date.now(), expiresAt, guardPid: guardian.pid }), helper);
    await atomicWrite(path.join(directory, 'control.json'), JSON.stringify({ leaseId: physical, port: server.address().port, token: 'a'.repeat(64) }), helper);
    // The native account directory has an explicit user SID/DACL. mkdtemp's
    // elevated Windows owner can be Administrators, so never stage private
    // input directly in that disposable outer root or weaken verification.
    const input = path.join(directory, 'request.json');
    await atomicWrite(input, JSON.stringify({ command: 'dialogs', limit: 1 }), helper);
    const call = async (index, args) => JSON.parse((await execute(process.execPath,
      [fileURLToPath(new URL('../scripts/trelio-whatsapp.mjs', import.meta.url)), ...args], {
        timeout: 30000, windowsHide: true, encoding: 'utf8', env: { ...childEnvironment(), TRELIO_CONFIG_HOME: root,
          TRELIO_SKILL_ID: 'whatsapp-web', TRELIO_SKILL_COMPANY_ID: company, TRELIO_SKILL_MEMBER_ID: member,
          TRELIO_SKILL_CONNECTION_ID: connection, TRELIO_SKILL_CONNECTION_CONFIG_JSON: '{}',
          TRELIO_SKILL_RUNTIME_SESSION_ID: owners[index], TRELIO_BROWSER_SESSION_MODULE_URL: moduleUrl },
      })).stdout);
    // A running native service without the host's ownership record may belong
    // to an older/unbound chat. Never adopt it and later stop that chat's worker.
    await assert.rejects(call(0, ['start', '--mode', 'browser'])); assert.equal(stops, 0);
    // A subscription cannot fall back to opening browser chats, which can
    // send read receipts. The borrowed browser must stay alive and untouched.
    await assert.rejects(call(0, ['monitor', '--chat', chat]), error => error.stderr.includes('stop_other_transport_first'));
    assert.equal(stops, 0);
    // This synthetic native fixture stands in for a freshly created service;
    // normal production start persists this structural registry in the host.
    await atomicWrite(path.join(directory, 'service-sessions.json'), JSON.stringify({
      schemaVersion: 2, serviceId: physical, expiresAt, generation: 0, owners: {},
    }), helper);
    const a = await call(0, ['start', '--mode', 'browser']), b = await call(1, ['start', '--mode', 'browser']);
    assert.notEqual(a.sessionId, b.sessionId); assert.notEqual(a.sessionId, physical);
    await Promise.all([call(0, ['request', '--session', a.sessionId, '--input', input]), call(1, ['request', '--session', b.sessionId, '--input', input])]);
    assert.equal(requests, 2);
    await assert.rejects(call(0, ['stop', '--session', b.sessionId])); assert.equal(stops, 0);
    assert.equal((await call(0, ['stop', '--session', a.sessionId])).phase, 'closed'); assert.equal(stops, 0);
    assert.equal((await call(1, ['status', '--session', b.sessionId])).phase, 'ready');
    assert.equal((await call(1, ['stop', '--session', b.sessionId])).phase, 'closed'); assert.equal(stops, 1);
  } finally {
    if (guardian?.exitCode === null && guardian?.signalCode === null) guardian.kill();
    await guardianClosed;
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
