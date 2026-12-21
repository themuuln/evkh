import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatSessionEvalMarkdown, runSessionEvaluation } from '../src/bench/session-eval.ts';

describe('multi-turn session evaluation', () => {
  it('replays all 3 workflows with MCP schema overhead, 100% diagnostics/recovery, and early break-even', async () => {
    const report = await runSessionEvaluation();
    assert.equal(report.workflows.length, 3);
    assert.equal(report.mcpToolCount, 9);
    assert.ok(report.mcpSchemaTokensEst > 0);
    assert.equal(report.diagnosticsRetainedPct, 100);
    assert.equal(report.exactRecoveryPct, 100);

    for (const wf of report.workflows) {
      assert.equal(wf.diagnosticsRetainedPct, 100, `${wf.id} lost diagnostics`);
      assert.equal(wf.exactRecoveryPct, 100, `${wf.id} failed recovery`);
      assert.ok(wf.breakEvenTurn !== null && wf.breakEvenTurn <= 3, `${wf.id} breakEvenTurn=${wf.breakEvenTurn}`);
      assert.ok(wf.netSavingsPct > 0, `${wf.id} expected positive net savings`);
    }

    const md = formatSessionEvalMarkdown(report);
    assert.match(md, /evkh Multi-Turn Session Evaluation/);
    assert.match(md, /NOT live provider-billed API invoices/);
  });
});
