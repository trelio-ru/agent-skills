import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { test } from 'node:test';

test('public skill cards, setup copy and model instructions use Fippo', () => {
  const root = new URL('../', import.meta.url);
  // Review authored text only. Configuration names, executable paths and
  // signed capability identifiers are shared with previously installed hosts.
  const check = (file, text) => assert.doesNotMatch(text, /\bTrelio\b|Трелио/gu, file.pathname);
  for (const dir of readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const skill = new URL(dir.name + '/', root);
    if (!existsSync(new URL('SKILL.md', skill))) continue;
    for (const name of ['SKILL.md', 'agents/openai.yaml', 'release.json']) {
      const file = new URL(name, skill);
      if (!existsSync(file)) continue;
      const source = readFileSync(file, 'utf8');
      if (name !== 'release.json') check(file, source);
      else {
        const { release, connection } = JSON.parse(source);
        check(file, JSON.stringify([release?.summary, release?.routingSummary, connection?.intro]));
      }
    }
    const guides = new URL('scripts/instruction-guides/', skill);
    if (existsSync(guides)) for (const name of readdirSync(guides)) {
      if (name.endsWith('.md')) check(new URL(name, guides), readFileSync(new URL(name, guides), 'utf8'));
    }
  }
});
