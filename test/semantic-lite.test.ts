import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { foldDetailed } from '../src/core/fold.ts';
import { scoreLinesLexical } from '../src/core/scorer.ts';
import { CONCEPT_CLUSTERS, expandSemanticTerms } from '../src/core/semantic-lite.ts';

describe('zero-dependency bilingual semantic/synonym expander', () => {
  it('exposes clean-room concept clusters and expands Mongolian Cyrillic -> English terms', () => {
    assert.ok(CONCEPT_CLUSTERS.length >= 10);

    const oom = expandSemanticTerms('санах ой хэтэрсэн гацалт');
    assert.ok(oom.has('oom') || oom.has('oomkilled'));
    assert.ok(oom.has('heap'));
    assert.ok(oom.has('crash'));

    const pay = expandSemanticTerms('төлбөрийн алдаа');
    assert.ok(pay.has('payment'));
    assert.ok(pay.has('invoice') || pay.has('billing'));
    assert.ok(pay.has('error'));

    const auth = expandSemanticTerms('authentication expired');
    assert.ok(auth.has('jwt'));
    assert.ok(auth.has('unauthorized') || auth.has('401'));
    assert.ok(auth.has('token'));
  });

  it('recovers zero-word-overlap English lines from Mongolian Cyrillic and EN paraphrase queries', () => {
    const oomLines = Array.from(
      { length: 100 },
      (_, i) => `worker-${i % 6} status=healthy jobs_processed=${i} queue_depth=0`,
    );
    oomLines[62] = 'CRITICAL: container worker-9 terminated with OOMKilled (heap allocation limit exceeded 4096MiB)';
    const folded = foldDetailed(oomLines.join('\n'), {
      query: 'санах ой хэтэрсэн гацалт',
      tool: 'read',
      mode: 'balanced',
    });
    assert.equal(folded.folded, true);
    assert.match(folded.output, /OOMKilled/);
    assert.match(folded.output, /heap allocation/);

    const authLines = Array.from(
      { length: 60 },
      (_, i) => `req-${i} route=/health status=200 latency=4ms`,
    );
    authLines[35] = 'req-35 route=/api/orders status=401 Unauthorized JWT token rejected';
    const scored = scoreLinesLexical(authLines, ['authentication expired']);
    const bestIdx = scored.itemScores.indexOf(Math.max(...scored.itemScores));
    assert.equal(bestIdx, 35);
  });

  it('keeps unknown queries empty and preserves no_signal bypass', () => {
    const unknown = expandSemanticTerms('xyzzy qqqq plugh999');
    assert.equal(unknown.size, 0);

    const lines = Array.from({ length: 40 }, (_, i) => `routine entry number ${i} ok`);
    const res = foldDetailed(lines.join('\n'), {
      query: 'xyzzy qqqq plugh999',
      tool: 'read',
      mode: 'balanced',
    });
    assert.equal(res.folded, false);
    assert.equal(res.bypassReason, 'no_signal');
  });
});
