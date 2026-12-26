import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRuntimePackage } from '../../platform-skills/tools/build-runtime-package.mjs';

// Прямой вызов parseArguments не проверяет, что наружу вышел ровно один
// читаемый ответ. После сборки сериализатор и словарь вшиты в entrypoint,
// поэтому проверяем именно этот файл в отдельном каталоге без пользовательских
// настроек. Для Telegram достаточно публичного шаблона без application identity.
export function assertPackagedRefusals(t, root, cases, alterProof) {
  const manifest = JSON.parse(readFileSync(new URL('release.json', root)));
  const built = buildRuntimePackage(fileURLToPath(root), {
    templateReleaseInputs: manifest.release.skillId === 'telegram-mtproto',
    environment: {},
  });
  const pkg = JSON.parse(built.packageBytes);
  const directory = mkdtempSync(join(tmpdir(), 'packaged-refusal-'));
  t.after(() => rmSync(directory, { recursive: true }));
  for (const file of pkg.files) {
    const output = join(directory, file.path);
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, Buffer.from(file.contentBase64, 'base64'));
  }
  const python = pkg.entrypoint.interpreter === 'python';
  const command = python ? (process.platform === 'win32' ? 'python' : 'python3') : process.execPath;
  // В изолированном Python разрешаем соседние модули пакета, как при
  // проверке штатного diagnose. Ни загрузки зависимостей, ни живой сессии.
  const prefix = python ? ['-I', '-B', '-c',
    'import sys,runpy,pathlib;sys.argv.pop(0);sys.path.insert(0,str(pathlib.Path(sys.argv[0]).parent));runpy.run_path(sys.argv[0],run_name="__main__")',
  ] : [];
  function invoke(argv) {
    const result = spawnSync(command, [...prefix, join(directory, pkg.entrypoint.path), ...argv], {
      cwd: directory, encoding: 'utf8', input: '', timeout: 15000, maxBuffer: 65536,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: directory,
        USERPROFILE: directory, TRELIO_SKILL_RUNTIME_SESSION_ID: 'fixture' },
    });
    assert.ifError(result.error);
    assert.notEqual(Boolean(result.stdout), Boolean(result.stderr));
    const output = result.stdout || result.stderr;
    assert.doesNotMatch(output, /PRIVATE_CANARY/);
    return { status: result.status, frame: JSON.parse(output) };
  }
  function refuse(argv, code) {
    const { status, frame } = invoke(argv);
    assert.equal(status, python ? 2 : 1);
    assert.equal(frame.ok, false);
    assert.equal(frame.code, code);
    assert.equal(frame.diagnostic.contract, 'trelio.skill-diagnostic/v1');
    assert.equal(frame.diagnostic.code, code);
    assert.equal(frame.diagnostic.versions.skill, manifest.runtime.version);
    assert.equal(frame.diagnostic.recovery.diagnosticComplete, true);
    assert.ok(frame.diagnostic.checks.some(check => check.result === 'failed' && check.code === code));
  }
  for (const [argv, code] of cases) refuse(argv, code);

  // Удаляем данные только в этой распакованной копии. Проверяем отказ самого
  // CLI до запуска провайдера, даже если внешний валидатор уже проверил
  // исходный пакет. Неполный сценарий и исчезнувший файл не означают успех.
  const path = join(directory, 'trelio-diagnostics.json');
  const proof = JSON.parse(readFileSync(path));
  assert.equal(proof.tests.timeout.evidence.timedOut, true);

  // Контрольная проверка на этой же копии отличает подмену доказательств
  // от постоянно неисправного CLI. Сначала подменяем только один факт при
  // сохранённых восьми сценариях, затем проверяем физическую утрату данных.
  const clean = invoke(['diagnose']);
  assert.equal(clean.status, 0);
  assert.equal(clean.frame.ok, true);
  assert.ok(clean.frame.checks.some(check => check.check === 'PROVIDER' && check.result === 'not_checked'));
  const altered = structuredClone(proof);
  alterProof(altered.tests);
  writeFileSync(path, JSON.stringify(altered));
  refuse(['diagnose'], 'SKILL_RESULT_MALFORMED');

  delete proof.tests.timeout;
  writeFileSync(path, JSON.stringify(proof));
  refuse(['diagnose'], 'SKILL_RESULT_MALFORMED');
  unlinkSync(path);
  refuse(['diagnose'], 'SKILL_RESULT_MALFORMED');
}
