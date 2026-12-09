import { describe, expect, it } from 'vitest';
import type { ItemView, ReadinessView } from '../api';
import { buildImpactRecord } from '../impactRecord';

const AT = Date.UTC(2026, 11, 8, 14, 30, 0);
const SHA = '4f2a9c1e7b3d5a6089c1d2e3f4a5b6c7d8e9f0a1';

const verified: ItemView = {
  key: 'LAB-1',
  summary: 'Flag glucose results outside the critical range',
  role: 'REQ',
  safetyClass: 'C',
  status: 'VERIFIED',
  reason: 'ok',
  headline: 'Current',
  blocking: false,
  findings: [],
  testCases: [],
};

const stale: ItemView = {
  key: 'LAB-11',
  summary: 'Check the glucose unit before comparing with the threshold',
  role: 'RC',
  safetyClass: 'C',
  status: 'STALE',
  reason: 'Code changed',
  headline: 'Code changed after test: commit 4f2a9c1',
  blocking: true,
  findings: [
    {
      ruleId: 'R1_STALE_VERIFICATION',
      ruleName: 'Code changed after test',
      severity: 'blocker',
      blocking: true,
      waiver: null,
      explanation: 'Commit 4f2a9c1 changed code covered by this risk control after its tests passed.',
      testCaseKeys: ['LAB-17', 'LAB-18'],
      note: null,
      commits: [
        { repo: 'labalert-core', commitSha: SHA, subject: 'Speed up conversion', author: 'Sam Rivera (fictional)', committedAt: AT, paths: ['src/units/glucose.ts'], totalPaths: 1 },
      ],
      run: null,
    },
  ],
  testCases: [
    {
      key: 'LAB-17',
      summary: 'Glucose in mmol/L is converted to mg/dL',
      state: 'STALE',
      latest: { testCaseKey: 'LAB-17', result: 'passed', repo: 'labalert-core', commitSha: '1a2b3c4d5e6f', executedAt: AT - 3_600_000, runId: 'ci-1', source: 'demo' },
    },
  ],
};

const view = (items: ItemView[]): ReadinessView => ({
  schemaReady: true,
  projectKey: 'LAB',
  items,
  truncated: false,
  totalItems: items.length,
  untracedCommits: [],
});

describe('change impact record', () => {
  it('summarises the project and lists only work items that need attention', () => {
    const record = buildImpactRecord(view([verified, stale]), AT);
    expect(record).toContain('# Change impact record: LAB');
    expect(record).toContain('- Verified: 1');
    expect(record).toContain('- Stale: 1');
    expect(record).toContain('- Blocking a release: 1');
    expect(record).toContain('### LAB-11 Check the glucose unit');
    expect(record).not.toContain('### LAB-1 Flag glucose');
    expect(record).toContain(
      '- Code changed after test [blocker]: Commit 4f2a9c1 changed code covered by this risk control after its tests passed. Affects tests: LAB-17, LAB-18.',
    );
    // One cause, one commit line, even though two test cases are affected.
    expect(record.match(/Commit 4f2a9c1 by/g)).toHaveLength(1);
    expect(record).toContain('Commit 4f2a9c1 by Sam Rivera (fictional), 2026-12-08 14:30 UTC: Speed up conversion (src/units/glucose.ts)');
    expect(record).toContain('Test case LAB-17 Glucose in mmol/L is converted to mg/dL: passed on 1a2b3c4, 2026-12-08 13:30 UTC, run ci-1');
  });

  it('never claims compliance and says so when nothing needs attention', () => {
    const record = buildImpactRecord(view([verified]), AT);
    expect(record).toContain('It is not a statement of compliance.');
    expect(record).toContain('None. Every tracked work item has current test evidence.');
  });

  it('includes an accepted finding with its rationale', () => {
    const accepted: ItemView = {
      ...stale,
      blocking: false,
      findings: stale.findings.map((finding) => ({
        ...finding,
        blocking: false,
        waiver: { rationale: 'Performance only, output unchanged.', acceptedBy: 'abc123', acceptedAt: AT },
      })),
    };
    const record = buildImpactRecord(view([accepted]), AT);
    expect(record).toContain('[accepted]');
    expect(record).toContain('Accepted 2026-12-08 14:30 UTC by account abc123: Performance only, output unchanged.');
  });
});
