import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';

type SpotlightExtensionModule = {
  default: (pi: {
    on(name: string, fn: (...args: any[]) => any): void;
    registerCommand(name: string, def: { handler: (...args: any[]) => any }): void;
  }) => void;
  buildCallContext: (
    branch: Array<{ message: { role: string; content: unknown } }>,
    tool: string,
    input: Record<string, unknown>,
  ) => { callContext: { source: string }; question: string } | undefined;
  compact: (text: string, scores: number[], mode: string, bm25?: number[]) => string | undefined;
  deduplicate: (text: string) => string | undefined;
  features: (text: string, query: string, tool: string) => number[][];
  lexical: (text: string, query: string) => number[];
};

const extPath = resolve(process.cwd(), '../agent/extensions/spotlight.ts');
const hasExtension = existsSync(extPath);
const extModule: SpotlightExtensionModule | undefined = hasExtension
  ? ((await import(pathToFileURL(extPath).href)) as SpotlightExtensionModule)
  : undefined;

describe('OMP spotlight extension compatibility', () => {
  it('loads cleanly and exports working lexical, features, compact, deduplicate, and buildCallContext', t => {
    if (!extModule) {
      t.diagnostic(`Optional sibling OMP extension not found at ${extPath}; skipping standalone check.`);
      return;
    }
    const { buildCallContext, compact, deduplicate, features, lexical } = extModule;

    const text = Array.from(
      { length: 120 },
      (_, i) => `row ${i}: ${i === 60 ? 'targetSymbolName' : 'repeated boilerplate filler line value'}`,
    ).join('\n');
    const lex = lexical(text, 'targetSymbolName');
    assert.equal(lex.length, 120);
    assert.ok(lex[60] > lex[10]);

    const feat = features(text, 'targetSymbolName', 'read');
    assert.equal(feat.length, 120);
    assert.equal(feat[0].length, 24);

    const comp = compact(text, lex, 'adaptive', lex);
    assert.ok(comp && comp.length < text.length);

    const dup = deduplicate(
      Array.from({ length: 30 }, () => 'this is a long repeated line for deduplication testing').join('\n'),
    );
    assert.ok(dup && dup.includes('[same as output line 1]'));

    const built = buildCallContext(
      [
        { message: { role: 'user', content: 'Fix targetSymbolName bug' } },
        { message: { role: 'assistant', content: [{ type: 'toolCall', name: 'bash', arguments: { command: 'npm test' } }] } },
      ],
      'read',
      { path: 'src/demo.ts', i: 'check targetSymbolName' },
    );
    assert.ok(built);
    assert.equal(built.callContext.source, 'read src/demo.ts');
    assert.match(built.question, /targetSymbolName/);
  });

  it('registers hooks and /spotlight command when OMP_SPOTLIGHT=1 and falls back cleanly when server is offline', async t => {
    if (!extModule) {
      t.diagnostic(`Optional sibling OMP extension not found at ${extPath}; skipping standalone check.`);
      return;
    }
    const spotlight = extModule.default;

    const prevFlag = process.env.OMP_SPOTLIGHT;
    const prevPolicy = process.env.OMP_SPOTLIGHT_POLICY;
    const prevUrl = process.env.SPOTLIGHT_URL;
    process.env.OMP_SPOTLIGHT = '1';
    process.env.OMP_SPOTLIGHT_POLICY = 'spotlight';
    process.env.SPOTLIGHT_URL = 'http://127.0.0.1:1/v1/spotlight';

    try {
      const handlers = new Map<string, (...args: any[]) => any>();
      const commands = new Map<string, { handler: (...args: any[]) => any }>();
      spotlight({
        on(name: string, fn: (...args: any[]) => any) {
          handlers.set(name, fn);
        },
        registerCommand(name: string, def: { handler: (...args: any[]) => any }) {
          commands.set(name, def);
        },
      });
      assert.ok(handlers.has('tool_result'));
      assert.ok(handlers.has('session_shutdown'));
      assert.ok(commands.has('spotlight'));

      // Verify /spotlight status command works offline.
      let notified = '';
      await commands.get('spotlight')!.handler('status', {
        ui: {
          notify(msg: string) {
            notified = msg;
          },
        },
      });
      assert.match(notified, /spotlight: on/);
      assert.match(notified, /server=offline/);

      // Verify tool_result falls back cleanly to local fold() when HTTP is unreachable.
      const lines = Array.from(
        { length: 120 },
        (_, i) => `const item_${i} = ${i === 70 ? '"offlineFallbackNeedle"' : `"routine-padding-value-${i}"`};`,
      );
      const text = lines.join('\n');
      const result = await handlers.get('tool_result')!(
        {
          toolName: 'read',
          isError: false,
          input: { path: 'src/big.ts' },
          content: [{ type: 'text', text }],
        },
        {
          sessionManager: {
            getBranch: () => [{ message: { role: 'user', content: 'find offlineFallbackNeedle' } }],
            getSessionId: () => 'ext-test-session',
          },
        },
      );
      assert.ok(result && result.content?.[0]?.text);
      assert.match(result.content[0].text, /\[Spotlight: read .*original\.txt for full output\]/);
      assert.match(result.content[0].text, /offlineFallbackNeedle/);

      await handlers.get('session_shutdown')!();
    } finally {
      if (prevFlag === undefined) delete process.env.OMP_SPOTLIGHT;
      else process.env.OMP_SPOTLIGHT = prevFlag;
      if (prevPolicy === undefined) delete process.env.OMP_SPOTLIGHT_POLICY;
      else process.env.OMP_SPOTLIGHT_POLICY = prevPolicy;
      if (prevUrl === undefined) delete process.env.SPOTLIGHT_URL;
      else process.env.SPOTLIGHT_URL = prevUrl;
    }
  });
});
