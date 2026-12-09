/** Types shared by resolvers and the frontend. No runtime code. */

export type StatusName = 'VERIFIED' | 'STALE' | 'UNVERIFIED';
export type PairStateName = 'VALID' | 'STALE' | 'FAILED' | 'NO_RUN';
export type RoleName = 'REQ' | 'RC' | 'TC' | 'CR';
export type SafetyClassName = 'A' | 'B' | 'C';

/** Resolver results are wrapped so the frontend can show a specific message instead of a generic failure. */
export type ResolverResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: 'forbidden' | 'not-ready' | 'invalid' | 'error'; message: string };

// ---------------------------------------------------------------------------
// Evidence shown next to a status
// ---------------------------------------------------------------------------

export interface CommitView {
  repo: string;
  commitSha: string;
  subject: string;
  author: string;
  committedAt: number;
  /** Changed paths that matter for the finding, capped. */
  paths: string[];
  totalPaths: number;
}

export interface RunView {
  testCaseKey: string;
  result: 'passed' | 'failed' | 'skipped';
  repo: string;
  commitSha: string;
  executedAt: number;
  runId: string;
  source: string;
}

export interface WaiverView {
  rationale: string;
  acceptedBy: string;
  acceptedAt: number;
}

/** One cause, possibly shared by several test cases. See `groupFindings` in present.ts. */
export interface FindingView {
  ruleId: string;
  /** Short name of the rule, for example "Code changed after test". */
  ruleName: string;
  severity: 'blocker' | 'warning';
  blocking: boolean;
  waiver: WaiverView | null;
  /** One short sentence. File names are not repeated here: they are on the commit cards. */
  explanation: string;
  /** Test cases the cause affects. Empty when the sentence already names them. */
  testCaseKeys: string[];
  /** An extra line, for example when this cause also leaves a risk control without valid evidence. */
  note: string | null;
  commits: CommitView[];
  run: RunView | null;
}

export interface TestCaseView {
  key: string;
  summary: string;
  state: PairStateName;
  latest: RunView | null;
}

export interface ItemView {
  key: string;
  summary: string;
  role: 'REQ' | 'RC';
  safetyClass: SafetyClassName;
  status: StatusName;
  /** A sentence that explains a verified status. */
  reason: string;
  /** A few words for tables and banners: "Current", or the most important cause. */
  headline: string;
  blocking: boolean;
  findings: FindingView[];
  testCases: TestCaseView[];
}

// ---------------------------------------------------------------------------
// Work item panel
// ---------------------------------------------------------------------------

export interface ScopeRuleView {
  pattern: string;
  mode: 'include' | 'exclude';
  repo: string | null;
}

export interface ReverificationView {
  issueKey: string;
  requestedBy: string;
  requestedAt: number;
}

export type PanelView =
  | { state: 'not-ready' }
  | { state: 'untracked' }
  | {
      state: 'supporting';
      role: 'TC' | 'CR';
      /** For a test case: what it verifies and the status of each. */
      verifies: Array<{ key: string; summary: string; status: StatusName | null }>;
    }
  | {
      state: 'tracked';
      item: ItemView;
      scope: { inferred: Array<{ repo: string; path: string }>; inferredTotal: number; rules: ScopeRuleView[] };
      reverification: ReverificationView | null;
      /** True when the viewer may record decisions for this work item. */
      canAct: boolean;
    };

// ---------------------------------------------------------------------------
// Release readiness
// ---------------------------------------------------------------------------

export interface ReadinessView {
  schemaReady: boolean;
  projectKey: string;
  items: ItemView[];
  /** True when the project has more tracked items than one page can show. */
  truncated: boolean;
  totalItems: number;
  untracedCommits: Array<CommitView & { explanation: string }>;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export interface IngestOutcomeView {
  at: number;
  type: string;
  detail: string;
  stats?: {
    received: number;
    stored: number;
    unmatched: number;
    untraced: number;
    verified: number;
    stale: number;
    unverified: number;
  };
}

export interface LedgerCounts {
  requirements: number;
  riskControls: number;
  testCases: number;
  changeRequests: number;
  commits: number;
  testRuns: number;
  openFindings: number;
  blockingFindings: number;
}

export interface RepositoryView {
  repo: string;
  commits: number;
  testRuns: number;
  lastCommitAt: number | null;
}

export interface IngestionView {
  /** False while the app database is still being prepared after installation or upgrade. */
  schemaReady: boolean;
  /** Repositories that sent data, with what is stored for each. */
  repositories: RepositoryView[];
  webTriggerUrl: string;
  token: { hint: string; createdAt: number; createdBy: string } | null;
  lastAccepted: IngestOutcomeView | null;
  lastRejected: IngestOutcomeView | null;
  counts: LedgerCounts | null;
}

export interface CreatedToken {
  /** Shown once. The app keeps only a hash. */
  token: string;
  hint: string;
}

export const DEMO_STEPS = ['prepare', 'items', 'links', 'projection', 'history', 'evidence', 'release'] as const;
export type DemoStep = (typeof DEMO_STEPS)[number];

export interface DemoView {
  schemaReady: boolean;
  /** `loading` means a load was started and has steps left; calling "continue" resumes it. */
  phase: 'empty' | 'loading' | 'ready';
  completedSteps: DemoStep[];
  projectKey: string | null;
  projectName: string | null;
  /** True when custom work types could not be created and labels are used instead. */
  usesLabels: boolean;
  /** Work items the demo story is about. */
  keyRiskControl: string | null;
  keyRequirement: string | null;
  /** The demo release work item, checked by the workflow validator. */
  releaseKey: string | null;
  /** Whether the release check could be added to the demo workflow automatically. */
  releaseCheck: { connected: true; workflowName: string } | { connected: false; reason: string } | null;
  counts: { verified: number; stale: number; unverified: number; blocking: number } | null;
  lastAction: { at: number; kind: 'loaded' | 'code-change' | 'test-rerun' | 'reset'; title: string; detail: string } | null;
}

// ---------------------------------------------------------------------------
// Rules (work type mapping, severity, safety classes)
// ---------------------------------------------------------------------------

export const RULE_IDS_ORDERED = [
  'R1_STALE_VERIFICATION',
  'R2_REQUIREMENT_DRIFT',
  'R3_UNVERIFIED_RISK_CONTROL',
  'R4_MISSING_VERIFICATION',
  'R5_UNTRACED_CHANGE',
  'R6_FAILED_VERIFICATION',
] as const;
export type RuleIdName = (typeof RULE_IDS_ORDERED)[number];
export type SeverityName = 'blocker' | 'warning';

export interface RulesSettings {
  issueTypeIds: Record<RoleName, string[]>;
  labels: Record<RoleName, string[]>;
  verifyLinkTypeIds: string[];
  severityTable: Record<SafetyClassName, Record<RuleIdName, SeverityName>>;
  defaultSafetyClass: SafetyClassName;
  projectSafetyClass: Record<string, SafetyClassName>;
}

export interface ResyncView {
  state: 'idle' | 'queued' | 'running' | 'done' | 'failed';
  requestedAt: number;
  finishedAt: number | null;
  workItemsRead: number;
  workItemsEvaluated: number;
  message: string | null;
}

export interface RulesView {
  settings: RulesSettings;
  /** Work types of the site, named in the language of the viewer. Matching uses the id. */
  issueTypes: Array<{ id: string; name: string }>;
  linkTypes: Array<{ id: string; name: string }>;
  /** Projects that have tracked work items. */
  projects: string[];
  resync: ResyncView;
}

// ---------------------------------------------------------------------------
// Teamwork Graph
// ---------------------------------------------------------------------------

export interface GraphEvidenceItem {
  kind: 'pull-request' | 'commit' | 'build' | 'deployment';
  title: string;
  status: string | null;
  url: string | null;
  at: string | null;
}

export type GraphEvidenceView =
  | { state: 'not-configured' }
  | { state: 'ok'; items: GraphEvidenceItem[]; readAt: number }
  | { state: 'error'; message: string };

export interface GraphDiagnosticsView {
  schemaReady: boolean;
  connector: {
    connected: boolean;
    connectedAt: number | null;
    lastSync: { at: number; kind: string; sent: number; accepted: number; rejected: number; error: string | null } | null;
  };
  query: { key: string | null; source: 'setting' | 'built-in' | null };
}

export interface GraphTestView {
  echo: { ok: boolean; detail: string };
  issueKey: string;
  read: GraphEvidenceView;
}
