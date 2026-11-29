// Generated from platform-skills/tools/dependency-mirror-npm.mjs. Keep signed copies byte-identical.
import {execFile} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';

const run = promisify(execFile);
const vendor = 'https://registry.npmjs.org';
const mirror = 'https://trelio.ru/media/dependency-artifacts';
const transportCodes = new Set(['ECONNREFUSED', 'ECONNRESET', 'EAI_AGAIN', 'ENETUNREACH',
  'ENOTFOUND', 'ETIMEDOUT', 'EHOSTUNREACH', 'E408', 'E429', 'E500', 'E502', 'E503', 'E504']);

export const playwrightVersion = '1.60.0';
export function playwrightNpmFiles() {
  const pkg = {name: 'trelio-playwright-runtime', version: '1.0.0', private: true,
    dependencies: {'playwright-core': playwrightVersion}};
  const lock = {name: pkg.name, version: pkg.version, lockfileVersion: 3, requires: true,
    packages: {'': {name: pkg.name, version: pkg.version, dependencies: pkg.dependencies},
      'node_modules/playwright-core': {version: playwrightVersion,
        resolved: `${vendor}/playwright-core/-/playwright-core-${playwrightVersion}.tgz`,
        integrity: 'sha512-9bW6zvX/m0lEbgTKJ6YppOKx8H3VOPBMOCFh2irXFOT4BbHgrx5hPjwJYLT40Lu+4qtD36qKc/Hn56StUW57IA==',
        license: 'Apache-2.0', bin: {'playwright-core': 'cli.js'}, engines: {node: '>=18'}}}};
  return {packageJson: JSON.stringify(pkg), packageLock: JSON.stringify(lock)};
}

export function mirrorNpmLock(lock) {
  if (lock.lockfileVersion !== 3 || !lock.packages?.['']) throw Error('NPM_MIRROR_INVALID_LOCK');
  const packages = structuredClone(lock.packages);
  for (const [name, pkg] of Object.entries(packages)) {
    if (!name) continue;
    const url = new URL(pkg.resolved);
    const artifact = url.pathname.split('/').at(-1);
    const hash = /^sha512-([A-Za-z0-9+/]{86}==)$/u.exec(pkg.integrity)?.[1];
    if (url.origin !== vendor || url.username || url.password || url.search || url.hash
      || !/^[a-zA-Z0-9._+-]+\.tgz$/u.test(artifact) || !hash) throw Error('NPM_MIRROR_INVALID_LOCK');
    const digest = Buffer.from(hash, 'base64');
    if (digest.toString('base64') !== hash) throw Error('NPM_MIRROR_INVALID_LOCK');
    // Keep integrity, versions, optional flags and platform predicates intact.
    // npm ci will fetch only selected tarballs and verify the original SRI.
    pkg.resolved = `${mirror}/npm/sha512/${digest.toString('hex')}/${encodeURIComponent(artifact)}`;
  }
  return {...lock, packages};
}

function isVendorTransportFailure(error) {
  if (!Number.isInteger(error.code) || error.signal || error.killed) return false;
  const stderr = String(error.stderr ?? '');
  if (/integrity|certificate|\bE(?:401|403)\b/iu.test(stderr)) return false;
  const match = /^npm (?:error|ERR!) code (\S+)\s*$/mu.exec(stderr);
  return transportCodes.has(match?.[1]) && /https:\/\/registry\.npmjs\.org\//u.test(stderr);
}

export async function installLockedNpm({npm, directory, packageJson, packageLock, env}) {
  const lock = JSON.parse(packageLock);
  const mirrorLock = mirrorNpmLock(lock);
  const npmConfig = path.join(directory, '.trelio-empty.npmrc');
  const lockPath = path.join(directory, 'package-lock.json');
  await fs.writeFile(npmConfig, '', {mode: 0o600});
  await fs.writeFile(path.join(directory, 'package.json'), packageJson);
  await fs.writeFile(lockPath, packageLock);
  const args = [npm, 'ci', '--prefix', directory, '--ignore-scripts', '--no-audit', '--no-fund',
    '--registry', vendor, '--cache', path.join(directory, '.npm-cache'), '--userconfig', npmConfig,
    '--fetch-retries=1', '--fetch-retry-mintimeout=1000', '--fetch-retry-maxtimeout=1000', '--fetch-timeout=20000'];
  const deadline = performance.now() + 120000;
  const attempt = timeout => run(process.execPath, args, {cwd: directory, env, timeout,
    shell: false, windowsHide: true, maxBuffer: 262144});
  try {
    await attempt(50000);
  } catch (error) {
    // A failed transport may leave a partial local install. The next npm ci
    // runs only after the first process exits, using the same graph and cache.
    // Raw npm output never leaves this installer, even on a terminal failure.
    const remaining = Math.floor(deadline - performance.now());
    if (!isVendorTransportFailure(error) || remaining <= 0) throw Error('NPM_DEPENDENCIES_FAILED');
    await fs.writeFile(lockPath, JSON.stringify(mirrorLock));
    try { await attempt(remaining); }
    catch { throw Error('NPM_DEPENDENCIES_FAILED'); }
    finally { await fs.writeFile(lockPath, packageLock); }
  }
}
