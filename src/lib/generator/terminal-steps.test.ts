import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isTerminalStep, TERMINAL_STEPS } from './terminal-steps';

test('isTerminalStep recognises every final step and nothing else', () => {
  for (const step of TERMINAL_STEPS) assert.equal(isTerminalStep(step), true);
  for (const step of ['scraping', 'authoring', '', null, undefined]) assert.equal(isTerminalStep(step), false);
});

test('every final step the author worker writes is in TERMINAL_STEPS', () => {
  const src = readFileSync(join(process.cwd(), 'src/lib/generator/author-design-md.ts'), 'utf8');
  const written = [...src.matchAll(/'(published|held_for_review|ready_for_review|held_as_draft|rerun_complete|done_unchecked)'/g)].map((m) => m[1]);
  assert.ok(written.length >= TERMINAL_STEPS.length);
  for (const step of written) assert.ok(isTerminalStep(step), step);
});
