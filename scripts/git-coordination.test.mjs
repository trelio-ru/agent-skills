import { verifySourceGate } from './verify-tagged-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {policy, read} from '@trelio/git-coordinator/coordinator';
test('current repository uses the pinned common coordinator and refuses forged main admission', () => {
  const config = policy(process.cwd());
  assert.equal(config.schemaVersion, 1);
  assert.deepEqual(config.verify, ['node', 'scripts/verify-integration-ci.mjs']);
  const sha = read('git', ['rev-parse', 'HEAD'], process.cwd());
  const result = spawnSync('node', ['scripts/assert-coordination.mjs'], {encoding: 'utf8',
    input: `refs/heads/main ${sha} refs/heads/main ${sha}\n`,
    env: {...process.env, TRELIO_AGENT_WORKSPACES_GUARDED_MAIN_PUSH: '1'}});
  assert.equal(result.status, 1);
  assert.match(result.stderr, /FIFO owner/);
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
test('canonical divergence is rejected before remote main mutation through the real FIFO', {skip: process.platform === 'win32', timeout: 30000}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-canonical-'));
  const main = path.join(directory, 'main'), task = path.join(directory, 'task'), remote = path.join(directory, 'remote.git');
  fs.mkdirSync(main);
  const git = (cwd, ...args) => {
    const result = spawnSync('git', args, {cwd, encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.replace(/\n$/u, '');
  };
  const config = policy(process.cwd());
  fs.writeFileSync(path.join(main, 'git-coordination.json'), JSON.stringify({...config, repository: 'fixture/skills',
    verify: ['node', 'ci.mjs'], transport: ['node', path.resolve('scripts/push-main.mjs')]}));
  // Only hosted evidence is synthetic. Git, owner ancestry, FIFO and the
  // repository's actual protected transport run unchanged in this fixture.
  fs.writeFileSync(path.join(main, 'ci.mjs'), 'process.exit(0);\n');
  git(main, 'init', '--initial-branch=main');
  git(main, 'config', 'user.name', 'Canonical fixture'); git(main, 'config', 'user.email', 'fixture@example.invalid');
  git(main, 'add', '.'); git(main, 'commit', '-m', 'Основа');
  git(directory, 'init', '--bare', '--initial-branch=main', remote);
  git(main, 'remote', 'add', 'origin', remote); git(main, 'push', '-u', 'origin', 'main');
  const before = git(main, 'rev-parse', 'HEAD');
  git(main, 'worktree', 'add', '-b', 'codex/fixture', task, 'origin/main');
  fs.writeFileSync(path.join(task, 'task.txt'), 'candidate'); git(task, 'add', '.'); git(task, 'commit', '-m', 'Кандидат');
  // Simulate an accidental clean, but unpublished/divergent canonical commit.
  // A later failed local fast-forward must not leave remote main already changed.
  fs.writeFileSync(path.join(main, 'stray.txt'), 'unpublished'); git(main, 'add', '.'); git(main, 'commit', '-m', 'Невлитый main');
  git(main, 'config', config.canonicalKey, main);
  const child = spawn(process.execPath, [fileURLToPath(import.meta.resolve('@trelio/git-coordinator/coordinator')), '--worker'],
    {cwd: task, detached: true, stdio: ['ignore', 'ignore', 'pipe']});
  let stderr = ''; child.stderr.on('data', bytes => { stderr += bytes; });
  const closed = new Promise(resolve => child.once('close', resolve));
  t.after(async () => {
    if (child.exitCode === null) { try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; } await closed; }
    fs.rmSync(directory, {recursive: true, force: true});
  });
  const code = await closed;
  assert.equal(git(main, '--git-dir=' + remote, 'rev-parse', 'refs/heads/main'), before, 'Reject before remote mutation');
  assert.notEqual(code, 0); assert.match(stderr, /Canonical main is outside the verified source path/);
});

// Exercise the installed dependency through this owner's real CLI wrapper. A
// package pin missing its background module/exports must fail before enqueue.
test('pinned consumer CLI reads an unknown ticket without claiming integration success', () => {
  const observed = spawnSync(process.execPath, ['scripts/git-integrate.mjs', '--status', '999999999999'],
    {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});
  assert.equal(observed.status, 0, observed.stderr);
  assert.deepEqual(JSON.parse(observed.stdout), {id: '999999999999', state: 'unknown'});
});

test('tag source reuses the other OS job from the same exact PR run', async () => {
  const sha = 'a'.repeat(40);
  const run = { id: 20, run_attempt: 2, head_sha: sha, status: 'completed', conclusion: 'success',
    event: 'pull_request', path: '.github/workflows/tbank-security.yml' };
  const name = os => `Native vault and bank authentication (${os})`;
  const job = (id, os, attempt, conclusion) => ({ id, name: name(os), run_attempt: attempt,
    run_id: run.id, head_sha: sha, status: 'completed', conclusion });
  const retained = [job(1, 'macos-latest', 1, 'success'), job(2, 'windows-latest', 1, 'failure')];
  let retry = job(3, 'windows-latest', 2, 'success');
  let latestRun = run;
  const github = { rest: { repos: { compareCommitsWithBasehead: () => ({ data: { status: 'ahead' } }) },
    actions: {
      listWorkflowRuns: input => {
        assert.equal(input.head_sha, sha);
        assert.equal(input.status, undefined);
        return { data: { workflow_runs: [latestRun] } };
      },
      listJobsForWorkflowRun: input => {
        assert.equal(input.filter, 'all');
        return { data: { total_count: 3, jobs: [...retained, retry] } };
      },
      getWorkflowRun: () => ({ data: latestRun }),
    },
  } };
  const context = { repo: { owner: 'trelio-ru', repo: 'agent-skills' }, sha,
    payload: { repository: { default_branch: 'main' } } };
  const verify = () => verifySourceGate(github, context, 't-bank');
  await verify();
  retry = { ...retry, conclusion: 'failure' };
  await assert.rejects(verify(), /tagged_source_missing_required_job/u);
  latestRun = { ...run, id: run.id + 1, conclusion: 'failure' };
  await assert.rejects(verify(), /tagged_source_missing_green_pr_gate/u);
});

test('capacity adapter retains the Python matrix, package check and exact OS', async t => {
  const {localProviderTests} = await import('./local-provider-tests.mjs');
  const policy = localProviderTests([{skill: 'telegram-mtproto', language: 'python', os: 'macos-latest'}]);
  const job = {name: 'telegram-mtproto (macos-latest)', labels: ['macos-latest']};
  assert.ok(policy.supports(job));
  assert.ok(!policy.supports({...job, labels: ['windows-latest']}));
  assert.ok(!policy.supports({...job, name: 'Package builder regressions'}));
  // Record the command plan only. No network or live account is needed.
  const calls = [];
  policy.run({job, source: process.cwd(), root: tempRoot(t),
    command: (file, args) => calls.push([file, ...args])});
  assert.ok(calls.some(row => row.includes('--check') && row.includes('platform-skills/telegram-mtproto')));
  assert.deepEqual(calls.find(row => row.includes('platform-skills/tools/verify-skill-diagnostics.mjs')),
    ['node', 'platform-skills/tools/verify-skill-diagnostics.mjs', 'telegram-mtproto']);
  assert.ok(calls.some(row => row[0].endsWith('python3.11') && row.includes('venv')));
  assert.ok(calls.some(row => row.includes('platform-skills/telegram-mtproto/tests/requirements.txt')));
  assert.deepEqual(calls.at(-1).slice(1), ['-m', 'unittest', 'discover', '-s', 'platform-skills/telegram-mtproto/tests', '-p', 'test_*.py']);
});

import {nativeGates, nativeRequirement} from './local-native-tests.mjs';

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fippo-provider-plan-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  return root;
}

test('every dedicated Mac plan keeps the matching platform, host pin and every native suite in Actions', t => {
  for (const [skill, [file, prefix, platform]] of Object.entries(nativeGates)) {
    const workflow = fs.readFileSync('.github/workflows/' + file, 'utf8');
    const {local, jobs} = nativeRequirement(skill);
    const job = {name: jobs[0], labels: [platform]};
    assert.ok(workflow.includes('name: ' + prefix + ' (${{ matrix.os }})'));
    assert.ok(workflow.includes('- os: ' + platform));
    assert.ok(local.supports(job));
    assert.ok(!local.supports({...job, name: jobs[1], labels: ['windows-latest']}));
    assert.ok(!local.supports({...job, name: jobs[1]}));
    assert.ok(!local.supports({...job, labels: ['self-hosted', platform]}));
    assert.ok(!local.supports({...job, labels: [platform === 'macos-latest' ? 'macos-15-intel' : 'macos-latest']}));
    const calls = [];
    local.run({job, root: tempRoot(t), source: process.cwd(), command: (program, args) => calls.push([program, ...args])});
    const pin = /repository: trelio-ru\/agent-workspaces-runtime\s+ref: ([a-f0-9]{40})/u.exec(workflow)?.[1];
    if (pin) assert.ok(calls.some(row => row.includes('checkout') && row.at(-1) === pin));
    assert.ok(calls.some(row => row[0] === 'node' && row[1] === '-e'
      && row[2].includes(platform === 'macos-15-intel' ? "'x64'" : "'arm64'")));
    // Compare *commands*, not just test counts. Only the hosted OS probes
    // and the Windows-only build use different executables. Fold the
    // continued npm command and expand the same glob as the macOS shell.
    const lines = workflow.replace(/run: >-\n((?:          [^\n]+\n)+)/gu,
      (_, body) => 'run: ' + body.trim().replace(/\n +/gu, ' ') + '\n');
    const expected = [...lines.matchAll(/^ +run: (.+)$/gmu)].map(m => m[1])
      .filter(line => !/^(?:node -e |python3? -c |python3 -m |\.\/.*\.ps1$)/u.test(line))
      .map(line => line.replace(/^python -m/u, 'python3.11 -m').replaceAll('"', ''));
    const actual = calls.filter(row => ['node', 'npm', 'python3.11'].includes(row[0]) && !['-e','-c','-I'].includes(row[1]))
      .map(row => row.join(' '));
    if (skill === 'whatsapp-web') {
      const tests = 'platform-skills/whatsapp-web/tests/';
      const files = fs.readdirSync(tests).filter(f => f.endsWith('.test.mjs')).sort().map(f => tests + f);
      assert.ok(files.some(f => f.endsWith('/passive-messages.test.mjs')));
      expected[expected.length - 1] = expected.at(-1).replace(tests + '*.test.mjs', files.join(' '));
    }
    assert.deepEqual(actual, expected, skill);
  }
});

test('a tag accepts only an independently confirmed local Mac result from the latest PR attempt', async t => {
  const repo = 'trelio-ru/agent-skills', sha = 'a'.repeat(40);
  const run = {id: 40, run_attempt: 2, head_sha: sha, status: 'completed', conclusion: 'failure',
    actor: {type: 'User', id: 7}, repository: {full_name: repo}, head_repository: {full_name: repo},
    event: 'pull_request', path: '.github/workflows/whatsapp-browser.yml'};
  const {jobs: names} = nativeRequirement('whatsapp-web');
  const check = 'https://api.github.com/repos/' + repo + '/check-runs/41';
  const mac = {id: 41, name: names[0], labels: ['macos-latest'], run_id: run.id, run_attempt: 2, head_sha: sha,
    check_run_url: check, status: 'completed', conclusion: 'cancelled', runner_id: 0, runner_group_id: 0,
    steps: [], completed_at: '2026-01-01T00:00:00Z'};
  const windows = {...mac, id: 42, name: names[1], labels: ['windows-latest'], conclusion: 'success',
    runner_group_name: 'GitHub Actions', runner_id: 91, run_attempt: 1};
  const receipt = {context: 'fippo/local-v1/40/2/41', state: 'success', creator: {id: 7},
    target_url: 'https://github.com/' + repo + '/actions/runs/40/job/41',
    description: 'Local tests passed (macos-latest) after GitHub runner shortage',
    created_at: '2026-01-01T00:01:00Z'};
  let shortage = true, newer = false, calls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    const annotation = url === check + '/annotations?per_page=100';
    if (!annotation) assert.equal(url, 'https://api.github.com/repos/' + repo + '/commits/' + sha + '/statuses?per_page=100&page=1');
    return {ok: true, json: () => annotation ? (shortage ? [{path: '.github', annotation_level: 'failure',
      message: 'The job was not acquired by Runner of type hosted even after multiple attempts'}] : []) : [receipt]};
  });
  const github = {rest:{repos:{compareCommitsWithBasehead: () => ({data:{status:'identical'}})},actions:{
    listWorkflowRuns: () => ({data:{workflow_runs:[newer && ++calls > 1 ? {...run, id: 43} : run]}}),
    listJobsForWorkflowRun: () => ({data:{jobs:[mac, windows], total_count:2}}),
    getWorkflowRun: () => ({data:run}),
  }}};
  const verify = () => verifySourceGate(github, {repo:{owner:'trelio-ru', repo:'agent-skills'}, sha,
    payload:{repository:{default_branch:'main'}}}, 'whatsapp-web');
  await verify();
  shortage = false;
  await assert.rejects(verify(), /did not confirm/);
  shortage = true;
  mac.steps.push({name:'real failure'});
  await assert.rejects(verify(), /unassigned/);
  mac.steps.length = 0;
  windows.conclusion = 'failure';
  await assert.rejects(verify(), /No local equivalent/);
  windows.conclusion = 'success';
  receipt.creator.id = 8;
  await assert.rejects(verify(), /Invalid local CI receipt/);
  receipt.creator.id = 7;
  receipt.context = 'fippo/local-v1/40/1/41';
  await assert.rejects(verify(), /Missing local CI receipt/);
  receipt.context = 'fippo/local-v1/40/2/41';
  newer = true;
  await assert.rejects(verify(), /superseded_run/);
});

test('isolated job resolves its actual Node and places the disposable Python ahead of system tools', t => {
  const root = tempRoot(t);
  const calls = [];
  const {local, jobs} = nativeRequirement('email-imap-smtp');
  local.run({root, source: process.cwd(), job:{name: jobs[0], labels:['macos-15-intel']},
    command(file, args, env) { calls.push({file, args, env}); }});
  const [probe] = calls;
  assert.deepEqual(Object.keys(probe.env), ['PATH']);
  const verify = args => spawnSync(probe.file, args, {cwd: root, env: probe.env});
  assert.equal(verify(probe.args).status, 0);
  assert.equal(verify([...probe.args.slice(0, -1), 'wrong-cpu']).status, 1);
  const prepare = calls.findIndex(c => c.args.includes('venv'));
  const diagnostics = calls.findIndex(c => c.args.includes('platform-skills/tools/verify-skill-diagnostics.mjs'));
  assert.ok(prepare > 0 && diagnostics > prepare);
  assert.ok(calls.slice(diagnostics).every(c => c.env.PATH.startsWith(path.join(root, 'venv', 'bin') + path.delimiter)));
});

import {runWhatsAppTests} from './local-vault-tests.mjs';

import {localCiNode} from './local-ci-node.mjs';

test('Apple Calendar can invoke the same npm through the physical Node prefix and PATH', {skip: process.platform === 'win32'}, async t => {
  const {localProviderTests} = await import('./local-provider-tests.mjs');
  const root = fs.realpathSync(tempRoot(t));
  const home = path.join(root, 'npm-home');
  fs.mkdirSync(home);
  // Observe the real provider plan. Run just the interpreter probe and two
  // offline version reads, without installing anything or opening Keychain.
  const policy = localProviderTests([{skill: 'apple-calendar', language: 'node', os: 'macos-latest'}]);
  const job = {name: 'apple-calendar (macos-latest)', labels: ['macos-latest']};
  const calls = [];
  policy.run({job, root, source: process.cwd(), command(file, args, env) { calls.push({file, args, env}); }});
  const [probe] = calls;
  const bin = path.join(root, 'ci-node/bin');
  assert.deepEqual(probe.env, {PATH: bin + path.delimiter + process.env.PATH});
  const run = (file, args) => {
    const result = spawnSync(file, args, {cwd: root, encoding: 'utf8', env: {...probe.env, HOME: home, CI: 'true'}});
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  run(probe.file, probe.args);
  const node = run('node', ['-p', 'require("node:fs").realpathSync(process.execPath)']);
  assert.equal(node, path.join(bin, 'node'));
  const cli = path.resolve(path.dirname(node), '../lib/node_modules/npm/bin/npm-cli.js');
  assert.equal(fs.realpathSync(cli), fs.realpathSync(path.join(bin, 'npm')));
  if (process.env.npm_execpath) assert.equal(fs.realpathSync(cli), fs.realpathSync(process.env.npm_execpath));
  const version = run(node, [cli, '--version']);
  assert.match(version, /^\d+\.\d+\.\d+$/u);
  assert.equal(run('npm', ['--version']), version);
});

test('an unrelated npm script cannot supply the Calendar prefix or block other providers', t => {
  const original = process.env.npm_execpath;
  const root = tempRoot(t);
  const fake = path.join(root, 'npm-cli.js');
  fs.writeFileSync(fake, 'throw Error("must not execute")');
  try {
    process.env.npm_execpath = fake;
    assert.throws(() => localCiNode({root, command: assert.fail, npmPrefix: true}, process.versions.node),
      /installed npm CLI/u);
    const env = localCiNode({root, command() {}}, process.versions.node);
    assert.deepEqual(env, {PATH: path.join(root, 'ci-node') + path.delimiter + process.env.PATH});
  } finally {
    if (original === undefined) delete process.env.npm_execpath;
    else process.env.npm_execpath = original;
  }
});

test('Calendar runs the exact matrix suite between creation and cleanup of its disposable Keychain', async t => {
  const {localProviderTests} = await import('./local-provider-tests.mjs');
  const root = fs.realpathSync(tempRoot(t));
  const home = path.join(root, 'home');
  const key = path.join(home, 'Library/Keychains/login.keychain-db');
  const file = 'platform-skills/apple-calendar/tests/calendar.test.mjs';
  const job = {name: 'apple-calendar (macos-latest)', labels: ['macos-latest']};
  const local = localProviderTests([{skill: 'apple-calendar', language: 'node', os: 'macos-latest', test_file: file}]);
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', {value: 'darwin'});
  t.after(() => Object.defineProperty(process, 'platform', platform));
  // Record the plan. No command in this fixture may create a real account,
  // compile the provider or access the test runner's system storage.
  const calls = [];
  local.run({root, source: process.cwd(), job, command(program, args, env) {
    calls.push({program, args, home: env.HOME});
  }});
  const [create, test, cleanup] = calls.slice(-3);
  assert.deepEqual([create.program, create.args.at(-1), create.home], ['/usr/bin/python3', key, home]);
  assert.deepEqual(test, {program: 'node', args: ['--test', '--test-concurrency=1', file], home});
  assert.deepEqual(cleanup, {program: '/usr/bin/security', args: ['delete-keychain', key], home});
});

test('a failed native suite deletes only its own temporary Keychain and preserves the failure', t => {
  const root = fs.realpathSync(tempRoot(t));
  const calls = [];
  // Exercise the Mac plan even on the Linux coordination runner. No command
  // crosses this seam, so this assertion never touches a real Keychain.
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', {value: 'darwin'});
  t.after(() => Object.defineProperty(process, 'platform', platform));
  const home = path.join(root, 'home');
  const key = path.join(home, 'Library/Keychains/login.keychain-db');
  assert.throws(() => runWhatsAppTests({root, source: process.cwd(), command(file, args, env) {
    calls.push([file, args]);
    assert.deepEqual(env, {HOME: home});
    if (file === 'node') throw Error('test failed');
  }}), /test failed/);
  assert.equal(calls[0][0], '/usr/bin/python3');
  assert.equal(calls[0][1].at(-1), key);
  assert.deepEqual(calls[2], ['/usr/bin/security', ['delete-keychain', key]]);
  const attempted = [];
  assert.throws(() => runWhatsAppTests({root, source: process.cwd(), command(file) {
    attempted.push(file);
    throw Error('keychain already present');
  }}), /already present/);
  assert.deepEqual(attempted, ['/usr/bin/python3']);
});
