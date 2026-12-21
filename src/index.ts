export { EVKH_VERSION, SPOTLIGHT_VERSION } from './version.ts';
export * from './core/types.ts';
export { splitWords, rawTokens, estimateTokens, buildQueryTerms } from './core/tokenizer.ts';
export { Semaphore, SemaphoreLimitError, LruCache, measureExecution, percentile } from './core/limits.ts';
export { fold, foldDetailed, buildProtectedMask, renderFromKeepMask, mergeRanges, isAlreadyFoldedText } from './core/fold.ts';
export { classifyContent } from './core/router.ts';
export { parseDeterministic } from './core/parsers.ts';
export { scoreLinesLexical, shortlistForNeural, HybridScorer } from './core/scorer.ts';
export {
  WorkspaceSecurityError,
  DEFAULT_EXCLUDED_DIRS,
  resolveWorkspaceRoots,
  resolveSafeWorkspacePath,
  isWithinRoot,
  isSecretPath,
  detectSecretContent,
  isBinaryBuffer,
} from './core/security.ts';
export { SnapshotStore, sha256Hex } from './core/store.ts';
export { computeUnifiedDiff, tryIncrementalRead } from './core/incremental.ts';
export { searchArtifacts } from './core/artifacts.ts';
export { AccountingLedger, loadLifetimeSummary } from './core/accounting.ts';
export {
  DEFAULT_PRICE_PER_MTOK,
  SAVINGS_TIERS,
  MILESTONE_TOKENS,
  formatCompactCount,
  formatExactNumber,
  formatPagesSkipped,
  resolveSavingsTier,
  estimateCompoundedImpact,
  formatTrophyCardText,
  resolvePricePerMtok,
  formatEstUsd,
  formatSavingsBar,
  formatContextWindowsSaved,
  findCrossedMilestone,
  countOmittedLines,
  formatFoldReport,
  formatSessionStatusLine,
  formatLiveEventRow,
} from './core/report.ts';
export {
  shouldUseColor,
  renderWatchBanner,
  renderWatchEvent,
  renderRecoveryEvent,
  renderMilestoneBanner,
  renderStatsReceipt,
} from './core/terminal-ui.ts';
export { EvkhEngine, SpotlightEngine } from './core/pipeline.ts';
export { EvkhMcpServer, SpotlightMcpServer, MCP_TOOLS, serveMcpStdio } from './mcp/server.ts';
export {
  isLoopbackHost,
  handleHttpRequest,
  createEvkhHttpServer,
  createSpotlightHttpServer,
  createHttpState,
} from './server/http.ts';
export { detectHarnesses } from './adapters/detect.ts';
export { extractOutline, formatOutline, detectOutlineLanguage } from './core/outline.ts';
export { expandSemanticTerms, CONCEPT_CLUSTERS } from './core/semantic-lite.ts';
export { lookupWorkspaceSymbols, formatSymbolLookup } from './core/symbols.ts';
export { ArtifactIndex } from './core/index-store.ts';
export {
  processClaudeCodeHook,
  processAntigravityHook,
  processCodexHook,
  processClaudeCodePreHook,
  processAntigravityPreHook,
} from './adapters/hooks.ts';
export { verifyTranscript } from './adapters/transcript.ts';
export { runExternalComparison } from './bench/external.ts';
export { installHarness, uninstallHarness, runDoctor } from './adapters/installer.ts';
export { BENCH_FIXTURES } from './bench/fixtures.ts';
export { runBenchmarkSuite, formatBenchmarkMarkdown } from './bench/suite.ts';
export { runSessionEvaluation, formatSessionEvalMarkdown } from './bench/session-eval.ts';
export { renderDashboardText, renderDashboardHtml } from './dashboard/render.ts';
export { createDashboardHandler, createDashboardServer } from './dashboard/server.ts';
