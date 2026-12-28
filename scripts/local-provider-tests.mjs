import fs from 'node:fs';
import {runVaultTests, runWhatsAppTests} from './local-vault-tests.mjs';
import {localCiNode} from './local-ci-node.mjs';
import {localCiPython} from './local-ci-python.mjs';
import path from 'node:path';

// The matrix selected from this SHA is the only source of runnable provider
// names and test files. Never execute commands supplied by an annotation.
// Native Windows workers and dedicated workflows have different prerequisites.
export function localProviderTests(rows) {
  const selected = new Map(rows.filter(row => ['macos-latest', 'ubuntu-latest'].includes(row.os))
    .map(row => [row.skill + ' (' + row.os + ')', row]));
  return {
    supports(job) {
      const row = selected.get(job.name);
      return Boolean(row && job.labels?.[0] === row.os && ['node', 'python'].includes(row.language));
    },
    run({job, command: execute, root, source}) {
      const row = selected.get(job.name), dir = 'platform-skills/' + row.skill;
      // Calendar builds its locked dependencies through Node's sibling npm.
      // A standalone binary from the npm cache has no adjacent CLI.
      let env = localCiNode({root, command: execute, npmPrefix: row.skill === 'apple-calendar'}, '22');
      const command = (file, args, extra) => execute(file, args, {...env, ...extra});
      // Match the workflow checkout, including the exact shared browser
      // contract. An unrelated checkout in the user's workspace is not proof.
      const workflow = fs.readFileSync(path.join(source, '.github/workflows/platform-skill-runtimes.yml'), 'utf8');
      const revision = /repository: trelio-ru\/agent-workspaces-runtime\s+ref: ([a-f0-9]{40}|v\d+\.\d+\.\d+)\s+path: _contracts\/agent-workspaces-runtime/u.exec(workflow)?.[1];
      if (!revision) throw Error('Missing exact browser contract pin');
      const contract = '_contracts/agent-workspaces-runtime';
      command('git', ['init', '-q', contract]);
      command('git', ['-C', contract, 'fetch', '--quiet', '--depth=1',
        'https://github.com/trelio-ru/agent-workspaces-runtime.git', revision]);
      command('git', ['-C', contract, 'checkout', '-q', '--detach', 'FETCH_HEAD']);
      // Node fixtures also load the shared workspace and browser modules
      // transitively. Use the same lock as the hosted source checkout.
      if (row.language === 'node') {
        command('npm', ['ci', '--prefix', contract, '--ignore-scripts', '--no-audit', '--no-fund']);
      }
      // Diagnostics invoke python3 too, so the interpreter must be selected
      // before preparing or materializing the CLI, just as it is in Actions.
      if (row.language === 'python') env = localCiPython({root, command: execute}, env);
      command('node', ['platform-skills/tools/prepare-provider.mjs', '--skill', row.skill, '--mode', 'prepare-test']);
      if (fs.existsSync(path.join(source, dir, 'release.json')) || !fs.existsSync(path.join(source, dir, 'remote-mcp.json'))) {
        // Same synthetic package input as the PR. No real Telegram identity.
        command('node', ['platform-skills/tools/build-runtime-package.mjs', '--skill-dir', dir, '--check'],
          {TRELIO_TELEGRAM_APP_CREDENTIAL_JSON: JSON.stringify({api_id: '12345', api_hash: 'a'.repeat(32)})});
      }
      // A local replacement must validate the materialized CLI as well as the
      // package builder. Neither a source-only run nor a stub proves the frame.
      command('node', ['platform-skills/tools/verify-skill-diagnostics.mjs', row.skill]);
      if (row.language === 'node') {
        if (['max-web', 'whatsapp-web'].includes(row.skill)) {
          command('npm', ['ci', '--prefix', dir, '--ignore-scripts', '--no-audit', '--no-fund']);
        }
        if (row.skill === 'whatsapp-web') {
          if (row.test_file !== dir + '/tests/*.test.mjs') throw Error('Unexpected WhatsApp suite');
          runWhatsAppTests({root, source, command});
        } else if (row.skill === 'apple-calendar') {
          // Its native vault round-trip needs a real, writable test keychain.
          runVaultTests({root, command, files: [row.test_file]});
        } else command('node', ['--test', '--test-concurrency=1', row.test_file]);
        return;
      }
      const python = path.join(root, 'venv', 'bin', 'python');
      const install = ['-m', 'pip', 'install', '--disable-pip-version-check'];
      command(python, [...install, 'tzdata>=2025.2,<2027']);
      if (row.skill === 'telegram-mtproto') command(python, [...install, '-r', dir + '/tests/requirements.txt']);
      command(python, ['-m', 'unittest', 'discover', '-s', dir + '/tests', '-p', 'test_*.py']);
    },
  };
}
