import fs from 'node:fs';
import {localCiNode} from './local-ci-node.mjs';
import {localCiPython} from './local-ci-python.mjs';
import path from 'node:path';

// Share the job identity between the integration gate and the read-only tag
// check. Email and Gosuslugi have the same display name but different runners
// and test programs. Select by exact workflow AND job, never by a substring.
export const nativeGates = {
  'email-imap-smtp': ['email-security.yml', 'Native vault and lifecycle', 'macos-15-intel'],
  'gosuslugi': ['gosuslugi-security.yml', 'Native vault and lifecycle', 'macos-latest'],
  't-bank': ['tbank-security.yml', 'Native vault and bank authentication', 'macos-latest'],
  'whatsapp-web': ['whatsapp-browser.yml', 'Persistent profile and lifecycle', 'macos-latest'],
};

export function nativeRequirement(skill) {
  const [file, prefix, os] = nativeGates[skill];
  const jobs = [os, 'windows-latest'].map(label => prefix + ' (' + label + ')');
  // The coordinator additionally checks the scheduler annotation, same-repo
  // initiating user, exact SHA/attempt and a native OS/CPU match before it
  // exports the clean snapshot. A Windows result can only come from Actions.
  const supports = job => job.name === jobs[0] && job.labels?.length === 1 && job.labels[0] === os;
  return {file, jobs, local: {supports, run({job, source, root, command: execute}) {
    if (!supports(job)) throw Error('Wrong native provider job');
    let env = localCiNode({root, command: execute}, '22');
    const command = (file, args) => execute(file, args, env);
    const dir = 'platform-skills/' + skill;
    const node = (...args) => command('node', args);
    const tests = (...names) => names.map(name => dir + '/tests/' + name + '.test.mjs');
    const ci = (prefix, ...extra) => command('npm', ['ci', '--prefix', prefix, '--ignore-scripts', '--no-audit', '--no-fund', ...extra]);
    // Check the executable the child will actually use. An x64 program under
    // Rosetta does not turn an Apple Silicon machine into an Intel runner.
    const arch = os === 'macos-15-intel' ? 'x64' : 'arm64';
    node('-e', `if(process.platform !== 'darwin' || process.arch !== '${arch}' || process.versions.node.split('.')[0] !== '22') throw Error('Wrong native Node.js platform')`);
    if (arch === 'x64') {
      node('-e', "if(!require('node:os').release().startsWith('24.') || require('node:child_process').execFileSync('/usr/sbin/sysctl',['-n','machdep.cpu.vendor'],{encoding:'utf8'}).trim() !== 'GenuineIntel') throw Error('Native Intel macOS 15 required')");
    }

    if (skill === 'email-imap-smtp') {
      env = localCiPython({root, command: execute}, env);
    } else {
      // The dedicated WhatsApp suite uses a different contract from the
      // general provider matrix. Never fetch HEAD or a sibling working tree.
      const workflow = fs.readFileSync(path.join(source, '.github/workflows', file), 'utf8');
      const contract = '_contracts/agent-workspaces-runtime';
      const pin = /repository: trelio-ru\/agent-workspaces-runtime\s+ref: ([0-9a-f]{40})\s+path: _contracts\/agent-workspaces-runtime/u.exec(workflow)?.[1];
      if (!pin) throw Error('Missing native browser contract pin');
      command('git', ['init', '-q', contract]);
      command('git', ['-C', contract, 'fetch', '--quiet', '--depth=1', 'https://github.com/trelio-ru/agent-workspaces-runtime.git', pin]);
      command('git', ['-C', contract, 'checkout', '-q', '--detach', pin]);
      if (skill === 'whatsapp-web') {
        ci(dir, '--prefer-offline', '--fetch-retries=3', '--fetch-timeout=30000',
          '--fetch-retry-mintimeout=1000', '--fetch-retry-maxtimeout=5000');
      } else ci(contract);
    }

    node('platform-skills/tools/build-runtime-package.mjs', '--skill-dir', dir, '--check');
    if (skill === 'gosuslugi') node(dir + '/development/build-storage-codec.mjs', '--check');
    node('platform-skills/tools/verify-skill-diagnostics.mjs', skill);
    // These are the hosted macOS steps, including headed browser and cleanup
    // fixtures. Do not execute a shell or commands extracted from a workflow.
    if (skill === 'whatsapp-web') {
      const all = fs.readdirSync(path.join(source, dir, 'tests'))
        .filter(name => !name.startsWith('.') && name.endsWith('.test.mjs')).sort();
      if (!all.length) throw Error('Missing WhatsApp native tests');
      node('--test', '--test-concurrency=1', ...all.map(name => dir + '/tests/' + name));
    } else if (skill === 'email-imap-smtp') {
      node('--test', ...tests('instruction-guides', 'webmail'));
      command('python3.11', ['-m', 'unittest', 'discover', '-s', dir + '/tests', '-p', 'test_*.py']);
    } else {
      if (skill === 't-bank') {
        node('--test', ...tests('runtime'));
        node('--test', '--test-concurrency=1', ...tests('authorization', 't-id-flow', 'http-errors'));
      } else {
        node('--test', '--test-concurrency=1', ...tests('instruction-guides', 'runtime', 'services',
          'authorization', 'auth-safety', 'esia-flow', 'pos-submission'));
        ci(dir + '/tests/fixtures/quill');
      }
      node('--test', ...tests('browser-smoke'));
      node('--test', ...tests('playwright-client'));
    }
  }}};
}
