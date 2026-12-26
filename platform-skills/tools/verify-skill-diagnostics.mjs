import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildRuntimePackage } from './build-runtime-package.mjs';
import { validateDiagnosticTests } from './build-skill-diagnostics.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const contract = 'trelio.skill-diagnostic/v1';
const catalog = JSON.parse(readFileSync(new URL('diagnostic-codes.json', import.meta.url)));
const providers = readdirSync(root).filter(name => existsSync(path.join(root, name, 'SKILL.md')));
const error = label => Error('Skill diagnostic check failed: ' + label);

export function checkInstructions(markdown, remote) {
  // Только настоящий блок инструкции. Текст примера в абзаце, повторный
  // блок или декларация без read-only шагов не подтверждают процедуру.
  const lines = markdown.split(/\r?\n/u);
  const fence = '\x60\x60\x60';
  const start = lines.indexOf(fence + 'trelio-diagnostics');
  const end = lines.indexOf(fence, start + 1);
  if (start < 0 || end < 0 || start !== lines.lastIndexOf(fence + 'trelio-diagnostics')) throw error('instructions');
  let value;
  try { value = JSON.parse(lines.slice(start + 1, end).join('\n')); } catch { throw error('JSON'); }
  const fields = remote ? ['host', 'provider'] : ['checks'];
  if (value?.contract !== contract || value.readOnly !== true || value.mode !== (remote ? 'remote_mcp' : 'markdown')
      || Object.keys(value).length !== 3 + fields.length || !fields.every(field => Array.isArray(value[field])
        && value[field].length && value[field].every(step => typeof step === 'string' && step.trim())))
    throw error('read-only procedure');
}

export function verifyPackage(pkg) {
  const declaration = pkg.files.find(file => file.path === 'trelio-diagnostics.json');
  if (!declaration || declaration.mode !== 420) throw error('trelio-diagnostics.json');
  validateDiagnosticTests(JSON.parse(Buffer.from(declaration.contentBase64, 'base64')), pkg.skill.runtimeVersion);
  // Исполняем только собственный ревьюируемый код в CI репозитория навыков.
  // Ни один путь публикации чужих пакетов на сервере этот код не импортирует.
  const temporary = mkdtempSync(path.join(tmpdir(), 'skill-diagnostics-'));
  try {
    for (const file of pkg.files) {
      const target = path.join(temporary, file.path);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, Buffer.from(file.contentBase64, 'base64'));
    }
    const python = pkg.entrypoint.interpreter === 'python';
    const command = python ? (process.platform === 'win32' ? 'python' : 'python3') : process.execPath;
    // -I исключает site и cwd. В sys.path остаётся только доверенная папка
    // модуля в дополнение к стандартной библиотеке, как для sibling imports.
    const prefix = python ? ['-I', '-B', '-c', 'import sys,runpy,pathlib;sys.argv.pop(0);sys.path.insert(0,str(pathlib.Path(sys.argv[0]).parent));runpy.run_path(sys.argv[0],run_name="__main__")'] : [];
    const canary = 'PRIVATE_DIAGNOSTIC_CANARY';
    function invoke(args, refusal) {
      const { status, stdout, stderr } = spawnSync(command, [...prefix, path.join(temporary, pkg.entrypoint.path), ...args], {
        cwd: temporary, encoding: 'utf8', input: '', timeout: 15000, maxBuffer: 65536,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: temporary, USERPROFILE: temporary,
          TRELIO_SKILL_RUNTIME_SESSION_ID: 'fixture', TRELIO_HOST_RUNTIME_VERSION: canary },
      });
      if (status === null || !stdout && !stderr || stdout && stderr || (stdout || stderr).includes(canary))
        throw error('single complete redacted frame');
      let frame;
      try { frame = JSON.parse(stdout || stderr); } catch { throw error('complete JSON'); }
      if (refusal) {
        if (![1, 2].includes(status) && !(status === 0 && frame.status === 'unavailable')
          || frame.ok !== false || !frame.code || frame.diagnostic?.code !== frame.code.toUpperCase()
          || frame.diagnostic.contract !== contract || frame.diagnostic.versions.skill !== pkg.skill.runtimeVersion)
          throw error('real refusal');
      } else if (status !== 0 || frame.contract !== contract || frame.ok !== true || frame.operation !== 'diagnose'
        || !frame.checks?.some(c => c.check === 'DIAGNOSTIC_SERIALIZER' && c.result === 'passed')
        || !frame.checks.some(c => c.check === 'PROVIDER' && c.result === 'not_checked')) throw error('read-only diagnose');
    }
    invoke(['diagnose'], false);
    // Для iPhone нужен именно отказ host admission перед любым native IO.
    invoke(pkg.skill.id === 'iphone-mirroring' ? ['session', canary] : [canary], true);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

export function verifyProvider(name, run) {
  if (!providers.includes(name)) throw error('source owner');
  const directory = path.join(root, name);
  const release = path.join(directory, 'release.json');
  const local = existsSync(release);
  const remote = existsSync(path.join(directory, 'remote-mcp.json')) || local &&
    JSON.parse(readFileSync(release)).runtime.files.some(member => member.path === 'trelio-remote-mcp.json');
  if (local !== Object.hasOwn(catalog, name)) throw error('missing provider code table or executable');
  if (!local || remote) checkInstructions(readFileSync(path.join(directory, 'SKILL.md'), 'utf8'), remote);
  if (run && local) {
    const built = buildRuntimePackage(directory, { templateReleaseInputs: name === 'telegram-mtproto' });
    verifyPackage(JSON.parse(built.packageBytes));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [scope] = process.argv.slice(2);
  const selected = scope === '--inventory' || scope === '--all' ? providers : [scope];
  for (const name of selected) verifyProvider(name, scope !== '--inventory');
  console.log('Checked skill diagnostics for ' + selected.length + ' sources.');
}
