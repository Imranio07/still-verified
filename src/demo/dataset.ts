import { sha256Hex } from '../engine/hash';
import type { ItemKind } from '../domain/settings';

/**
 * Demo dataset: LabAlert, a fictional product that flags critical laboratory
 * results. Everything here is invented. There is no patient data.
 *
 * The dataset is plain data plus builders for ingestion payloads. Demo events
 * are sent through the same validation and ingestion as events from a real CI
 * system; nothing in the engine or the screens knows about the demo.
 */

export const DEMO_REPO = 'labalert-core';
export const DEMO_SOURCE = 'demo';
export const DEMO_PROJECT_NAME = 'LabAlert (demo)';
export const DEMO_PROJECT_KEYS = ['LAB', 'LABA', 'LBA', 'SVLAB', 'SVLB'] as const;
export const DEMO_PROJECT_DESCRIPTION =
  'Fictional demo project created by Still Verified?. LabAlert flags critical laboratory results. No patient data.';
export const DEMO_FOOTER = 'Fictional demo data for the LabAlert sample product. No patient data.';

export const DEMO_TYPE_NAMES: Record<ItemKind, string> = {
  REQ: 'Requirement',
  RC: 'Risk Control',
  TC: 'Test Case',
  CR: 'Change Request',
};
export const DEMO_TYPE_DESCRIPTIONS: Record<ItemKind, string> = {
  REQ: 'A software requirement that must be verified. Used by Still Verified?.',
  RC: 'A risk control measure that must be verified. Used by Still Verified?.',
  TC: 'A test case that verifies requirements and risk controls. Used by Still Verified?.',
  CR: 'A change request that justifies a code change. Used by Still Verified?.',
};
export const DEMO_LINK_TYPE = { name: 'Verifies', inward: 'is verified by', outward: 'verifies' } as const;

export interface DemoItem {
  ref: string;
  kind: ItemKind;
  summary: string;
  description: string;
}

const item = (ref: string, kind: ItemKind, summary: string, description: string): DemoItem => ({
  ref,
  kind,
  summary,
  description,
});

/** The two work items the demo story is about. */
export const KEY_REQUIREMENT_REF = 'REQ-UNITS';
export const KEY_RISK_CONTROL_REF = 'RC-UNITS';
export const CHANGE_REQUEST_REF = 'CR-SPEED';

export const DEMO_ITEMS: readonly DemoItem[] = [
  item('REQ-GLUCOSE', 'REQ', 'Flag glucose results outside the critical range', 'Raise an alert when a glucose result is below 54 mg/dL or above 400 mg/dL.'),
  item(KEY_REQUIREMENT_REF, 'REQ', 'Convert glucose values to mg/dL before the threshold check', 'Glucose results reported in mmol/L are converted to mg/dL with the factor 18.016 before they are compared with a threshold.'),
  item('REQ-POTASSIUM', 'REQ', 'Flag potassium results outside the critical range', 'Raise an alert when a potassium result is below 2.5 mmol/L or above 6.5 mmol/L.'),
  item('REQ-SHOW-UNIT', 'REQ', 'Show the unit next to every result value', 'Every result value on screen is followed by its unit, so a number is never read without it.'),
  item('REQ-NOTIFY', 'REQ', 'Notify the on-call clinician within 60 seconds', 'A critical result pages the on-call clinician within 60 seconds of arrival.'),
  item('REQ-ESCALATE', 'REQ', 'Escalate an unacknowledged alert after 10 minutes', 'An alert that nobody acknowledged within 10 minutes is escalated to the supervising clinician.'),
  item('REQ-ACK', 'REQ', 'Record who acknowledged an alert and when', 'Each acknowledgement stores the user and the time.'),
  item('REQ-IMPORT', 'REQ', 'Import results from HL7 v2 ORU messages', 'Results arrive as HL7 v2 ORU messages. Value, unit and analyte code are read from the OBX segment.'),
  item('REQ-AUDIT', 'REQ', 'Keep an audit trail of threshold changes', 'Every change of a critical threshold is stored with the old value, the new value, the user and the time.'),
  item('REQ-THRESHOLDS', 'REQ', 'Make critical thresholds configurable per analyte', 'A laboratory administrator can set the critical low and high threshold of each analyte.'),

  item(KEY_RISK_CONTROL_REF, 'RC', 'Check the glucose unit before comparing with the threshold', 'Risk: a value in mmol/L compared with a mg/dL threshold hides a critical result. Control: the unit is checked and the value converted before every comparison.'),
  item('RC-UNKNOWN-UNIT', 'RC', 'Hold results that have a missing or unknown unit', 'Risk: a result without a known unit is interpreted wrongly. Control: such a result is held for manual review and never reaches the threshold check.'),
  item('RC-SECOND-CHANNEL', 'RC', 'Use a second notification channel when paging fails', 'Risk: a critical alert is lost when the pager service is down. Control: the alert is sent by SMS when paging fails.'),
  item('RC-SECOND-APPROVER', 'RC', 'Require a second approver for threshold changes', 'Risk: a wrong threshold silences alerts. Control: a threshold change takes effect only after a second person approves it.'),

  item('TC-GLUCOSE-HIGH', 'TC', 'Glucose above the critical high raises an alert', 'Automated test.'),
  item('TC-GLUCOSE-LOW', 'TC', 'Glucose below the critical low raises an alert', 'Automated test.'),
  item('TC-CONVERT-MMOL', 'TC', 'Glucose in mmol/L is converted to mg/dL', 'Automated test.'),
  item('TC-KEEP-MGDL', 'TC', 'Glucose in mg/dL is passed through unchanged', 'Automated test.'),
  item('TC-POTASSIUM', 'TC', 'Potassium outside the critical range raises an alert', 'Automated test.'),
  item('TC-SHOW-UNIT', 'TC', 'Result row shows the value with its unit', 'Automated test.'),
  item('TC-NOTIFY', 'TC', 'Clinician is paged within 60 seconds', 'Automated test.'),
  item('TC-ESCALATE', 'TC', 'Unacknowledged alert escalates after 10 minutes', 'Automated test.'),
  item('TC-ACK', 'TC', 'Acknowledgement stores user and time', 'Automated test.'),
  item('TC-IMPORT', 'TC', 'ORU message with one result is imported', 'Automated test.'),
  item('TC-IMPORT-UNIT', 'TC', 'ORU message with an unknown unit is held', 'Automated test.'),
  item('TC-AUDIT', 'TC', 'Threshold change is written to the audit trail', 'Automated test.'),
  item('TC-APPROVER', 'TC', 'Threshold change needs a second approver', 'Automated test.'),
  item('TC-SMS', 'TC', 'SMS is sent when paging fails', 'Automated test.'),
  item('TC-NO-UNIT', 'TC', 'Result without a unit never reaches the threshold check', 'Automated test.'),

  item(CHANGE_REQUEST_REF, 'CR', 'Speed up unit conversion for batch imports', 'Batch imports of several thousand results spend most of their time in unit conversion.'),
];

/** Test case ref to the requirements and risk controls it verifies. */
export const DEMO_LINKS: ReadonlyArray<readonly [testCaseRef: string, targetRef: string]> = [
  ['TC-GLUCOSE-HIGH', 'REQ-GLUCOSE'],
  ['TC-GLUCOSE-LOW', 'REQ-GLUCOSE'],
  ['TC-CONVERT-MMOL', KEY_REQUIREMENT_REF],
  ['TC-CONVERT-MMOL', KEY_RISK_CONTROL_REF],
  ['TC-KEEP-MGDL', KEY_REQUIREMENT_REF],
  ['TC-KEEP-MGDL', KEY_RISK_CONTROL_REF],
  ['TC-POTASSIUM', 'REQ-POTASSIUM'],
  ['TC-SHOW-UNIT', 'REQ-SHOW-UNIT'],
  ['TC-NOTIFY', 'REQ-NOTIFY'],
  ['TC-ESCALATE', 'REQ-ESCALATE'],
  ['TC-ACK', 'REQ-ACK'],
  ['TC-IMPORT', 'REQ-IMPORT'],
  ['TC-IMPORT-UNIT', 'REQ-IMPORT'],
  ['TC-IMPORT-UNIT', 'RC-UNKNOWN-UNIT'],
  ['TC-AUDIT', 'REQ-AUDIT'],
  ['TC-APPROVER', 'RC-SECOND-APPROVER'],
  ['TC-APPROVER', 'REQ-THRESHOLDS'],
  ['TC-SMS', 'RC-SECOND-CHANNEL'],
  ['TC-NO-UNIT', 'RC-UNKNOWN-UNIT'],
];

interface DemoCommit {
  id: string;
  daysAgo: number;
  author: string;
  subject: string;
  refs: readonly string[];
  paths: readonly string[];
}

export const UNIT_CONVERTER_PATHS = ['src/units/glucose.ts', 'src/units/convert.ts'] as const;

const DEMO_HISTORY: readonly DemoCommit[] = [
  { id: 'import', daysAgo: 14, author: 'Priya Nair (fictional)', subject: 'Parse HL7 v2 ORU messages', refs: ['REQ-IMPORT'], paths: ['src/import/hl7.ts', 'src/import/obx.ts'] },
  { id: 'units', daysAgo: 13, author: 'Dana Whitfield (fictional)', subject: 'Convert glucose units before the threshold check', refs: [KEY_REQUIREMENT_REF, KEY_RISK_CONTROL_REF], paths: UNIT_CONVERTER_PATHS },
  { id: 'glucose', daysAgo: 12, author: 'Dana Whitfield (fictional)', subject: 'Flag critical glucose results', refs: ['REQ-GLUCOSE'], paths: ['src/alerts/threshold.ts', 'src/alerts/glucose.ts'] },
  { id: 'potassium', daysAgo: 11, author: 'Tomas Ek (fictional)', subject: 'Flag critical potassium results', refs: ['REQ-POTASSIUM'], paths: ['src/alerts/potassium.ts'] },
  { id: 'guard', daysAgo: 10, author: 'Priya Nair (fictional)', subject: 'Hold results with a missing or unknown unit', refs: ['RC-UNKNOWN-UNIT'], paths: ['src/units/guard.ts'] },
  { id: 'row', daysAgo: 9, author: 'Tomas Ek (fictional)', subject: 'Show the unit next to result values', refs: ['REQ-SHOW-UNIT'], paths: ['src/ui/result-row.tsx'] },
  { id: 'notify', daysAgo: 8, author: 'Sam Rivera (fictional)', subject: 'Page the on-call clinician, fall back to SMS', refs: ['REQ-NOTIFY', 'RC-SECOND-CHANNEL'], paths: ['src/notify/pager.ts', 'src/notify/sms.ts'] },
  { id: 'escalate', daysAgo: 7, author: 'Sam Rivera (fictional)', subject: 'Escalate unacknowledged alerts', refs: ['REQ-ESCALATE'], paths: ['src/notify/escalation.ts'] },
  { id: 'ack', daysAgo: 6, author: 'Tomas Ek (fictional)', subject: 'Record alert acknowledgements', refs: ['REQ-ACK'], paths: ['src/alerts/ack.ts'] },
  { id: 'thresholds', daysAgo: 5, author: 'Priya Nair (fictional)', subject: 'Configurable thresholds with audit trail and second approver', refs: ['REQ-THRESHOLDS', 'REQ-AUDIT', 'RC-SECOND-APPROVER'], paths: ['src/config/thresholds.ts', 'src/audit/trail.ts'] },
];

export type KeysByRef = Readonly<Record<string, string>>;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** A stable, realistic-looking commit hash for a demo commit. */
export const demoSha = (label: string): string => sha256Hex(`labalert-demo:${label}`).slice(0, 40);

const keyOf = (keys: KeysByRef, ref: string): string => {
  const key = keys[ref];
  if (!key) throw new Error(`Demo work item ${ref} has no Jira key.`);
  return key;
};

const iso = (time: number): string => new Date(time).toISOString();

export const BASELINE_COMMIT_SHA = demoSha(DEMO_HISTORY[DEMO_HISTORY.length - 1]?.id ?? 'baseline');

/** Ingestion payload: the commit history that implemented the requirements. */
export const baselineCommitsPayload = (keys: KeysByRef, now: number): Record<string, unknown> => ({
  type: 'code-change',
  repo: DEMO_REPO,
  source: DEMO_SOURCE,
  commits: DEMO_HISTORY.map((commit) => ({
    sha: demoSha(commit.id),
    committedAt: iso(now - commit.daysAgo * DAY_MS),
    author: commit.author,
    message: `${commit.refs.map((ref) => keyOf(keys, ref)).join(' ')} ${commit.subject}`,
    paths: commit.paths,
  })),
});

const testCaseRefs = (): string[] => DEMO_ITEMS.filter((entry) => entry.kind === 'TC').map((entry) => entry.ref);

/** Ingestion payload: every test case passed on the given commit. */
export const testRunPayload = (
  keys: KeysByRef,
  commitSha: string,
  runId: string,
  executedAt: number,
): Record<string, unknown> => ({
  type: 'test-result',
  repo: DEMO_REPO,
  source: DEMO_SOURCE,
  commitSha,
  runId,
  executedAt: iso(executedAt),
  results: testCaseRefs().map((ref) => ({ testCaseKey: keyOf(keys, ref), result: 'passed' })),
});

/** The run that made everything green: all test cases on the last commit of the history. */
export const baselineRunPayload = (keys: KeysByRef, now: number): Record<string, unknown> =>
  testRunPayload(keys, BASELINE_COMMIT_SHA, 'labalert-ci-baseline', now - 2 * HOUR_MS);

export interface SimulatedChange {
  commitSha: string;
  subject: string;
  payload: Record<string, unknown>;
}

/** Ingestion payload: a commit that changes the unit converter after the last test run. */
export const simulatedChange = (keys: KeysByRef, now: number): SimulatedChange => {
  const commitSha = demoSha(`simulated-change:${now}`);
  const subject = 'Speed up glucose unit conversion for batch imports';
  return {
    commitSha,
    subject,
    payload: {
      type: 'code-change',
      repo: DEMO_REPO,
      source: DEMO_SOURCE,
      commits: [
        {
          sha: commitSha,
          committedAt: iso(now),
          author: 'Sam Rivera (fictional)',
          message: `${keyOf(keys, CHANGE_REQUEST_REF)} ${subject}`,
          paths: UNIT_CONVERTER_PATHS,
        },
      ],
    },
  };
};

export const demoDescription = (entry: DemoItem): string => `${entry.description}\n${DEMO_FOOTER}`;

/** The release the demo blocks while evidence is out of date. Marked with the release label. */
export const DEMO_RELEASE = {
  summary: 'Release LabAlert 2.1',
  description:
    'Release of LabAlert 2.1. Moving this work item to Done is checked by Still Verified?: it is blocked while a requirement or risk control in this project blocks a release.',
} as const;
