import { formatCompactCount, formatFoldReport } from './report.ts';
import { estimateTokens } from './tokenizer.ts';
import type { SnapshotStore } from './store.ts';
import type { ContentType, FoldResult } from './types.ts';

interface DiffOp {
  kind: 'equal' | 'add' | 'del';
  oldLine: number; // 1-based
  newLine: number; // 1-based
  text: string;
}

/**
 * Pure-TypeScript bounded unified diff generator between two text versions.
 * Strips shared prefix/suffix first, then runs LCS on the changed middle slice
 * (falling back to whole-hunk replacement when the middle slice is too large).
 */
export function computeUnifiedDiff(
  oldText: string,
  newText: string,
  label = 'file',
  contextLines = 3,
): string {
  const a = oldText.split('\n');
  const b = newText.split('\n');

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  if (aMid.length === 0 && bMid.length === 0) return '';

  const ops: DiffOp[] = [];
  for (let i = 0; i < prefix; i++) {
    ops.push({ kind: 'equal', oldLine: i + 1, newLine: i + 1, text: a[i] });
  }

  const maxDpCells = 400_000;
  if (aMid.length * bMid.length <= maxDpCells) {
    const n = aMid.length;
    const m = bMid.length;
    const dp = new Int32Array((n + 1) * (m + 1));
    const stride = m + 1;
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        if (aMid[i] === bMid[j]) dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
        else {
          const down = dp[(i + 1) * stride + j];
          const right = dp[i * stride + (j + 1)];
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (aMid[i] === bMid[j]) {
        ops.push({ kind: 'equal', oldLine: prefix + i + 1, newLine: prefix + j + 1, text: aMid[i] });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        ops.push({ kind: 'del', oldLine: prefix + i + 1, newLine: prefix + j + 1, text: aMid[i] });
        i++;
      } else {
        ops.push({ kind: 'add', oldLine: prefix + i + 1, newLine: prefix + j + 1, text: bMid[j] });
        j++;
      }
    }
    while (i < n) {
      ops.push({ kind: 'del', oldLine: prefix + i + 1, newLine: prefix + j + 1, text: aMid[i] });
      i++;
    }
    while (j < m) {
      ops.push({ kind: 'add', oldLine: prefix + i + 1, newLine: prefix + j + 1, text: bMid[j] });
      j++;
    }
  } else {
    for (let i = 0; i < aMid.length; i++) {
      ops.push({ kind: 'del', oldLine: prefix + i + 1, newLine: prefix + 1, text: aMid[i] });
    }
    for (let j = 0; j < bMid.length; j++) {
      ops.push({ kind: 'add', oldLine: prefix + 1, newLine: prefix + j + 1, text: bMid[j] });
    }
  }

  for (let s = 0; s < suffix; s++) {
    const oldIdx = a.length - suffix + s;
    const newIdx = b.length - suffix + s;
    ops.push({ kind: 'equal', oldLine: oldIdx + 1, newLine: newIdx + 1, text: a[oldIdx] });
  }

  // Group changed indices with contextLines padding into unified hunks.
  const changedIndices: number[] = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].kind !== 'equal') changedIndices.push(i);
  }
  if (!changedIndices.length) return '';

  const hunks: Array<{ start: number; end: number }> = [];
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    const last = hunks[hunks.length - 1];
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
    } else {
      hunks.push({ start, end });
    }
  }

  const lines: string[] = [`--- a/${label}`, `+++ b/${label}`];
  for (const hunk of hunks) {
    const slice = ops.slice(hunk.start, hunk.end + 1);
    const oldStart = slice[0].oldLine;
    const newStart = slice[0].newLine;
    let oldCount = 0;
    let newCount = 0;
    for (const op of slice) {
      if (op.kind === 'equal') {
        oldCount++;
        newCount++;
      } else if (op.kind === 'del') {
        oldCount++;
      } else {
        newCount++;
      }
    }
    lines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const op of slice) {
      if (op.kind === 'equal') lines.push(` ${op.text}`);
      else if (op.kind === 'del') lines.push(`-${op.text}`);
      else lines.push(`+${op.text}`);
    }
  }
  return lines.join('\n');
}

export function tryIncrementalRead(
  store: SnapshotStore,
  canonicalPath: string,
  relativePath: string,
  currentText: string,
  currentDigest: string,
  mtimeMs: number,
  contentType: ContentType,
): FoldResult | undefined {
  const prior = store.findLatestBySourcePath(canonicalPath, { tools: ['read'] });
  if (!prior) return undefined;

  const lineCount = currentText ? currentText.split('\n').length : 0;
  if (prior.meta.digest === currentDigest) {
    const origTok = estimateTokens(currentText);
    const provisional = `[evkh: unchanged since snapshot=${prior.meta.id} | ${formatCompactCount(currentText.length)}→999 chars (-99%, ~999 est. tok saved) | path=${relativePath} | lines=1-${lineCount} | digest=${currentDigest.slice(0, 12)}]`;
    const estOutChars = provisional.length;
    const estOutTok = estimateTokens(provisional);
    const estPct = currentText.length > 0 ? Math.round(((currentText.length - estOutChars) / currentText.length) * 100) : 0;
    const estSavedTok = Math.max(0, origTok - estOutTok);
    const msg = `[evkh: unchanged since snapshot=${prior.meta.id} | ${formatCompactCount(currentText.length)}→${formatCompactCount(estOutChars)} chars (-${estPct}%, ~${formatCompactCount(estSavedTok)} est. tok saved) | path=${relativePath} | lines=1-${lineCount} | digest=${currentDigest.slice(0, 12)}]`;
    if (msg.length >= currentText.length) return undefined;
    const outTok = estimateTokens(msg);
    const report = formatFoldReport({
      tool: 'read',
      originalChars: currentText.length,
      outputChars: msg.length,
      estimatedOriginalTokens: origTok,
      estimatedOutputTokens: outTok,
      cutLines: lineCount,
      snapshotId: prior.meta.id,
      sourcePath: relativePath,
      parser: 'incremental:unchanged',
      folded: true,
    });
    return {
      folded: true,
      output: msg,
      originalChars: currentText.length,
      outputChars: msg.length,
      originalLines: lineCount,
      outputLines: 1,
      estimatedOriginalTokens: origTok,
      estimatedOutputTokens: outTok,
      keptRanges: [],
      omittedRanges: lineCount ? [{ start: 1, end: lineCount }] : [],
      diagnosticsProtected: 0,
      partial: false,
      warnings: [],
      contentType,
      category: 'incremental',
      parser: 'incremental:unchanged',
      snapshotId: prior.meta.id,
      header: msg,
      report,
    };
  }

  const diff = computeUnifiedDiff(prior.text, currentText, relativePath, 3);
  if (!diff || diff.length >= currentText.length * 0.7) {
    return undefined;
  }

  const saved = store.save({
    text: currentText,
    contentType,
    tool: 'read',
    sourcePath: canonicalPath,
    sourceDigest: currentDigest,
    sourceMtimeMs: mtimeMs,
  });
  const origTok = estimateTokens(currentText);
  const provisionalHeader = `[evkh: diff (-99%, ~999 est. tok saved) vs prior snapshot=${prior.meta.id} | new snapshot=${saved.id} | expand 1-${lineCount}]`;
  const provisionalOutput = `${provisionalHeader}\n${diff}`;
  const estOutTok = estimateTokens(provisionalOutput);
  const estPct =
    currentText.length > 0
      ? Math.round(((currentText.length - provisionalOutput.length) / currentText.length) * 100)
      : 0;
  const estSavedTok = Math.max(0, origTok - estOutTok);
  const header = `[evkh: diff (-${estPct}%, ~${formatCompactCount(estSavedTok)} est. tok saved) vs prior snapshot=${prior.meta.id} | new snapshot=${saved.id} | expand 1-${lineCount}]`;
  const output = `${header}\n${diff}`;
  if (output.length >= currentText.length * 0.85) return undefined;

  const outLines = output.split('\n').length;
  const outTok = estimateTokens(output);
  const report = formatFoldReport({
    tool: 'read',
    originalChars: currentText.length,
    outputChars: output.length,
    estimatedOriginalTokens: origTok,
    estimatedOutputTokens: outTok,
    cutLines: Math.max(0, lineCount - outLines),
    snapshotId: saved.id,
    sourcePath: relativePath,
    parser: 'incremental:diff',
    folded: true,
  });

  return {
    folded: true,
    output,
    originalChars: currentText.length,
    outputChars: output.length,
    originalLines: lineCount,
    outputLines: outLines,
    estimatedOriginalTokens: origTok,
    estimatedOutputTokens: outTok,
    keptRanges: [],
    omittedRanges: [],
    diagnosticsProtected: 0,
    partial: true,
    warnings: ['Showing incremental unified diff against prior snapshot; expand snapshot for full file.'],
    contentType,
    category: 'incremental',
    parser: 'incremental:diff',
    snapshotId: saved.id,
    header,
    report,
  };
}
