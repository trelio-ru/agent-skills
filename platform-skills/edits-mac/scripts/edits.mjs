#!/usr/bin/env node
import { prepareDiagnostics } from '../../tools/skill-diagnostics.mjs';
const skillFailure = prepareDiagnostics(import.meta.url);
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { connect, check, Fault, record } from './mcp.mjs';
import { storage, configure } from './connect.mjs';
import { inspect, plan, projectResult } from './media.mjs';

const commands = {
  doctor:'Read connection status only',
  configure:'Open the secure pairing form in the default browser', disconnect:'Forget the local binding',
  tools:'List current tool names', describe:'{name}', call:'{name, arguments}',
  plan:'{clips:[{source,start,end,speech?:[[start,end]]}],targetSeconds?}',
  probe:'{path}', frames:'{path,times:[seconds]}',
};
const typed = new Set(['describe','call','plan','probe','frames']);

export async function execute(argv, {
  env = process.env, platform = process.platform, stream = process.stdin,
  dial = connect, vault,
} = {}) {
  const [command,...rest] = argv;
  if (command === 'commands' || command === 'help') return {skillId:'edits-mac',runtimeVersion:'1.1.0',commands};
  check(Object.hasOwn(commands,command), 'unknown_command');
  let input;
  if (typed.has(command)) {
    check(rest.length === 1 && rest[0] === '--input-stdin', 'typed_input_required');
    const { readSkillInput } = await import(env.TRELIO_EXECUTION_SESSION_MODULE_URL);
    input = await readSkillInput(stream);
    check(record(input), 'invalid_input');
  } else check(rest.length === 0, 'invalid_arguments');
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
  if (command === 'configure') return configure(host, vault);
  if (command === 'disconnect') {
    await vault.remove();
    return {disconnected:!(await vault.read())};
  }
  // Saved connections are reused verbatim. Only the person using the
  // protected form can supply a new binding. An offline editor is not an
  // invitation to edit its settings or replace a previously working key.
  const value = await vault.read();
  check(value, 'setup_required');
  const client = await dial(value);
  if (command === 'doctor') return {
    ready:true, toolCount:client.tools.size, appState:client.tools.has('appState'),
  };
  if (command === 'tools') return projectResult({tools:[...client.tools.keys()]}, value.token);
  check(client.tools.has(input.name), 'tool_unavailable');
  if (command === 'describe') return projectResult(client.tools.get(input.name), value.token);
  check(Object.keys(input).every(key => key === 'name' || key === 'arguments'), 'invalid_arguments');
  const reply = await client.invoke(input.name, input.arguments);
  return projectResult(reply, value.token);
}

if (process.argv[1] && process.argv[1] !== '-' && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(await execute(process.argv.slice(2))));
  } catch (err) {
    const code = err instanceof Fault ? err.message :
      'local_runtime_failed';
    console.log(JSON.stringify(skillFailure({ok:false, code}, err)));
    process.exitCode = 1;
  }
}
