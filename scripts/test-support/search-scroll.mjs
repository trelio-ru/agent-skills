import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Exercise the command the agent actually sees. A hard-coded, complete argv
// would keep passing if an instruction dropped the point under the wheel.
export async function assertSearchScroll(instructionsUrl, execute) {
  const markdown = await readFile(instructionsUrl, 'utf8');
  const example = markdown.match(/`(scroll [^`]+)`/u)?.[1];
  assert.ok(example, 'Missing scroll command in the search instructions');
  const frameId = 'c0e0add2-aa03-46e6-8520-ff969d6cd56a';
  for (const deltaY of [745, -320]) {
    const values = new Map([['ID', frameId], ['X', '216'], ['Y', '385'], ['DY', String(deltaY)]]);
    const result = await execute(example.split(/\s+/u).map(token => values.get(token) ?? token));
    assert.equal(result.operation, 'scroll');
    assert.deepEqual(result.args, { frameId, x: 216, y: 385, deltaY });
  }
}
