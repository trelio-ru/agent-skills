import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { childEnvironment, digest, privateStat, requireThat, RuntimeError } from './core.mjs';

export const SOURCE = path.dirname(fileURLToPath(import.meta.url));
const SAFE_NATIVE_ERRORS = new Set(['native_owner_mismatch', 'native_acl_not_private', 'native_reparse_point',
  'native_path_too_long', 'native_directory_missing',
  'native_job_create_failed', 'native_job_limits_failed', 'native_job_assignment_failed', 'native_browser_not_owned',
  'native_keychain_auth_failed', 'native_keychain_interaction_required',
  'native_keychain_key_exists', 'native_keychain_key_missing', 'native_keychain_unavailable', 'native_keychain_entitlement_missing',
  'native_keychain_probe_failed', 'native_keychain_acl_failed', 'native_keychain_write_failed', 'native_keychain_read_failed',
  'native_keychain_delete_failed']);
export function runPrivate(executable, args, { input, timeout = 120000, limit = 65536 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { shell: false, windowsHide: true, env: childEnvironment(), stdio: ['pipe', 'pipe', 'pipe'] });
    let chunks = [], length = 0, settled = false, diagnostic = '';
    const finish = (error, result) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(result); };
    const fail = () => { child.kill(); finish(new RuntimeError('native_operation_failed')); };
    const timer = setTimeout(fail, timeout);
    child.on('error', fail); child.stdin.on('error', fail);
    child.stdout.on('data', chunk => { length += chunk.length; if (length > limit) fail(); else chunks.push(chunk); });
    // Only a fixed native error vocabulary may cross this pipe. Compiler errors,
    // OS exception messages, paths and any unexpected credential data are dropped.
    child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk.toString()).slice(0, 512); });
    child.on('close', code => {
      const result = Buffer.concat(chunks); for (const chunk of chunks) chunk.fill(0); chunks = [];
      if (code === 0) finish(null, result); else { result.fill(0);
        finish(new RuntimeError(SAFE_NATIVE_ERRORS.has(diagnostic.trim()) ? diagnostic.trim() : 'native_operation_failed')); }
    });
    child.stdin.end(input);
  });
}
async function present(file) { try { await fs.lstat(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } }

// The private subprocess transport intentionally suppresses arbitrary native
// stderr. Keep its failure observable by the fixed bootstrap stage instead of
// exposing compiler output, Windows paths or credential-bearing diagnostics.
async function requiredNativeStage(action, failureCode) {
  try { return await action(); }
  catch (error) {
    if (error instanceof RuntimeError && error.code === 'native_operation_failed') throw new RuntimeError(failureCode);
    throw error;
  }
}

export async function nativeHelper(root) {
  requireThat(['darwin', 'win32'].includes(process.platform), 'unsupported_platform');
  const source = path.join(SOURCE, process.platform === 'darwin' ? 'native-macos.swift' : 'native-windows.cs');
  const hash = digest(Buffer.concat([await fs.readFile(source), Buffer.from(process.arch)]));
  const cacheParent = path.join(root, 'runtimes', 'whatsapp-web', 'native');
  await fs.mkdir(cacheParent, { recursive: true, mode: 0o700 });
  const cache = path.join(cacheParent, hash);
  if (!await present(cache)) {
    if (process.platform === 'win32') {
      const windows = process.env.SystemRoot || process.env.SYSTEMROOT;
      requireThat(windows && path.isAbsolute(windows), 'windows_system_root_required');
      // The packaged script is fixed source. Windows may disallow unsigned
      // scripts by default, so scope the override to this one child process;
      // changing the machine or user execution policy is unnecessary.
      await requiredNativeStage(() => runPrivate(path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
          path.join(SOURCE, 'private-directory.ps1'), cache]),
      'native_cache_create_failed');
    } else await fs.mkdir(cache, { recursive: true, mode: 0o700 });
  }
  await privateStat(cache, true);
  // Keep the native guardian identifiable in the user's process inventory.
  // This messenger helper never opens a LocalAuthentication prompt.
  const executable = path.join(cache, process.platform === 'win32' ? 'native.exe' : 'Fippo');
  if (!await present(executable)) {
    const candidate = `${executable}.${process.platform === 'darwin' ? randomUUID() : process.pid}.build`;
    try {
      if (process.platform === 'darwin') {
        await runPrivate('/usr/bin/swiftc', ['-O', '-o', candidate, source], { timeout: 120000 });
      } else {
        const windows = process.env.SystemRoot || process.env.SYSTEMROOT;
        const compiler = path.join(windows, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
        await requiredNativeStage(() => runPrivate(compiler,
          ['/nologo', '/target:exe', '/optimize+', '/platform:anycpu', '/codepage:65001',
            '/r:System.Security.dll', '/r:System.Web.Extensions.dll', `/out:${candidate}`, source]),
        'native_compile_failed');
      }
      await fs.chmod(candidate, 0o700);
      if (process.platform === 'darwin') {
        // Parallel first starts can compile different ad-hoc signatures. Once
        // one binary creates a Keychain item, replacing it strands that item.
        // Publish the complete file once and let every caller use the winner.
        try { await fs.link(candidate, executable); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
      } else await fs.rename(candidate, executable);
    } finally { await fs.rm(candidate, { force: true }); }
  }
  await privateStat(executable);
  if (process.platform === 'win32') await requiredNativeStage(
    () => runPrivate(executable, ['verify-directory', cache]), 'native_cache_verify_failed');
  await requiredNativeStage(() => runPrivate(executable, ['probe']), 'native_probe_failed');
  return executable;
}

export async function verifyKeychain(helper) {
  if (process.platform !== 'darwin') return;
  const result = await runPrivate(helper, ['keychain-probe']);
  requireThat(result.toString().trim() === 'ready', 'native_keychain_probe_failed');
}
export async function keychainStatus(helper) {
  if (process.platform !== 'darwin') return { status: 'not_applicable' };
  try { await verifyKeychain(helper); return { status: 'ready' }; }
  catch (error) {
    // A failed preflight must not be reported as a missing WhatsApp session.
    // No fallback, credential read, or global lock/unlock occurs.
    return { status: 'action_required', error: error instanceof RuntimeError ? error.code : 'native_keychain_probe_failed' };
  }
}

export async function ensurePrivateDirectory(directory, helper) {
  if (process.platform === 'win32') { await runPrivate(helper, ['private-directory', directory]); return; }
  // Reject existing symlinks instead of following them while creating private
  // children. System /tmp aliases are normalized by the caller in tests.
  let cursor = path.parse(directory).root;
  for (const component of directory.slice(cursor.length).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, component);
    try { await fs.mkdir(cursor, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const stat = await fs.lstat(cursor);
    requireThat(stat.isDirectory() && !stat.isSymbolicLink(), 'unsafe_storage');
  }
  await privateStat(directory, true);
}
export async function verifyPrivate(file, helper, directory = false) {
  await privateStat(file, directory);
  if (process.platform === 'win32') await runPrivate(helper, [directory ? 'verify-directory' : 'verify-file', file]);
}
export async function createPrivateFile(file, value, helper) {
  if (process.platform === 'win32') {
    requireThat(helper, 'native_helper_required');
    await runPrivate(helper, ['write-private', file], { input: value, limit: 128 });
  } else {
    const handle = await fs.open(file, 'wx', 0o600);
    try { await handle.writeFile(value); await handle.sync(); } finally { await handle.close(); }
  }
}
export async function atomicWrite(file, value, helper) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    // On Windows an elevated token can give new files the Administrators owner
    // even in an owner-only directory. Apply the exact SID and DACL at creation,
    // not by repairing existing files or temporarily weakening verification.
    await createPrivateFile(temp, value, helper);
    await fs.rename(temp, file);
  } finally { await fs.rm(temp, { force: true }); }
}

// The last pre-rename release (2.3.5) cached Trelio under
// SHA-256(native-macos.swift bytes || process.arch). These are directory
// names, not signing identities. Only the original executable can retain
// the ad-hoc signature that macOS recorded for a particular installation.
const previousCache = {
  arm64: 'd9b9ec409951f7db260649f931ee6fbaf94cf18d6159f8b3077045b8cf911875',
  x64: '185f672aa75ecd23907966b9cf627985e67ac76c4bc14c95cc32751c29046ee3',
}[process.arch];

async function runKeyOperation(helper, args) {
  try { return await runPrivate(helper, args); }
  catch (error) {
    // Keychain can be available while a pre-rename item denies Fippo's
    // signature. Retry only this non-interactive read, under the identical
    // service/account. The OS still authorizes the original caller. Never
    // search other caches, rebuild it, change ACLs or retry a mutation.
    if (process.platform !== 'darwin' || args[0] !== 'key-read' ||
        error.code !== 'native_keychain_auth_failed' || !previousCache) throw error;
    const directory = path.resolve(helper, '../..', previousCache);
    const previous = path.join(directory, 'Trelio');
    try {
      await privateStat(directory, true);
      await privateStat(previous);
    } catch (statError) {
      if (statError.code === 'ENOENT') throw error;
      throw statError;
    }
    return runPrivate(previous, args);
  }
}

export async function vaultKey(helper, directory, account, create = false) {
  const args = process.platform === 'darwin'
    ? [create ? 'key-create' : 'key-read', account]
    : [create ? 'key-create' : 'key-read', path.join(directory, 'key.dpapi'), account];
  const encoded = await runKeyOperation(helper, args);
  try {
    requireThat(/^[A-Za-z0-9+/]{43}=\r?\n$/.test(encoded.toString()), 'native_key_invalid');
    const key = Buffer.from(encoded.toString().trim(), 'base64'); requireThat(key.length === 32, 'native_key_invalid');
    return key;
  } finally { encoded.fill(0); }
}
export async function deleteVaultKey(helper, directory, account) {
  await runPrivate(helper, process.platform === 'darwin' ? ['key-delete', account]
    : ['key-delete', path.join(directory, 'key.dpapi'), account]);
}
