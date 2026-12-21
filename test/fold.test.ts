import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold, foldDetailed } from '../src/core/fold.ts';
import { estimateTokens, morphMatchScore } from '../src/core/tokenizer.ts';

describe('fold & foldDetailed', () => {
  it('preserves diagnostic chains, exit status, and truncation notices', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 50; i++) lines.push(`step ${i}: routine processing item ${i}`);
    lines.push('Traceback (most recent call last):');
    lines.push('  File "svc/worker.py", line 18, in execute');
    lines.push('    run_step()');
    lines.push('ValueError: invalid ledger checksum');
    lines.push('Caused by: KeyError: missing signature');
    lines.push('output truncated: showing first 50 warnings');
    lines.push('Process exited with code 2');
    for (let i = 51; i <= 110; i++) lines.push(`step ${i}: cleanup handle ${i}`);

    const text = lines.join('\n');
    const res = foldDetailed(text, { query: 'ledger checksum', tool: 'bash', mode: 'balanced' });
    assert.equal(res.folded, true);
    assert.match(res.output, /Traceback \(most recent call last\):/);
    assert.match(res.output, /ValueError: invalid ledger checksum/);
    assert.match(res.output, /Caused by: KeyError: missing signature/);
    assert.match(res.output, /output truncated: showing first 50 warnings/);
    assert.match(res.output, /Process exited with code 2/);
    assert.match(res.output, /\[omitted output lines \d+-\d+\]/);
    assert.ok(res.omittedRanges.length > 0);
    assert.ok(res.keptRanges.length > 0);
  });

  it('protects unified diff hunks verbatim', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 60; i++) lines.push(`log line ${i}: unrelated background event`);
    lines.push('diff --git a/src/a.ts b/src/a.ts');
    lines.push('--- a/src/a.ts');
    lines.push('+++ b/src/a.ts');
    lines.push('@@ -10,2 +10,3 @@');
    lines.push('-const timeout = 1000;');
    lines.push('+const timeout = 5000;');
    lines.push('+const retries = 3;');
    for (let i = 61; i <= 120; i++) lines.push(`log line ${i}: unrelated trailing event`);

    const out = fold(lines.join('\n'), 'retries', 'bash', 'aggressive');
    assert.ok(out);
    assert.match(out, /diff --git a\/src\/a\.ts b\/src\/a\.ts/);
    assert.match(out, /\+const timeout = 5000;/);
    assert.match(out, /\+const retries = 3;/);
  });

  it('preserves enclosing TypeScript brace scopes and Python indented scopes', () => {
    const tsLines: string[] = [];
    for (let i = 1; i <= 30; i++) {
      tsLines.push(`export function filler${i}(x: number): number {`);
      tsLines.push(`  return x + ${i};`);
      tsLines.push('}');
    }
    tsLines.push('export function computeChecksum(payload: string): string {');
    tsLines.push('  const salt = "v2";');
    tsLines.push('  const digest = salt + payload.trim();');
    tsLines.push('  return digest;');
    tsLines.push('}');
    for (let i = 31; i <= 55; i++) {
      tsLines.push(`export function trailing${i}(y: number): number {`);
      tsLines.push(`  return y * ${i};`);
      tsLines.push('}');
    }
    const tsOut = fold(tsLines.join('\n'), 'computeChecksum salt', 'read', 'aggressive');
    assert.ok(tsOut);
    assert.match(tsOut, /export function computeChecksum/);
    assert.match(tsOut, /const salt = "v2";/);
    assert.match(tsOut, /return digest;/);

    const pyLines: string[] = [];
    for (let i = 1; i <= 30; i++) {
      pyLines.push(`def helper_${i}(n):`);
      pyLines.push(`    return n + ${i}`);
    }
    pyLines.push('def calculate_entropy(probs):');
    pyLines.push('    filtered = [p for p in probs if p > 0]');
    pyLines.push('    return sum(filtered)');
    for (let i = 31; i <= 55; i++) {
      pyLines.push(`def cleanup_${i}(m):`);
      pyLines.push(`    return m - ${i}`);
    }
    const pyOut = fold(pyLines.join('\n'), 'filtered', 'read', 'aggressive');
    assert.ok(pyOut);
    assert.match(pyOut, /def calculate_entropy\(probs\):/);
    assert.match(pyOut, /filtered = /);
  });

  it('matches multilingual CJK and Cyrillic/Mongolian queries including agglutinative inflections', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 60; i++) lines.push(`常规心跳记录 ${i} хэвийн ажиллаж байна`);
    lines.push('支付网关连接超时 төлбөрийн баталгаажуулалт холболтын хугацаа дууслаа');
    for (let i = 61; i <= 120; i++) lines.push(`常规统计输出 ${i} хэвийн ажиллаж байна`);

    const res = foldDetailed(lines.join('\n'), {
      query: '支付网关 төлбөр холболт',
      tool: 'read',
      mode: 'balanced',
    });
    assert.equal(res.folded, true);
    assert.match(res.output, /支付网关连接超时/);
    assert.match(res.output, /төлбөрийн баталгаажуулалт/);
    assert.match(res.output, /холболтын/);
  });

  it('is strictly idempotent and never compresses twice (both [evkh: and legacy [Spotlight: headers)', () => {
    const lines = Array.from({ length: 120 }, (_, i) => `item ${i}: ${i === 60 ? 'specialNeedleValue' : 'ordinary row text'}`);
    const first = foldDetailed(lines.join('\n'), { query: 'specialNeedleValue', tool: 'read', mode: 'balanced' });
    assert.equal(first.folded, true);
    const second = foldDetailed(first.output, { query: 'specialNeedleValue', tool: 'read', mode: 'balanced' });
    assert.equal(second.folded, false);
    assert.equal(second.bypassReason, 'already_folded');
    assert.equal(second.output, first.output);

    const evkhHeader = `[evkh: snapshot=abcdef123456 | lines=120]\n${lines.join('\n')}`;
    const evkhCheck = foldDetailed(evkhHeader, { query: 'specialNeedleValue', tool: 'read', mode: 'balanced' });
    assert.equal(evkhCheck.folded, false);
    assert.equal(evkhCheck.bypassReason, 'already_folded');

    const legacyHeader = `[Spotlight: snapshot=abcdef123456 | lines=120]\n${lines.join('\n')}`;
    const legacyCheck = foldDetailed(legacyHeader, { query: 'specialNeedleValue', tool: 'read', mode: 'balanced' });
    assert.equal(legacyCheck.folded, false);
    assert.equal(legacyCheck.bypassReason, 'already_folded');
  });

  it('preserves stablePrefixLines untouched for prompt-cache alignment', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 12; i++) lines.push(`// header prefix line ${i}`);
    for (let i = 13; i <= 100; i++) lines.push(`const filler_${i} = ${i};`);
    lines.push('const targetNeedle = 42;');
    for (let i = 101; i <= 150; i++) lines.push(`const tail_${i} = ${i};`);

    const res = foldDetailed(lines.join('\n'), {
      query: 'targetNeedle',
      tool: 'read',
      mode: 'aggressive',
      stablePrefixLines: 12,
    });
    assert.equal(res.folded, true);
    for (let i = 1; i <= 12; i++) {
      assert.ok(res.output.includes(`// header prefix line ${i}`));
    }
  });

  it('marks filtered grep/search outputs as partial/non-exhaustive', () => {
    const lines = Array.from(
      { length: 120 },
      (_, i) => `src/file_${i}.ts:${i + 1}: const val = ${i === 75 ? 'targetSymbol' : 'otherValue'};`,
    );
    const res = foldDetailed(lines.join('\n'), { query: 'targetSymbol', tool: 'grep', mode: 'balanced' });
    assert.equal(res.folded, true);
    assert.equal(res.partial, true);
    assert.ok(res.warnings.some(w => /not exhaustive/i.test(w)));
  });

  it('keeps backward-compatible fold() returning undefined for short or no-signal inputs', () => {
    assert.equal(fold('short\ntext', 'query', 'read', 'balanced'), undefined);
    const lines = Array.from({ length: 40 }, (_, i) => `plain line ${i}`);
    assert.equal(fold(lines.join('\n'), 'nonexistenttokenxyz', 'read', 'balanced'), undefined);
  });

  it('folds source files that contain [evkh: string literals inside the body (anchored header check)', () => {
    const lines = Array.from({ length: 120 }, (_, i) => `export const filler_${i} = ${i};`);
    lines[60] = 'export const hdr = `[evkh: exit=${code}]`; // targetMarker';
    const res = foldDetailed(lines.join('\n'), { query: 'targetMarker', tool: 'read', mode: 'balanced' });
    assert.equal(res.folded, true);
    assert.match(res.output, /targetMarker/);
  });

  it('matches Mongolian vowel-elision inflections, filters stopwords, and estimates Cyrillic BPE density', () => {
    assert.ok(morphMatchScore('ажил', 'ажлын') >= 0.75);
    assert.ok(morphMatchScore('мэдээлэл', 'мэдээллийн') >= 0.75);
    assert.ok(morphMatchScore('газар', 'газрын') >= 0.75);
    assert.ok(morphMatchScore('өдөр', 'өдрийн') >= 0.75);
    assert.ok(morphMatchScore('утас', 'утсаар') >= 0.75);
    assert.ok(estimateTokens('төлбөрийн баталгаажуулалт') > estimateTokens('tolboriin batalgaajuulalt'));

    const lines = Array.from({ length: 100 }, (_, i) => `Системийн бичлэг ${i} хэвийн байна`);
    lines[55] = 'Алдаа: өдрийн ажлын мэдээллийн сангийн хүсэлт амжилтгүй';
    const res = foldDetailed(lines.join('\n'), {
      query: 'ажил мэдээлэл байна',
      tool: 'read',
      mode: 'balanced',
    });
    assert.equal(res.folded, true);
    assert.match(res.output, /ажлын мэдээллийн/);
  });
});
