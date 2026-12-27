import test from 'node:test';
import { assertPackagedRefusals } from '../../../scripts/test-support/packaged-refusals.mjs';

test('packaged WhatsApp rejects malformed sessions and modes without opening a profile', t => {
  // Одна и та же строка в двух полях должна дать разные проверенные причины.
  // Содержимое поля нельзя использовать как публичный код или текст ответа.
  assertPackagedRefusals(t, new URL('../', import.meta.url), [
    [['status', '--session', 'PRIVATE_CANARY'], 'SESSION_INVALID'],
    [['doctor', '--mode', 'PRIVATE_CANARY'], 'UNSUPPORTED_MODE'],
    [['forget'], 'EXPLICIT_CONFIRMATION_REQUIRED'],
    [['monitor', '--chat', 'PRIVATE_CANARY'], 'EXACT_CHAT_ID_REQUIRED'],
    [['read-reference', '--message-id', 'PRIVATE_CANARY'], 'REFERENCE_INVALID'],
  ], scenarios => {
    // Отказ провайдера в доступе нельзя подтвердить как сбой сервера.
    scenarios.provider_5xx.evidence.httpStatus = 403;
  });
});
