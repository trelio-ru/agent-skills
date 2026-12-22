import { effectiveHostedJobs, verifyCapacityJobs } from '@trelio/git-coordinator/hosted-ci';

const nativePlatforms = ['macos-latest', 'windows-latest'];
const nativeJobs = (prefix, platforms = nativePlatforms) => platforms.map(os => `${prefix} (${os})`);
const providerGates = {
  't-bank': [['tbank-security.yml', nativeJobs('Native vault and bank authentication')]],
  'whatsapp-web': [['whatsapp-browser.yml', nativeJobs('Persistent profile and lifecycle')]],
  'telegram-mtproto': [
    ['platform-skill-runtimes.yml', nativeJobs('telegram-mtproto', ['ubuntu-latest', ...nativePlatforms])],
    ['public-source.yml', ['public-source']],
  ],
};

// Read the newest run for this exact PR head without filtering out failures.
// Within that run, keep the latest execution of each required job so that a
// native retry can reuse the other OS results of the same selected source.
export async function verifySourceGate(github, context, skill) {
  const comparison = await github.rest.repos.compareCommitsWithBasehead({
    ...context.repo, basehead: `${context.sha}...${context.payload.repository.default_branch}`,
  });
  if (!['ahead', 'identical'].includes(comparison.data.status)) throw Error('tagged_source_is_not_reachable_from_default_branch');
  const required = providerGates[skill];
  if (!required) throw Error('unexpected_tagged_skill_gate');
  for (const [file, names] of required) {
    const { data: inventory } = await github.rest.actions.listWorkflowRuns({
      ...context.repo, workflow_id: file, event: 'pull_request', head_sha: context.sha, per_page: 1,
    });
    const run = inventory.workflow_runs[0];
    const providerCapacity = file === 'platform-skill-runtimes.yml' && run?.conclusion !== 'success';
    if (run?.status !== 'completed' || (!providerCapacity && run.conclusion !== 'success') || run.head_sha !== context.sha
      || run.path !== `.github/workflows/${file}` || run.event !== 'pull_request') {
      throw Error(`tagged_source_missing_green_pr_gate: ${file}`);
    }
    const pages = [];
    let count = 0;
    for (let page = 1; ; page++) {
      const { data } = await github.rest.actions.listJobsForWorkflowRun({
        ...context.repo, run_id: run.id, filter: 'all', per_page: 25, page,
      });
      pages.push(data);
      count += data.jobs.length;
      if (count === data.total_count) break;
      if (data.jobs.length !== 25 || page >= 80) throw Error('incomplete_tagged_source_job_inventory');
    }
    const jobs = effectiveHostedJobs(run, pages);
    // This public template verifier has no write authority. Recheck the
    // independent scheduler diagnostic and maintainer status from the public
    // repository. Keep the release token scoped to actions/contents only.
    const local = providerCapacity ? await verifyCapacityJobs({
      repo: 'trelio-ru/agent-skills', run, pages, names,
      supports: job => ['macos-latest', 'ubuntu-latest'].includes(job.labels?.[0])
        && job.name === 'telegram-mtproto (' + job.labels[0] + ')',
      get: async endpoint => {
        const response = await fetch('https://api.github.com/' + endpoint, {redirect: 'error'});
        if (!response.ok) throw Error('Cannot read public Telegram CI proof: ' + response.status);
        return response.json();
      },
    }) : new Set();
    for (const name of names) {
      const job = jobs.find(entry => entry.name === name);
      if (job?.status !== 'completed' || (job.conclusion !== 'success' && !local.has(job.id))) throw Error(`tagged_source_missing_required_job: ${name}`);
    }
    const { data: current } = await github.rest.actions.getWorkflowRun({ ...context.repo, run_id: run.id });
    if (current.run_attempt !== run.run_attempt || current.status !== 'completed' || current.conclusion !== run.conclusion) {
      throw Error('tagged_source_changed_during_verification');
    }
  }
}
