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

test('capacity adapter retains the Python matrix, package check and exact OS', async () => {
  const {localProviderTests} = await import('./local-provider-tests.mjs');
  const policy = localProviderTests([{skill: 'telegram-mtproto', language: 'python', os: 'macos-latest'}]);
  const job = {name: 'telegram-mtproto (macos-latest)', labels: ['macos-latest']};
  assert.ok(policy.supports(job));
  assert.ok(!policy.supports({...job, labels: ['windows-latest']}));
  assert.ok(!policy.supports({...job, name: 'Package builder regressions'}));
  // Record the command plan only. No network or live account is needed.
  const calls = [];
  policy.run({job, source: process.cwd(), root: process.cwd(),
    command: (file, args) => calls.push([file, ...args])});
  assert.ok(calls.some(row => row.includes('--check') && row.includes('platform-skills/telegram-mtproto')));
  assert.deepEqual(calls.find(row => row.includes('platform-skills/tools/verify-skill-diagnostics.mjs')),
    ['node', 'platform-skills/tools/verify-skill-diagnostics.mjs', 'telegram-mtproto']);
  assert.ok(calls.some(row => row[0] === 'python3.11' && row.includes('venv')));
  assert.ok(calls.some(row => row.includes('platform-skills/telegram-mtproto/tests/requirements.txt')));
  assert.deepEqual(calls.at(-1).slice(1), ['-m', 'unittest', 'discover', '-s', 'platform-skills/telegram-mtproto/tests', '-p', 'test_*.py']);
});
