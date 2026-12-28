// Test jobs run in the coordinator's disposable export. Its Node can differ
// from the one that launched the queue. Never ask npm/npx to resolve, install
// or run a package from this checkout to find a second interpreter.
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// SHA-256 of package/bin/node from node-bin-darwin-arm64@22.23.2.
// Only this exact cached binary is eligible, never its package's scripts,
// .bin shims, npm configuration or other files from the developer's home.
const pin = '22.23.2';
const binaryHash = '18e387c90ab8a8400183e8bdd396376e1e875b91b4c874b894dcade7b35bf572';

// A bare interpreter supplied by npx has no npm beside it. Use the CLI
// which started this coordinator or a standard system installation for
// direct invocations. Never resolve a project's .bin or a PATH shim.
function installedNpm() {
  const unavailable = new Error('Apple Calendar local CI requires an installed npm CLI. Use npm run git:integrate.');
  try {
    const launcher = process.env.npm_execpath;
    const system = ['/opt/homebrew/lib/node_modules/npm', '/usr/local/lib/node_modules/npm', '/usr/share/nodejs/npm'];
    const entry = 'bin/npm-cli.js';
    const candidate = launcher ?? system.map(dir => path.join(dir, entry)).find(file => fs.existsSync(file));
    if (!candidate || !path.isAbsolute(candidate)) throw unavailable;
    const cli = fs.realpathSync(candidate);
    const directory = path.dirname(path.dirname(cli));
    // Resolve both the real package and its installed command. A checkout
    // script called npm-cli.js is not the CLI of the invoking npm run.
    const prefix = directory === '/usr/share/nodejs/npm' ? '/usr' : path.resolve(directory, '../../..');
    if (cli !== path.join(directory, entry) || cli.startsWith(process.cwd() + path.sep)
      || (!system.includes(directory) && (!launcher || directory !== path.join(prefix, 'lib/node_modules/npm')))
      || fs.realpathSync(path.join(prefix, 'bin/npm')) !== cli) throw unavailable;
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    if (manifest.name !== 'npm' || manifest.bin?.npm !== entry) throw unavailable;
    // npm 10 does not always export npm_config_npm_version. The invocation's
    // CLI and interpreter are authoritative even without that optional hint.
    if (launcher && (fs.realpathSync(process.env.npm_node_execpath) !== fs.realpathSync(process.execPath)
      || (process.env.npm_config_npm_version && process.env.npm_config_npm_version !== manifest.version))) throw unavailable;
    return directory;
  } catch { throw unavailable; }
}

export function localCiNode({root, command, npmPrefix = false}, required = pin) {
  const accepts = version => required === '22' ? /^22\.\d+\.\d+$/u.test(version) : version === required;
  const prefix = path.join(root, 'ci-node');
  const bin = npmPrefix ? path.join(prefix, 'bin') : prefix;
  const target = path.join(bin, 'node');
  const npm = npmPrefix && installedNpm();
  fs.mkdirSync(prefix);
  if (npmPrefix) fs.mkdirSync(bin);
  const running = accepts(process.versions.node);
  // Apple Calendar locates npm relative to realpath(process.execPath).
  // A symlink to a bare Node resolves back out of this job. Clone that
  // executable into the prefix instead; never write into the npx cache.
  if (running) {
    if (npmPrefix) fs.copyFileSync(process.execPath, target, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
    else fs.symlinkSync(process.execPath, target);
  } else {
    const unavailable = new Error('Local CI requires an installed Node.js ' + required);
    if (process.platform !== 'darwin' || process.arch !== 'arm64' || !accepts(pin)) throw unavailable;
    // npm keys a single-package exec cache by the first 16 hex characters
    // of SHA-512(package spec). Copy first and verify the private copy, so
    // cache eviction or replacement cannot change the executable after check.
    const key = createHash('sha512').update('node@' + pin).digest('hex').slice(0, 16);
    const cached = path.join(os.homedir(), '.npm', '_npx', key, 'node_modules', 'node', 'bin', 'node');
    try {
      if (!fs.lstatSync(cached).isFile()) throw unavailable;
      fs.copyFileSync(cached, target, fs.constants.COPYFILE_EXCL);
      if (createHash('sha256').update(fs.readFileSync(target)).digest('hex') !== binaryHash) throw unavailable;
    } catch { throw unavailable; }
  }
  if (npmPrefix) {
    fs.mkdirSync(path.join(prefix, 'lib/node_modules'), {recursive: true});
    fs.symlinkSync(npm, path.join(prefix, 'lib/node_modules/npm'), 'dir');
    // Both explicit npm ci and prepare-ci must use the same CLI and Node.
    // The runner supplies an empty HOME. Do not forward npm configuration.
    fs.symlinkSync(path.join(npm, 'bin/npm-cli.js'), path.join(bin, 'npm'));
  }
  // The shared gate checks the job's OS and CPU against the coordinator.
  // Verify that npm's child PATH resolves to the selected version and CPU.
  const env = {PATH: bin + path.delimiter + process.env.PATH};
  command('node', ['-e', `
    const [version, os, arch] = process.argv.slice(1);
    if (process.versions.node !== version || process.platform !== os || process.arch !== arch) process.exit(1);
  `, running ? process.versions.node : pin, process.platform, process.arch], env);
  return env;
}
