export type FoldMode = 'conservative' | 'balanced' | 'aggressive';
export type ThinkingLevel = 'low' | 'med' | 'high' | 'max';

export type ContentType =
  | 'diff'
  | 'test'
  | 'build'
  | 'git'
  | 'pkg'
  | 'docker'
  | 'k8s'
  | 'terraform'
  | 'gh'
  | 'sql'
  | 'cloud'
  | 'json'
  | 'log'
  | 'grep'
  | 'find'
  | 'markdown'
  | 'code'
  | 'text';

export type AccountingCategory =
  | 'scored'
  | 'deterministic'
  | 'lexical'
  | 'incremental'
  | 'unranked_bypass'
  | 'held_out'
  | 'failed_bypass';

export type BypassReason =
  | 'short_input'
  | 'already_folded'
  | 'no_signal'
  | 'insufficient_savings'
  | 'holdout'
  | 'full_requested'
  | 'non_bash_error'
  | 'internal_error'
  | 'concurrency_limit'
  | 'secret_content'
  | 'invalid_input'
  | 'binary_file';

export interface LineRange {
  /** 1-based inclusive start line */
  start: number;
  /** 1-based inclusive end line */
  end: number;
}

export interface FoldOptions {
  query?: string;
  tool?: string;
  mode?: FoldMode;
  /** Target fraction of original character length (0.15 to 0.90) */
  budget?: number;
  /** Optional aligned semantic scores (one finite number per line) */
  semantic?: number[];
  /** Lock lines 0..stablePrefixLines-1 untouched to preserve prompt-cache prefixes */
  stablePrefixLines?: number;
  /** Mark output as a filtered/non-exhaustive search view */
  nonExhaustive?: boolean;
  /** Original command exit code, if known */
  exitCode?: number;
  /** Source path or label for diagnostics */
  sourcePath?: string;
  /** Force preservation of specific 0-based line indices */
  forceKeepLines?: Set<number>;
  /** Override minimum byte/line thresholds inside foldDetailed */
  minChars?: number;
  minLines?: number;
  /** Savings ratio cutoff (folded must be strictly shorter than original * maxOutputRatio) */
  maxOutputRatio?: number;
  /** Enable zero-dependency bilingual synonym/concept expansion (default: true) */
  expandSynonyms?: boolean;
}

export type LineKeepReason = 'cut' | 'score' | 'structure' | 'context';

export interface FoldTraceCounts {
  score: number;
  structure: number;
  context: number;
  cut: number;
}

export interface FoldTraceDraft {
  budgetTargetChars: number;
  budgetUsedChars: number;
  cutoff: number;
  counts: FoldTraceCounts;
  /** 1 char per original line: '0'=cut, '1'=score, '2'=structure, '3'=context */
  reasons: string;
  /** Quantized 0..100 integers aligned with original lines (omitted when >25,000 lines) */
  scores?: number[];
}

export interface FoldTrace extends FoldTraceDraft {
  version: 1;
  snapshotId: string;
  tool: string;
  category: AccountingCategory;
  parser?: string;
  sourcePath?: string;
  query?: string;
  originalChars: number;
  outputChars: number;
  estimatedOriginalTokens: number;
  estimatedOutputTokens: number;
  originalLines: number;
  outputLines: number;
  foldedOutput: string;
  createdAt: number;
}

export interface FoldResult {
  folded: boolean;
  output: string;
  originalChars: number;
  outputChars: number;
  originalLines: number;
  outputLines: number;
  estimatedOriginalTokens: number;
  estimatedOutputTokens: number;
  keptRanges: LineRange[];
  omittedRanges: LineRange[];
  diagnosticsProtected: number;
  partial: boolean;
  warnings: string[];
  contentType: ContentType;
  category: AccountingCategory;
  bypassReason?: BypassReason;
  parser?: string;
  snapshotId?: string;
  header?: string;
  report?: string;
  trace?: FoldTraceDraft;
}

export interface SnapshotMeta {
  id: string;
  workspaceId: string;
  sessionId: string;
  digest: string;
  sourcePath?: string;
  sourceDigest?: string;
  sourceMtimeMs?: number;
  tool?: string;
  contentType: ContentType;
  lineCount: number;
  byteLength: number;
  createdAt: number;
  lastAccessedAt: number;
  expiresAt: number;
}

export type ExpandStatus =
  | 'ok'
  | 'not_found'
  | 'expired'
  | 'forbidden'
  | 'corrupted'
  | 'invalid_range'
  | 'stale_rejected';

export interface ExpandResult {
  ok: boolean;
  status: ExpandStatus;
  snapshotId: string;
  sourcePath?: string;
  startLine?: number;
  endLine?: number;
  totalLines?: number;
  text?: string;
  digest?: string;
  stale?: boolean;
  currentDigest?: string;
  warnings?: string[];
  error?: string;
}

export interface ArtifactSearchHit {
  snapshotId: string;
  sourcePath?: string;
  line: number;
  snippet: string;
  score: number;
  stale: boolean;
}

export interface ArtifactSearchResult {
  query: string;
  hits: ArtifactSearchHit[];
  totalMatches: number;
  truncated: boolean;
  snapshotsSearched: number;
  warnings: string[];
}

export interface AccountingEvent {
  timestamp: number;
  workspaceId: string;
  sessionId: string;
  category: AccountingCategory;
  contentType: ContentType;
  tool: string;
  originalChars: number;
  outputChars: number;
  estimatedOriginalTokens: number;
  estimatedOutputTokens: number;
  hypotheticalSavedChars: number;
  hypotheticalSavedTokens: number;
  latencyMs: number;
  cpuMs: number;
  rssBytes: number;
  bypassReason?: BypassReason;
  fallback?: boolean;
  error?: string;
  snapshotId?: string;
  exitCode?: number;
  sourcePath?: string;
  cutLines?: number;
}

export interface RecoveryEvent {
  timestamp: number;
  workspaceId: string;
  sessionId: string;
  snapshotId: string;
  recoveredChars: number;
  estimatedRecoveredTokens: number;
  stale: boolean;
}

export interface CategoryStats {
  count: number;
  originalChars: number;
  outputChars: number;
  savedChars: number;
  estimatedOriginalTokens: number;
  estimatedOutputTokens: number;
  estimatedSavedTokens: number;
}

export interface SavingsTier {
  name: string;
  minTokens: number;
  nextName?: string;
  nextTokens?: number;
  progressPct: number;
}

export interface LifetimeSummary {
  totalCalls: number;
  totalFolds: number;
  workspacesCount: number;
  sessionsCount: number;
  netSavedTokens: number;
  grossSavedTokens: number;
  recoveredTokens: number;
  netSavedChars: number;
  totalLinesCut: number;
  netReductionPct: number;
  activeDays: number;
  firstEventAt?: number;
  lastEventAt?: number;
  avgDailyTokens: number;
  projectedAnnualTokens: number;
  tier: SavingsTier;
}

export interface AccountingSummary {
  totalCalls: number;
  byCategory: Record<AccountingCategory, CategoryStats>;
  actual: {
    originalChars: number;
    outputChars: number;
    grossSavedChars: number;
    recoveredChars: number;
    netSavedChars: number;
    estimatedGrossSavedTokens: number;
    estimatedRecoveredTokens: number;
    estimatedNetSavedTokens: number;
    reductionPct: number;
    netReductionPct: number;
  };
  hypothetical: {
    savedChars: number;
    estimatedSavedTokens: number;
    holdoutCalls: number;
  };
  recovery: {
    requests: number;
    staleHits: number;
    recoveryRate: number;
  };
  reliability: {
    fallbacks: number;
    errors: number;
  };
  performance: {
    p50Ms: number;
    p95Ms: number;
    maxMs: number;
    avgCpuMs: number;
    totalCpuMs: number;
    peakRssBytes: number;
  };
  note: string;
}

export interface EvkhCallContext {
  task: string;
  said?: string;
  intent?: string;
  commands?: string[];
  source?: string;
}

export interface EvkhHealth {
  ok: boolean;
  backend: string;
  model: string;
  requests: number;
  p50_ms: number | null;
  p95_ms?: number | null;
  rss_bytes?: number;
  cache_entries?: number;
  uptime_s?: number;
}

export interface EvkhHttpClient {
  readonly url: string;
  health(): Promise<EvkhHealth | undefined>;
  rank(
    items: string[],
    context: EvkhCallContext,
    thinking?: ThinkingLevel,
  ): Promise<{ scores: number[]; backend?: string; model?: string; cached?: boolean; ms?: number } | undefined>;
  close(): void;
}

/** @deprecated Use EvkhCallContext */
export type SpotlightCallContext = EvkhCallContext;
/** @deprecated Use EvkhHealth */
export type SpotlightHealth = EvkhHealth;
/** @deprecated Use EvkhHttpClient */
export type SpotlightHttpClient = EvkhHttpClient;

export interface PipelineOptions {
  workspaceRoots?: string[];
  sessionId?: string;
  storeDir?: string;
  ledgerPath?: string;
  persistLedger?: boolean;
  mode?: FoldMode;
  scorerMode?: 'lexical' | 'hybrid';
  scorerUrl?: string;
  maxNeuralConcurrency?: number;
  maxPipelineConcurrency?: number;
  neuralTimeoutMs?: number;
  neuralThresholdLines?: number;
  ttlMs?: number;
  maxStoreEntries?: number;
  maxStoreBytes?: number;
  maxFileBytes?: number;
  holdoutRate?: number;
  shadow?: boolean;
  allowSecretCaching?: boolean;
  minShortBypassChars?: number;
  minShortBypassLines?: number;
  incremental?: boolean;
  fetchImpl?: typeof fetch;
  scorerFn?: (items: string[], questions: string[], source?: string) => Promise<number[][] | undefined>;
}

export interface ProcessTextOptions extends FoldOptions {
  isError?: boolean;
  full?: boolean;
  allowCache?: boolean;
}

export interface ReadFileOptions {
  query?: string;
  mode?: FoldMode;
  budget?: number;
  full?: boolean;
  stablePrefixLines?: number;
  incremental?: boolean;
}

export interface SearchWorkspaceOptions {
  pattern: string;
  query?: string;
  path?: string;
  glob?: string;
  regex?: boolean;
  caseSensitive?: boolean;
  maxMatches?: number;
  contextLines?: number;
  mode?: FoldMode;
  budget?: number;
}
