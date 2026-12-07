import { fileURLToPath } from 'node:url';
import { buildRuntimePackage } from '../../tools/build-runtime-package.mjs';

// The host supplies Chromium. Prepare only verifies that this runner can
// assemble the declared package with its exact entrypoint and marker files.
buildRuntimePackage(fileURLToPath(new URL('../', import.meta.url)));
