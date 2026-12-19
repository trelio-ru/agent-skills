import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { buildRuntimePackage } from '../../tools/build-runtime-package.mjs';
import { cabinetController, startHousingBrowser } from '../scripts/cabinet.mjs';

test('package includes the local comparison code and refuses an unbound controller', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const pkg = JSON.parse(buildRuntimePackage(root).packageBytes);
  assert.equal(pkg.skill.id, 'gis-zhkh');
  assert.ok(pkg.files.some((f) => f.path === 'scripts/analysis.mjs'));
  await assert.rejects(startHousingBrowser({ confirm: true }), /housing_client_required/);
});

test('observe before login, isolate role selection and never replay an uncertain click', async () => {
  let signed = false,
    role = false,
    clicks = 0,
    observed = false,
    dispatch = 0,
    resolve;
  const authenticated = new Promise((r) => {
    resolve = r;
  });
  function control(count) {
    return {
      filter() {
        return this;
      },
      first() {
        return this;
      },
      async count() {
        return count();
      },
      async waitFor() {},
      async click() {
        assert.ok(observed);
        clicks++;
        throw Error('private');
      },
    };
  }
  const page = {
    goto: async () => {},
    url: () => 'https://dom.gosuslugi.ru/',
    context: () => page,
    getByText: (text) => control(() => (text === 'Войти' ? Number(!signed) : Number(role))),
  };
  const esia = {
    createEsiaAuthorization: async () => ({ authenticated, close: async () => {} }),
    observeEsiaAuthorization() {
      observed = true;
      return {
        snapshot: () => ({ phase: signed ? 'esia_callback_verified' : 'esia_authorization_required' }),
      };
    },
  };
  const owner = cabinetController(page, {}, esia, () => {
    dispatch++;
    return { state: 'observed' };
  });
  const run = (action) => owner.handle({ action });
  assert.equal((await run('cabinet-open')).state, 'login_outcome_unknown');
  await run('cabinet-open');
  assert.equal(clicks, 1);
  signed = true;
  resolve({ page, context: page });
  await authenticated;
  assert.equal((await run('work')).state, 'cabinet_verification_required');
  role = true;
  assert.equal((await run('work')).state, 'observed');
  role = false;
  await run('work');
  assert.equal(dispatch, 1);
  await owner.close();
});

import { analyze } from '../scripts/analysis.mjs';
const sample = {
  previous: {
    account: 'flat',
    period: '2026-04',
    total: 20000,
    lines: [
      {
        id: 'water',
        amount: 20000,
        quantity: 2,
        rate: 10000,
        adjustment: 0,
        other: 0,
      },
    ],
  },
  current: {
    account: 'flat',
    period: '2026-05',
    total: 32500,
    lines: [
      {
        id: 'water',
        amount: 32500,
        quantity: 3,
        rate: 11000,
        adjustment: -500,
        other: 0,
      },
    ],
  },
};

test('reconcile the requested scenario and isolate uncertain evidence', () => {
  const data = structuredClone(sample);
  const result = analyze(data);
  assert.deepEqual(result.lines[0].effects, { tariff: 2000, volume: 11000, adjustment: -500, other: 0 });
  assert.equal(result.residual, 0);
  data.current.lines[0].rate = null;
  assert.equal(analyze(data).residual, 13000);
  data.current.account = 'another';
  assert.throws(() => analyze(data));
});

test('reviewed readings are compared before dispatch and a lost click is not replayed', async () => {
  let signed = false,
    clicks = 0,
    value = 'float';
  const node = (count, click = () => {}) => ({
    first() {
      return this;
    },
    filter() {
      return this;
    },
    count: () => count,
    waitFor() {},
    click,
    inputValue: () => value,
  });
  const page = {
    url: () => 'https://dom.gosuslugi.ru/',
    goto() {},
    context: () => page,
    getByText: (t) =>
      node(t === 'Войти' ? Number(!signed) : 1, () => {
        signed = true;
      }),
    getByLabel: () => node(1),
    getByRole: () =>
      node(1, () => {
        clicks++;
        throw Error('lost');
      }),
  };
  const esia = {
    createEsiaAuthorization: () => ({ authenticated: Promise.resolve({ page, context: page }) }),
    observeEsiaAuthorization: () => ({ snapshot: () => ({ phase: 'esia_callback_verified' }) }),
  };
  const c = cabinetController(page, {}, esia);
  await c.handle({ action: 'cabinet-open' });
  const cmd = {
    action: 'submit-readings',
    account: 'flat',
    period: 'April',
    label: 'Submit',
    readings: [{ meter: 'A', field: 'A day', value: '25' }],
  };
  assert.equal((await c.handle(cmd)).state, 'approval_required');
  cmd.confirm = true;
  assert.equal((await c.handle(cmd)).state, 'check_form');
  value = '25';
  assert.equal((await c.handle(cmd)).state, 'outcome_unknown');
  assert.equal((await c.handle(cmd)).state, 'verify_history');
  assert.equal(clicks, 1);
});
