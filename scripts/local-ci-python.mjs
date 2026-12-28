import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The coordinator strips the operator's HOME from child processes. Resolve
// just the installed interpreter here, without loading profiles, asking uv to
// install anything or giving provider code the original environment.
export function localCiPython({root, command}, env) {
  const dirs = env.PATH.split(path.delimiter).filter(dir => path.isAbsolute(dir));
  const name = 'python3.11';
  const onPath = dirs.some(dir => {
    try { fs.accessSync(path.join(dir, name), fs.constants.X_OK); return true; }
    catch { return false; }
  });
  const python = !onPath && process.platform === 'darwin' && process.arch === 'arm64'
    ? path.join(os.homedir(), '.local/share/uv/python/cpython-3.11-macos-aarch64-none/bin', name)
    : name;
  const machine = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  // Node and Python may have different architectures on an Apple Silicon
  // desktop. Reject translated interpreters before any native fixture runs.
  command(python, ['-I', '-c', `import platform,sys
if not (sys.platform == '${process.platform}' and platform.machine() == '${machine}' and sys.version_info[:2] == (3,11)):
    raise SystemExit("Wrong native Python platform or version")`], env);
  const venv = path.join(root, 'venv');
  command(python, ['-I', '-m', 'venv', venv], env);
  return {PATH: path.join(venv, 'bin') + path.delimiter + env.PATH};
}
