import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// Each package owns its private helper and a distinct Keychain service. Exercise
// the actual subprocess boundary with synthetic callers, without accessing the
// operator's Keychain or requiring a login session on a CI runner.
export function registerKeychainUpgrade({ source, fingerprint, oldCache, vaultKey, deleteVaultKey }) {
  test('retain the Swift cache identity used by existing Fippo keys', async () => {
    // A checkout on Windows may materialize CRLF. macOS receives repository LF.
    const swift = (await fs.readFile(source, 'utf8')).replaceAll('\r\n', '\n');
    assert.equal(crypto.createHash('sha256').update(swift).digest('hex'), fingerprint);
  });

  test('only a denied macOS read may use the original private caller for the same account',
    { skip: process.platform !== 'darwin' }, async t => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'keychain-upgrade-'));
      t.after(() => fs.rm(root, { recursive: true, force: true }));
      const current = path.join(root, 'current', 'Fippo');
      const previous = path.join(root, oldCache[process.arch], 'Trelio');
      const account = '1'.repeat(64);
      const deny = code => fs.writeFile(current, `#!/bin/sh\necho ${code} >&2\nexit 2\n`, { mode: 0o700 });
      await fs.mkdir(path.dirname(current), { mode: 0o700 });
      await deny('native_keychain_auth_failed');
      const read = () => vaultKey(current, root, account);
      await assert.rejects(read(), { code: 'native_keychain_auth_failed' });

      // The old program accepts only this read. An unexpected invocation on
      // create/delete, or a changed identity, fails with a distinct result.
      await fs.mkdir(path.dirname(previous), { mode: 0o700 });
      await fs.writeFile(previous, `#!/bin/sh
[ "$#" = 2 ] && [ "$1" = key-read ] && [ "$2" = "${account}" ] || exit 2
echo ${Buffer.alloc(32, 1).toString('base64')}
`, { mode: 0o700 });
      assert.deepEqual(await read(), Buffer.alloc(32, 1));
      await assert.rejects(vaultKey(current, root, account, true), { code: 'native_keychain_auth_failed' });
      await assert.rejects(deleteVaultKey(current, root, account), { code: 'native_keychain_auth_failed' });
      for (const code of ['native_keychain_interaction_required', 'native_keychain_key_missing']) {
        await deny(code);
        await assert.rejects(read(), { code });
      }
      await fs.writeFile(current, `#!/bin/sh\necho ${Buffer.alloc(32, 2).toString('base64')}\n`);
      assert.deepEqual(await read(), Buffer.alloc(32, 2));

      await deny('native_keychain_auth_failed');
      await fs.chmod(previous, 0o755);
      await assert.rejects(read(), { code: 'unsafe_permissions' });
      await fs.unlink(previous);
      await fs.symlink(current, previous);
      await assert.rejects(read(), { code: 'unsafe_storage' });
    });
}
