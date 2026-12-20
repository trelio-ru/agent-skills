#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { connect, check, Fault, record } from './mcp.mjs';
import { storage, configure } from './connect.mjs';
import { enableQuietly, inspect, plan, projectResult } from './media.mjs';

const commands = {
  doctor:'Read connection status only', ensure:'Try enabling the existing Automation Server without focus',
  configure:'--port N (local form, manual navigation)', disconnect:'Forget the local binding',
  tools:'List current tool names', describe:'{name}', call:'{name, arguments}',
  plan:'{clips:[{source,start,end,speech?:[[start,end]]}],targetSeconds?}',
  probe:'{path}', frames:'{path,times:[seconds]}',
};
const typed = new Set(['describe','call','plan','probe','frames']);

// Only a refused connection can trigger an attempt to enable automation.
// A rejected key, protocol error or uncertain edit is never a toggle signal.
// Startup polling is limited to fresh read-only MCP handshakes.
async function session(value, ensure, dial, enable) {
  if (value) {
    try { return { client:await dial(value) }; }
    catch (err) {
      if (!ensure || err.message !== 'server_unavailable') throw err;
    }
  }
  if (!ensure) throw new Fault('setup_required');
  const automation = await enable();
  if (!value) return { automation, code:'setup_required' };
  if (automation === 'enabled' || automation === 'already_enabled') {
    for (const delay of [150, 450, 900]) {
      await sleep(delay);
      try { return { client:await dial(value), automation }; }
      catch (err) { if (err.message !== 'server_unavailable') throw err; }
    }
  }
  return { automation, code:'server_unavailable' };
}

// The editor advertises its own tools. Reject requests to activate windows
// even if a caller skipped the instructions. Other effects still need review
// against the live description before invoking a newly advertised operation.
function checkBackgroundAction(name, args) {
  const normalized = key => key.replace(/[-_.]/g, '').toLowerCase();
  const active = new Set(['activate', 'activateapp', 'activatewindow', 'bringtofront',
    'bringapptofront', 'foreground', 'focus', 'focuswindow', 'focusapp',
    'showwindow', 'openwindow', 'opensettings', 'revealinfinder', 'openinplayer']);
  check(!active.has(normalized(name)), 'focus_forbidden');
  function scan(value) {
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (active.has(normalized(key)) && item) throw new Fault('focus_forbidden');
      scan(item);
    }
  }
  scan(args);
}

export async function execute(argv, {
  env = process.env, platform = process.platform, stream = process.stdin,
  dial = connect, enable = enableQuietly, vault,
} = {}) {
  const [command,...rest] = argv;
  if (command === 'commands' || command === 'help') return {skillId:'edits-mac',runtimeVersion:'1.0.0',commands};
  check(Object.hasOwn(commands,command), 'unknown_command');
  let input;
  if (typed.has(command)) {
    check(rest.length === 1 && rest[0] === '--input-stdin', 'typed_input_required');
    const { readSkillInput } = await import(env.TRELIO_EXECUTION_SESSION_MODULE_URL);
    input = await readSkillInput(stream);
    check(record(input), 'invalid_input');
  } else if (command !== 'configure') check(rest.length === 0, 'invalid_arguments');
  // Planning and reading a local clip need neither a user login nor access
  // to any project. In particular, these never attempt to start Edits.
  if (command === 'plan') return plan(input);
  check(platform === 'darwin', 'mac_required');
  if (command === 'probe' || command === 'frames') return inspect(input, command === 'frames');
  let host;
  if (!vault) {
    host = await import(env.TRELIO_LOCAL_FORM_MODULE_URL);
    vault = storage(host, env);
  }
  if (command === 'configure') {
    check(rest.length === 2 && rest[0] === '--port', 'setup_port_required');
    return configure(host, vault, {port:Number(rest[1])});
  }
  if (command === 'disconnect') {
    await vault.remove();
    return {disconnected:!(await vault.read())};
  }
  const value = await vault.read();
  const {client, automation, code} = await session(value, command === 'ensure', dial, enable);
  if (!client) return {ok:false, code, automation};
  if (command === 'doctor' || command === 'ensure') return {
    ready:true, automation, toolCount:client.tools.size, appState:client.tools.has('appState'),
  };
  if (command === 'tools') return projectResult({tools:[...client.tools.keys()]}, value.token);
  check(client.tools.has(input.name), 'tool_unavailable');
  if (command === 'describe') return projectResult(client.tools.get(input.name), value.token);
  check(Object.keys(input).every(key => key === 'name' || key === 'arguments'), 'invalid_arguments');
  checkBackgroundAction(input.name, input.arguments);
  const reply = await client.invoke(input.name, input.arguments);
  return projectResult(reply, value.token);
}

if (process.argv[1] && process.argv[1] !== '-' && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(await execute(process.argv.slice(2))));
  } catch (err) {
    const code = err instanceof Fault ? err.message :
      err.code === 'EADDRINUSE' ? 'setup_port_in_use' : 'local_runtime_failed';
    console.log(JSON.stringify({ok:false, code}));
  }
}
