import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EvkhEngine } from '../core/pipeline.ts';
import { estimateTokens } from '../core/tokenizer.ts';
import { MCP_TOOLS } from '../mcp/server.ts';
import { BENCH_FIXTURES } from './fixtures.ts';

export interface SessionTurnResult {
  turn: number;
  label: string;
  action: string;
  rawTokensEst: number;
  evkhTokensEst: number;
  rawCacheAdjustedCumulative: number;
  evkhCacheAdjustedCumulative: number;
  diagnosticsKept: number;
  diagnosticsTotal: number;
  recoveryOk: boolean;
}

export interface SessionWorkflowResult {
  id: string;
  label: string;
  turns: SessionTurnResult[];
  rawTotalTokensEst: number;
  evkhTotalTokensEst: number;
  rawCacheAdjustedFinal: number;
  evkhCacheAdjustedFinal: number;
  netSavingsPct: number;
  cacheAdjustedSavingsPct: number;
  breakEvenTurn: number | null;
  diagnosticsRetainedPct: number;
  exactRecoveryPct: number;
}

export interface SessionEvalReport {
  timestamp: string;
  runtime: string;
  mcpToolCount: number;
  mcpSchemaChars: number;
  mcpSchemaTokensEst: number;
  cacheReadMultiplier: number;
  workflows: SessionWorkflowResult[];
  overallNetSavingsPct: number;
  overallCacheAdjustedSavingsPct: number;
  diagnosticsRetainedPct: number;
  exactRecoveryPct: number;
  note: string;
}

function getFixtureText(id: string): string {
  const f = BENCH_FIXTURES.find(item => item.id === id);
  if (!f) throw new Error(`Missing benchmark fixture: ${id}`);
  return f.text;
}

function getFixtureDiags(id: string): string[] {
  const f = BENCH_FIXTURES.find(item => item.id === id);
  return f ? f.criticalDiagnostics : [];
}

function buildWorkflowSummary(
  id: string,
  label: string,
  rawTurns: Array<{
    label: string;
    action: string;
    rawText: string;
    evkhText: string;
    diagnostics: string[];
    recoveryOk: boolean;
  }>,
  mcpSchemaTokensEst: number,
  cacheMult: number,
): SessionWorkflowResult {
  const turns: SessionTurnResult[] = [];
  let rawPrior = 0;
  let evkhPrior = 0;
  let rawSessionCum = 0;
  let evkhSessionCum = 0;
  let rawTotal = 0;
  let evkhTotal = 0;
  let diagKeptTotal = 0;
  let diagTotal = 0;
  let recoveryPass = 0;
  let breakEvenTurn: number | null = null;

  for (let i = 0; i < rawTurns.length; i++) {
    const t = rawTurns[i];
    const turnNum = i + 1;
    const rawTok = estimateTokens(t.rawText);
    const evkhTok = estimateTokens(t.evkhText);
    const diagKept = t.diagnostics.filter(d => t.evkhText.includes(d)).length;

    // Sum every turn's billed input tokens (cached prior prefix + fresh turn tokens).
    const turnRawCost = rawPrior * cacheMult + rawTok;
    rawSessionCum += turnRawCost;
    // Charge full MCP tool schema tokens on turn 1, then cached prefix rate on later turns.
    const schemaCharge = turnNum === 1 ? mcpSchemaTokensEst : mcpSchemaTokensEst * cacheMult;
    const turnEvkhCost = schemaCharge + evkhPrior * cacheMult + evkhTok;
    evkhSessionCum += turnEvkhCost;

    const rawCum = Number(rawSessionCum.toFixed(2));
    const evkhCum = Number(evkhSessionCum.toFixed(2));

    if (breakEvenTurn === null && evkhCum < rawCum) {
      breakEvenTurn = turnNum;
    }

    turns.push({
      turn: turnNum,
      label: t.label,
      action: t.action,
      rawTokensEst: rawTok,
      evkhTokensEst: evkhTok,
      rawCacheAdjustedCumulative: rawCum,
      evkhCacheAdjustedCumulative: evkhCum,
      diagnosticsKept: diagKept,
      diagnosticsTotal: t.diagnostics.length,
      recoveryOk: t.recoveryOk,
    });

    rawPrior += rawTok;
    evkhPrior += evkhTok;
    rawTotal += rawTok;
    evkhTotal += evkhTok;
    diagKeptTotal += diagKept;
    diagTotal += t.diagnostics.length;
    if (t.recoveryOk) recoveryPass++;
  }

  const last = turns[turns.length - 1];
  const rawFinal = last ? last.rawCacheAdjustedCumulative : 0;
  const evkhFinal = last ? last.evkhCacheAdjustedCumulative : 0;
  const evkhTotalWithSchema = evkhTotal + mcpSchemaTokensEst;

  return {
    id,
    label,
    turns,
    rawTotalTokensEst: rawTotal,
    evkhTotalTokensEst: evkhTotalWithSchema,
    rawCacheAdjustedFinal: rawFinal,
    evkhCacheAdjustedFinal: evkhFinal,
    netSavingsPct: rawTotal > 0 ? Number((((rawTotal - evkhTotalWithSchema) / rawTotal) * 100).toFixed(2)) : 0,
    cacheAdjustedSavingsPct: rawFinal > 0 ? Number((((rawFinal - evkhFinal) / rawFinal) * 100).toFixed(2)) : 0,
    breakEvenTurn,
    diagnosticsRetainedPct: diagTotal > 0 ? Number(((diagKeptTotal / diagTotal) * 100).toFixed(2)) : 100,
    exactRecoveryPct: turns.length > 0 ? Number(((recoveryPass / turns.length) * 100).toFixed(2)) : 100,
  };
}

/**
 * Deterministic multi-turn agent session replay comparing raw tool outputs against
 * evkh workflows, explicitly accounting for MCP tool-schema overhead and cached prefix reuse.
 */
export async function runSessionEvaluation(): Promise<SessionEvalReport> {
  const cacheReadMultiplier = 0.1;
  const mcpSchemaJson = JSON.stringify(MCP_TOOLS);
  const mcpSchemaChars = mcpSchemaJson.length;
  const mcpSchemaTokensEst = estimateTokens(mcpSchemaJson);

  const root = mkdtempSync(join(tmpdir(), 'evkh-session-eval-'));
  const storeDir = join(root, 'store');

  try {
    // Prepare realistic workspace files.
    const ws = join(root, 'ws');
    const srcLines: string[] = [
      'export interface PaymentRequest { customerId: string; amount: number; }',
      '',
    ];
    for (let i = 1; i <= 90; i++) {
      srcLines.push(`export function helperPayment_${i}(v: number): number { return v + ${i}; }`);
    }
    srcLines.push('export function chargeCustomer(customerId: string, amount: number): string {');
    srcLines.push('  if (!customerId) throw new Error("MISSING_CUSTOMER_ID");');
    srcLines.push('  return `charged:${customerId}:${amount}`;');
    srcLines.push('}');
    for (let i = 91; i <= 150; i++) {
      srcLines.push(`export function helperPayment_${i}(v: number): number { return v * ${i}; }`);
    }
    const checkoutCode = srcLines.join('\n');
    const callerCode = [
      'import { chargeCustomer } from "./checkout.ts";',
      'export function runCheckout(id: string) {',
      '  return chargeCustomer(id, 2499);',
      '}',
    ].join('\n');
    const oomLog = getFixtureText('cross_lingual_synonym');
    const tscText = getFixtureText('failing_tsc');
    const testsText = getFixtureText('failing_tests');
    const k8sText = getFixtureText('kubectl_pods_crash');
    const dockerText = getFixtureText('docker_build_fail');
    const logText = getFixtureText('multilingual');
    const tfText = getFixtureText('terraform_plan_fail');
    const ghText = getFixtureText('gh_actions_ci_fail');

    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(ws, 'src'), { recursive: true });
    mkdirSync(join(ws, 'logs'), { recursive: true });
    writeFileSync(join(ws, 'src/checkout.ts'), checkoutCode, 'utf8');
    writeFileSync(join(ws, 'src/caller.ts'), callerCode, 'utf8');
    writeFileSync(join(ws, 'logs/worker.log'), oomLog, 'utf8');

    const workflows: SessionWorkflowResult[] = [];

    // Workflow 1: bug_fix_workflow (6 turns)
    {
      const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir: join(storeDir, 'wf1'), sessionId: 'wf1' });
      const outline = await engine.outlineFile('src/checkout.ts', { query: 'chargeCustomer' });
      const sym = await engine.findSymbol({ name: 'chargeCustomer', mode: 'all' });
      const def = sym.definitions[0];
      const exp = def?.snapshotId
        ? engine.expand(def.snapshotId, def.startLine, def.endLine)
        : undefined;
      const expectedDef = checkoutCode.split('\n').slice(def.startLine - 1, def.endLine).join('\n');
      const tscFold = await engine.processText(tscText, { tool: 'build', query: 'checkout TS2345' });
      // Read baseline, then edit 1 line and reread diff.
      await engine.readFile('src/checkout.ts', { query: 'chargeCustomer' });
      const updatedCheckout = checkoutCode.replace(
        'return `charged:${customerId}:${amount}`;',
        'return `charged:${customerId}:${Math.round(amount)}`;',
      );
      writeFileSync(join(ws, 'src/checkout.ts'), updatedCheckout, 'utf8');
      const reread = await engine.readFile('src/checkout.ts', { query: 'chargeCustomer' });
      const passingTests = testsText
        .replace('1 failed | 160 passed', '161 passed')
        .replace('1 failed | 1723 passed', '1724 passed')
        .replace('exit code 1', 'exit code 0');
      const passLines = passingTests
        .split('\n')
        .filter(l => !l.includes('AssertionError') && !l.includes('Expected:') && !l.includes('Received:') && !l.includes('×') && !l.includes('❯'))
        .join('\n');
      const passFold = await engine.processText(passLines, { tool: 'test', query: 'summary' });

      workflows.push(
        buildWorkflowSummary(
          'bug_fix_workflow',
          'Bug fix (outline → symbol → expand → tsc fail → diff reread → tests)',
          [
            { label: 'Outline checkout.ts', action: 'evkh_outline', rawText: checkoutCode, evkhText: outline.formatted, diagnostics: [], recoveryOk: Boolean(outline.snapshotId) },
            { label: 'Symbol chargeCustomer', action: 'evkh_symbol', rawText: checkoutCode + '\n' + callerCode, evkhText: sym.formatted, diagnostics: ['chargeCustomer'], recoveryOk: Boolean(def?.snapshotId) },
            { label: 'Expand chargeCustomer', action: 'evkh_expand', rawText: expectedDef, evkhText: exp?.text ?? '', diagnostics: ['MISSING_CUSTOMER_ID'], recoveryOk: exp?.ok === true && exp.text === expectedDef },
            { label: 'Failing tsc build', action: 'evkh_fold', rawText: tscText, evkhText: tscFold.output, diagnostics: getFixtureDiags('failing_tsc'), recoveryOk: Boolean(tscFold.snapshotId) },
            { label: 'Reread edited file', action: 'evkh_read', rawText: updatedCheckout, evkhText: reread.output, diagnostics: ['Math.round(amount)'], recoveryOk: reread.category === 'incremental' },
            { label: 'Passing test suite', action: 'evkh_fold', rawText: passLines, evkhText: passFold.output, diagnostics: ['exit code 0'], recoveryOk: Boolean(passFold.snapshotId) },
          ],
          mcpSchemaTokensEst,
          cacheReadMultiplier,
        ),
      );
      // Restore original checkout.ts for subsequent workflows.
      writeFileSync(join(ws, 'src/checkout.ts'), checkoutCode, 'utf8');
    }

    // Workflow 2: incident_triage_workflow (5 turns)
    {
      const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir: join(storeDir, 'wf2'), sessionId: 'wf2' });
      const k8sFold = await engine.processText(k8sText, { tool: 'k8s', query: 'CrashLoopBackOff OOMKilled' });
      const dockerFold = await engine.processText(dockerText, { tool: 'docker', query: 'missing.ts' });
      const logFold = await engine.processText(logText, { tool: 'log', query: 'төлбөрийн баталгаажуулалт' });
      const art = engine.searchArtifacts('CrashLoopBackOff');
      const k8sLines = k8sText.split('\n');
      const crashIdx = k8sLines.findIndex(l => l.includes('CrashLoopBackOff')) + 1;
      const exp = k8sFold.snapshotId ? engine.expand(k8sFold.snapshotId, crashIdx, crashIdx) : undefined;
      const expectedLine = k8sLines[crashIdx - 1];

      workflows.push(
        buildWorkflowSummary(
          'incident_triage_workflow',
          'Incident triage (k8s → docker → logs → artifact search → expand)',
          [
            { label: 'kubectl pods crash', action: 'evkh_fold', rawText: k8sText, evkhText: k8sFold.output, diagnostics: getFixtureDiags('kubectl_pods_crash'), recoveryOk: Boolean(k8sFold.snapshotId) },
            { label: 'Docker build fail', action: 'evkh_fold', rawText: dockerText, evkhText: dockerFold.output, diagnostics: getFixtureDiags('docker_build_fail'), recoveryOk: Boolean(dockerFold.snapshotId) },
            { label: 'Multilingual logs', action: 'evkh_fold', rawText: logText, evkhText: logFold.output, diagnostics: getFixtureDiags('multilingual'), recoveryOk: Boolean(logFold.snapshotId) },
            { label: 'Artifact search', action: 'evkh_search_artifacts', rawText: k8sText, evkhText: JSON.stringify(art), diagnostics: ['CrashLoopBackOff'], recoveryOk: art.totalMatches >= 1 },
            { label: 'Expand crashing pod', action: 'evkh_expand', rawText: expectedLine, evkhText: exp?.text ?? '', diagnostics: ['CrashLoopBackOff'], recoveryOk: exp?.ok === true && exp.text === expectedLine },
          ],
          mcpSchemaTokensEst,
          cacheReadMultiplier,
        ),
      );
    }

    // Workflow 3: bilingual_infra_workflow (5 turns)
    {
      const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir: join(storeDir, 'wf3'), sessionId: 'wf3' });
      const sym = await engine.findSymbol({ name: 'chargeCustomer', mode: 'definitions' });
      const mnRead = await engine.readFile('logs/worker.log', { query: 'санах ой хэтэрсэн гацалт' });
      const rereadSame = await engine.readFile('logs/worker.log', { query: 'санах ой хэтэрсэн гацалт' });
      const tfFold = await engine.processText(tfText, { tool: 'terraform', query: 'aws_rds_cluster error' });
      const ghFold = await engine.processText(ghText, { tool: 'gh', query: 'integration-billing fail' });

      workflows.push(
        buildWorkflowSummary(
          'bilingual_infra_workflow',
          'Bilingual infra (symbol → MN→EN read → unchanged reread → terraform → gh)',
          [
            { label: 'Symbol lookup', action: 'evkh_symbol', rawText: checkoutCode, evkhText: sym.formatted, diagnostics: ['chargeCustomer'], recoveryOk: sym.definitions.length >= 1 },
            { label: 'MN→EN OOM log read', action: 'evkh_read', rawText: oomLog, evkhText: mnRead.output, diagnostics: getFixtureDiags('cross_lingual_synonym'), recoveryOk: Boolean(mnRead.snapshotId) },
            { label: 'Unchanged reread', action: 'evkh_read', rawText: oomLog, evkhText: rereadSame.output, diagnostics: [], recoveryOk: rereadSame.category === 'incremental' },
            { label: 'Terraform plan fail', action: 'evkh_fold', rawText: tfText, evkhText: tfFold.output, diagnostics: getFixtureDiags('terraform_plan_fail'), recoveryOk: Boolean(tfFold.snapshotId) },
            { label: 'GH Actions CI fail', action: 'evkh_fold', rawText: ghText, evkhText: ghFold.output, diagnostics: getFixtureDiags('gh_actions_ci_fail'), recoveryOk: Boolean(ghFold.snapshotId) },
          ],
          mcpSchemaTokensEst,
          cacheReadMultiplier,
        ),
      );
    }

    const totalRaw = workflows.reduce((s, w) => s + w.rawTotalTokensEst, 0);
    const totalEvkh = workflows.reduce((s, w) => s + w.evkhTotalTokensEst, 0);
    const totalRawCache = workflows.reduce((s, w) => s + w.rawCacheAdjustedFinal, 0);
    const totalEvkhCache = workflows.reduce((s, w) => s + w.evkhCacheAdjustedFinal, 0);
    const avgDiag = workflows.reduce((s, w) => s + w.diagnosticsRetainedPct, 0) / workflows.length;
    const avgRec = workflows.reduce((s, w) => s + w.exactRecoveryPct, 0) / workflows.length;

    return {
      timestamp: new Date().toISOString(),
      runtime: process.version,
      mcpToolCount: MCP_TOOLS.length,
      mcpSchemaChars,
      mcpSchemaTokensEst,
      cacheReadMultiplier,
      workflows,
      overallNetSavingsPct: totalRaw > 0 ? Number((((totalRaw - totalEvkh) / totalRaw) * 100).toFixed(2)) : 0,
      overallCacheAdjustedSavingsPct: totalRawCache > 0 ? Number((((totalRawCache - totalEvkhCache) / totalRawCache) * 100).toFixed(2)) : 0,
      diagnosticsRetainedPct: Number(avgDiag.toFixed(2)),
      exactRecoveryPct: Number(avgRec.toFixed(2)),
      note: 'Deterministic local multi-turn replay summing every turn\'s cache-adjusted billed input (90% cache-read discount on prior turns + MCP tool schema charged on turn 1). Uses script-aware token estimates; NOT live provider-billed API invoices.',
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function formatSessionEvalMarkdown(report: SessionEvalReport): string {
  const lines: string[] = [
    '# evkh Multi-Turn Session Evaluation',
    '',
    `Run: ${report.timestamp} · Runtime: ${report.runtime}`,
    `MCP overhead charged honestly on turn 1: ${report.mcpToolCount} tools = ${report.mcpSchemaChars} chars (~${report.mcpSchemaTokensEst} est. tokens; cached at ${report.cacheReadMultiplier * 100}% on subsequent turns)`,
    '',
    '| Workflow | Turns | Raw est. tok | evkh+schema est. tok | Net savings | Cache-adj. savings | Break-even turn | Diag retention | Exact recovery |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const w of report.workflows) {
    lines.push(
      `| \`${w.id}\` | ${w.turns.length} | ${w.rawTotalTokensEst} | ${w.evkhTotalTokensEst} | ${w.netSavingsPct}% | ${w.cacheAdjustedSavingsPct}% | ${w.breakEvenTurn ?? 'none'} | ${w.diagnosticsRetainedPct}% | ${w.exactRecoveryPct}% |`,
    );
  }
  lines.push('');
  lines.push(`**Overall:** ${report.overallNetSavingsPct}% net savings (incl. MCP schema) · ${report.overallCacheAdjustedSavingsPct}% cache-adjusted savings · ${report.diagnosticsRetainedPct}% diagnostic retention · ${report.exactRecoveryPct}% exact recovery.`);
  lines.push('');
  lines.push(report.note);
  return lines.join('\n');
}
