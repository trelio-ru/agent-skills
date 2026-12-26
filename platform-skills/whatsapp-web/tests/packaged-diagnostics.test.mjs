import test from 'node:test';
import { assertPackagedRefusals } from '../../../scripts/test-support/packaged-refusals.mjs';

test('packaged WhatsApp rejects malformed sessions and modes without opening a profile', t => {
  // Одна и та же строка в двух полях должна дать разные проверенные причины.
  // Содержимое поля нельзя использовать как публичный код или текст ответа.
  assertPackagedRefusals(t, new URL('../', import.meta.url), [
    [['status', '--session', 'PRIVATE_CANARY'], 'SESSION_INVALID'],
    [['doctor', '--mode', 'PRIVATE_CANARY'], 'UNSUPPORTED_MODE'],
  ]);
});
