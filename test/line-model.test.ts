import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { foldDetailed } from '../src/core/fold.ts';
import { predictLines, rankLines } from '../src/core/line-model.ts';

const fixture = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures-line-model.json'), 'utf8')) as {
  lines: string[];
  cases: { query: string; p: number[] }[];
};

describe('learned line ranking', () => {
  it('reproduces the probabilities LightGBM computed for the same lines', () => {
    for (const { query, p } of fixture.cases) {
      const actual = predictLines(fixture.lines, query);
      p.forEach((expected, i) => {
        assert.ok(Math.abs(actual[i] - expected) < 1e-6, `${query} line ${i}: ${actual[i]} != ${expected}`);
      });
    }
  });

  it('returns one finite score per line for degenerate input', () => {
    for (const lines of [[], [''], ['', ' ', '\t'], ['x'.repeat(200_000), '\u0000\ud800', 'ok'], ['same', 'same']]) {
      for (const query of ['', 'the of', 'error', '\ud83d\ude80']) {
        const scores = rankLines(lines, query);
        assert.equal(scores.length, lines.length);
        assert.ok(scores.every((s) => Number.isFinite(s) && s >= 0));
      }
    }
  });

  it('finds English lines from a Mongolian question through term expansion', () => {
    const lines = Array.from({ length: 40 }, (_, i) => `module ${i} registered handler number ${i}`);
    lines[17] = 'module 17 registered payment number 17';
    const scores = rankLines(lines, 'төлбөр хаана байна');
    assert.equal(scores.indexOf(Math.max(...scores)), 17);
  });

  it('keeps a failure that shares no word with the question when folding without a scorer', () => {
    const lines = Array.from({ length: 160 }, (_, i) => `step ${i} deploy worker-${i % 7} finished in ${100 + i}ms`);
    lines[83] = 'FATAL connection refused: postgres://db1:5432';
    const result = foldDetailed(lines.join('\n'), { query: 'why did the deploy stop', mode: 'aggressive', minChars: 1, minLines: 1 });
    assert.ok(result.folded);
    assert.match(result.output, /FATAL connection refused/);
  });
});
