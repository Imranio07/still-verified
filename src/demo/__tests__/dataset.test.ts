import { describe, expect, it } from 'vitest';
import { changeId, DEFAULT_SEVERITY_TABLE, evaluateItem } from '../../engine';
import type { CodeChange, ItemEvaluation, Verification } from '../../engine';
import { parseIngestRequest } from '../../ingest/events';
import {
  baselineCommitsPayload,
  baselineRunPayload,
  BASELINE_COMMIT_SHA,
  CHANGE_REQUEST_REF,
  DEMO_ITEMS,
  DEMO_LINKS,
  KEY_REQUIREMENT_REF,
  KEY_RISK_CONTROL_REF,
  simulatedChange,
  testRunPayload,
} from '../dataset';

// The demo must tell its story through the real validation and the real engine.
// This test replays the demo payloads without any storage.

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const keys: Record<string, string> = Object.fromEntries(DEMO_ITEMS.map((entry, index) => [entry.ref, `LAB-${index + 1}`]));
const kindOf = new Map(DEMO_ITEMS.map((entry) => [entry.ref, entry.kind]));

class Ledger {
  changes: CodeChange[] = [];
  runs: Verification[] = [];
  private seq = 0;

  ingest(payload: Record<string, unknown>, now: number): void {
    const parsed = parseIngestRequest(
      { method: 'POST', headers: { 'Content-Type': ['application/json'] }, body: JSON.stringify(payload) },
      now,
    );
    if (!parsed.ok) throw new Error(parsed.message);
    const event = parsed.event;
    if (event.type === 'code-change') {
      for (const commit of event.commits) {
        this.changes.push({
          id: changeId(event.repo, commit.commitSha),
          repo: event.repo,
          commitSha: commit.commitSha,
          committedAt: commit.committedAt,
          seq: (this.seq += 1),
          author: commit.author,
          paths: commit.paths,
          issueKeys: commit.issueKeys,
        });
      }
      return;
    }
    const seq = (this.seq += 1);
    for (const result of event.results) {
      for (const [testCaseRef, targetRef] of DEMO_LINKS) {
        if (keys[testCaseRef] !== result.testCaseKey) continue;
        this.runs.push({
          id: `${event.runId}:${result.testCaseKey}:${keys[targetRef]}`,
          testCaseKey: result.testCaseKey,
          targetKey: keys[targetRef] as string,
          repo: event.repo,
          commitSha: event.commitSha,
          result: result.result,
          executedAt: event.executedAt,
          seq,
          runId: event.runId,
          source: event.source,
          targetFingerprint: 'unchanged',
        });
      }
    }
  }

  evaluate(): Map<string, ItemEvaluation> {
    const result = new Map<string, ItemEvaluation>();
    for (const entry of DEMO_ITEMS) {
      if (entry.kind !== 'REQ' && entry.kind !== 'RC') continue;
      const key = keys[entry.ref] as string;
      result.set(
        entry.ref,
        evaluateItem({
          item: {
            key,
            kind: entry.kind,
            safetyClass: 'C',
            fingerprint: 'unchanged',
            testCaseKeys: DEMO_LINKS.filter(([, target]) => target === entry.ref).map(([tc]) => keys[tc] as string),
            manualScope: [],
          },
          verifications: this.runs,
          changes: this.changes,
          waivers: [],
          severityTable: DEFAULT_SEVERITY_TABLE,
        }),
      );
    }
    return result;
  }
}

const statuses = (evaluations: Map<string, ItemEvaluation>): Record<ItemEvaluation['status'], string[]> => {
  const grouped: Record<ItemEvaluation['status'], string[]> = { VERIFIED: [], STALE: [], UNVERIFIED: [] };
  for (const [ref, evaluation] of evaluations) grouped[evaluation.status].push(ref);
  return grouped;
};

const loaded = (): Ledger => {
  const ledger = new Ledger();
  ledger.ingest(baselineCommitsPayload(keys, NOW), NOW);
  ledger.ingest(baselineRunPayload(keys, NOW), NOW);
  return ledger;
};

describe('LabAlert demo dataset', () => {
  it('has the size the brief asks for and marks everything as fictional', () => {
    const count = (kind: string) => DEMO_ITEMS.filter((entry) => entry.kind === kind).length;
    expect(count('REQ')).toBeGreaterThanOrEqual(8);
    expect(count('REQ')).toBeLessThanOrEqual(12);
    expect(count('RC')).toBeGreaterThanOrEqual(3);
    expect(count('RC')).toBeLessThanOrEqual(4);
    expect(count('TC')).toBe(15);
    expect(new Set(DEMO_ITEMS.map((entry) => entry.ref)).size).toBe(DEMO_ITEMS.length);
    expect(JSON.stringify(baselineCommitsPayload(keys, NOW))).toContain('(fictional)');
  });

  it('links every test case to requirements or risk controls, and covers each of those', () => {
    for (const [testCaseRef, targetRef] of DEMO_LINKS) {
      expect(kindOf.get(testCaseRef)).toBe('TC');
      expect(['REQ', 'RC']).toContain(kindOf.get(targetRef));
    }
    const linkedTestCases = new Set(DEMO_LINKS.map(([testCaseRef]) => testCaseRef));
    const coveredTargets = new Set(DEMO_LINKS.map(([, targetRef]) => targetRef));
    for (const entry of DEMO_ITEMS) {
      if (entry.kind === 'TC') expect(linkedTestCases.has(entry.ref)).toBe(true);
      if (entry.kind === 'REQ' || entry.kind === 'RC') expect(coveredTargets.has(entry.ref)).toBe(true);
    }
  });

  it('starts with every requirement and risk control verified', () => {
    const grouped = statuses(loaded().evaluate());
    expect(grouped.STALE).toEqual([]);
    expect(grouped.UNVERIFIED).toEqual([]);
    expect(grouped.VERIFIED).toHaveLength(14);
  });

  it('turns exactly the unit conversion items stale when the converter changes', () => {
    const ledger = loaded();
    const later = NOW + 60_000;
    const change = simulatedChange(keys, later);
    ledger.ingest(change.payload, later);
    const evaluations = ledger.evaluate();

    expect(statuses(evaluations).STALE.sort()).toEqual([KEY_REQUIREMENT_REF, KEY_RISK_CONTROL_REF].sort());
    expect(statuses(evaluations).UNVERIFIED).toEqual([]);

    const riskControl = evaluations.get(KEY_RISK_CONTROL_REF);
    expect(riskControl?.blocking).toBe(true);
    expect(riskControl?.findings.map((finding) => finding.ruleId)).toEqual([
      'R1_STALE_VERIFICATION',
      'R1_STALE_VERIFICATION',
      'R3_UNVERIFIED_RISK_CONTROL',
    ]);
    expect(riskControl?.reason).toContain('src/units/glucose.ts');
    expect(riskControl?.reason).toContain(BASELINE_COMMIT_SHA.slice(0, 7));
    // The simulated commit references a change request, so it is a traced change.
    expect(JSON.stringify(change.payload)).toContain(keys[CHANGE_REQUEST_REF]);
  });

  it('is verified again after the test cases pass on the new commit', () => {
    const ledger = loaded();
    const change = simulatedChange(keys, NOW + 60_000);
    ledger.ingest(change.payload, NOW + 60_000);
    ledger.ingest(testRunPayload(keys, change.commitSha, 'labalert-ci-1', NOW + 120_000), NOW + 120_000);
    const grouped = statuses(ledger.evaluate());
    expect(grouped.VERIFIED).toHaveLength(14);
    expect(grouped.STALE).toEqual([]);
  });
});
