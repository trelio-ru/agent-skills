import {verifyHosted} from '@trelio/git-coordinator/hosted-ci';
import {readChangedFiles, selectProviderRegressionsAtHead} from '../platform-skills/tools/select-provider-regressions.mjs';
import {nativeGates, nativeRequirement} from './local-native-tests.mjs';
import {localProviderTests} from './local-provider-tests.mjs';
const [mode, sha] = process.argv.slice(2);
if (mode !== '--prepare' || !/^[a-f0-9]{40}$/u.test(sha ?? '')) throw Error('Use --prepare SHA');
const files = readChangedFiles('refs/remotes/origin/main', sha);
const requirements = [
  {file: 'git-coordination.yml', jobs: ['Git coordination']},
  {file: "public-source.yml", jobs: ["public-source"]},
];
// Reuse the provider owner's selection; a queue must never invent a smaller
// OS matrix or treat a missing dedicated workflow as a skipped success.
for (const [provider, [file]] of Object.entries(nativeGates)) {
  if (files.some(value => value.startsWith(`platform-skills/${provider}/`) || value === '.github/workflows/' + file)
    || provider === 't-bank' && files.some(value => /^platform-skills\/gosuslugi\/scripts\/(?:native|private-directory\.ps1)/u.test(value))) {
    requirements.push(nativeRequirement(provider));
  }
}
const general = files.some(value => value === '.github/workflows/platform-skill-runtimes.yml'
  || value.startsWith('platform-skills/') && !Object.keys(nativeGates).some(id => value.startsWith(`platform-skills/${id}/`)));
if (general) {
  const selected = selectProviderRegressionsAtHead(files, sha);
  const jobs = ['Select changed provider regressions'];
  if (selected.runPackageTool) jobs.push('Package builder regressions');
  if (selected.runSourceTests) jobs.push("Public provider source regressions");
  jobs.push(...selected.hostedMatrix.include.map(row => `${row.skill} (${row.os})`));
  requirements.push({file: 'platform-skill-runtimes.yml', jobs, local: localProviderTests(selected.hostedMatrix.include)});
}
// GitHub-hosted runners may remain queued longer than the shared default.
// One fixed budget covers the whole verification. Failed CI still stops it.
await verifyHosted(process.cwd(), sha, requirements, {
  prepare: true,
  timeoutMs: 3 * 60 * 60 * 1000,
});
