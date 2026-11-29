import {execFile} from 'node:child_process';
import fs from 'node:fs/promises';

const pypiHosts = new Set(['pypi.org', 'files.pythonhosted.org']);
const lockedArtifactHosts = new Set(['files.pythonhosted.org', 'download.pytorch.org', 'download-r2.pytorch.org']);
const mirror = 'https://trelio.ru/media/dependency-artifacts';
export const pythonBuildIndex = `${mirror}/pypi/build-v1/simple/`;
const installationTimeout = 15 * 60 * 1000;

export function runUv(executable, args, env, timeout) {
  return new Promise(resolve => {
    const child = execFile(executable, args, {env, timeout, shell: false, windowsHide: true,
      killSignal: 'SIGKILL', maxBuffer: 1024 * 1024}, (error, _stdout, stderr) => {
      if (!error) resolve({status: 0});
      else if (Number.isInteger(error.code) && !error.killed && !error.signal) {
        resolve({status: error.code, stderr});
      } else resolve({status: null, error});
    });
    child.stdin?.end();
  });
}

function failedDependencyHost(result) {
  if (!Number.isInteger(result.status) || result.status <= 0 || result.error) return null;
  const stderr = result.stderr ?? '';
  // uv's bounded error is consumed internally. A normal terminal exit, a
  // PyPI request URL and a transport failure are all required. Integrity,
  // TLS verification, authorization and unknown child outcomes stay closed.
  if (!/(?:connection reset|connection refused|network is unreachable|operation timed out|connect timeout|unexpected eof|dns error|name or service not known|temporary failure in name resolution|\b(?:408|429|500|502|503|504) (?:client|server) error)/iu.test(stderr)
    || /(?:hash mismatch|certificate|\b(?:401|403) (?:client error|unauthorized|forbidden))/iu.test(stderr)) return null;
  for (const line of stderr.split(/\r?\n/u)) {
    const request = /(?:Failed to fetch: |error sending request for url \()https:\/\/([a-z.]+)\//iu.exec(line);
    const hostname = request?.[1].toLowerCase();
    if (pypiHosts.has(hostname) || lockedArtifactHosts.has(hostname)) return hostname;
  }
  return null;
}

export function mirrorPythonLock(lock) {
  // uv's lock lists immutable archive URLs alongside their expected hashes.
  // Rewriting just those URLs preserves markers, dependencies and build pins.
  return lock.replaceAll(/(\burl = ")([^"]+)(", hash = "sha256:([a-f0-9]{64})")/gu,
    (_original, prefix, address, suffix, hash) => {
      const url = new URL(address);
      const filename = decodeURIComponent(url.pathname.split('/').at(-1));
      if (url.protocol !== 'https:' || !lockedArtifactHosts.has(url.host) || url.username || url.password
        || url.search || url.hash || !/^[a-zA-Z0-9][a-zA-Z0-9._+-]+$/u.test(filename)) {
        throw Error('AUDIO_DEPENDENCY_ORIGIN_DENIED');
      }
      return `${prefix}${mirror}/python/sha256/${hash}/${encodeURIComponent(filename)}${suffix}`;
    });
}

export async function installPythonRuntime(executable, args, env, {launch = runUv, lockPath} = {}) {
  const deadline = performance.now() + installationTimeout;
  const first = await launch(executable, args, env, installationTimeout);
  if (!lockPath || !failedDependencyHost(first)) return first;
  const original = await fs.readFile(lockPath, 'utf8');
  const replacement = mirrorPythonLock(original);
  const remaining = Math.floor(deadline - performance.now());
  if (remaining <= 0) return first;
  await fs.writeFile(lockPath, replacement);
  try {
    // The setup worker owns this private lock copy. Frozen installs use the
    // rewritten archive URLs. Source-only dependencies use the fixed index
    // for pinned build tooling, under the same deadline and setup receipt.
    return await launch(executable, args, {...env, UV_DEFAULT_INDEX: pythonBuildIndex}, remaining);
  } finally {
    await fs.writeFile(lockPath, original);
  }
}
