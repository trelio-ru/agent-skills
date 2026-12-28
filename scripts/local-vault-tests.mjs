import fs from 'node:fs';
import path from 'node:path';

// WhatsApp and Apple Calendar use SecItemAdd against the default file
// keychain exactly like the shipped client. A blank HOME has none. Do not
// borrow the operator's login, set a global default, or change any ACL.
// Create only the conventional login keychain in the job's disposable HOME.
// The random password never enters the shell, command line, or test output.
const prepare = `
import ctypes, os, pathlib, sys
security = ctypes.CDLL('/System/Library/Frameworks/Security.framework/Security')
security.SecKeychainSetUserInteractionAllowed(False)
handle = ctypes.c_void_p()
key = pathlib.Path(sys.argv[1])
home = pathlib.Path.home()
if (home / 'Library/Keychains/login.keychain-db' != key or home.resolve() != home
    or key.resolve() != key or key.exists() or security.SecKeychainCopyDefault(ctypes.byref(handle)) != -25307):
    raise SystemExit('Expected an empty isolated Keychain home')
key.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
password = os.urandom(32)
if security.SecKeychainCreate(os.fsencode(key), len(password), password, False, None, ctypes.byref(handle)):
    raise SystemExit('Cannot prepare the disposable test Keychain')
`;

export function runWhatsAppTests({root, source, command}) {
  const dir = 'platform-skills/whatsapp-web/tests';
  const files = fs.readdirSync(path.join(source, dir))
    .filter(name => !name.startsWith('.') && name.endsWith('.test.mjs')).sort();
  if (!files.length) throw Error('Missing WhatsApp native tests');
  return runVaultTests({root, command, files: files.map(f => dir + '/' + f)});
}

// Keep the provider's actual test command and storage implementation. Only
// the disposable default store differs from an Actions login session.
export function runVaultTests({root, command, files}) {
  const test = extra => command('node', ['--test', '--test-concurrency=1', ...files], extra);
  if (process.platform !== 'darwin') return test();
  // Resolve /var -> /private/var once, before deriving the fixture path.
  const home = path.join(fs.realpathSync(root), 'home');
  const key = path.join(home, 'Library/Keychains/login.keychain-db');
  command('/usr/bin/python3', ['-I', '-c', prepare, key], {HOME: home});
  try { test({HOME: home}); }
  finally {
    // Delete just the newly created database. The coordinator owns the
    // outer directory and also discards it on a failed test or setup.
    command('/usr/bin/security', ['delete-keychain', key], {HOME: home});
  }
}
