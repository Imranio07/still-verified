import { describe, expect, it } from 'vitest';
import { DEFAULT_SEVERITY_TABLE, evaluateItem } from '../../engine';
import type { CodeChange, ItemEvaluation, Verification, Waiver } from '../../engine';
import { at, change, GLUCOSE, item, run, sha } from '../../engine/__tests__/builders';
import type { FindingView, ItemView } from '../api';
import { describeCommitLine, groupBlockers, groupFindings, itemHeadline, joinKeys } from '../present';

// Shared story: risk control RC-2 is verified by TC-88 and TC-89 on commit "fix".
// A later commit "speed" changes the glucose converter without referencing RC-2.
const fix = change('fix', { at: at(0), paths: [GLUCOSE], keys: ['RC-2', 'REQ-7'] });
const speed = change('speed', { at: at(30), paths: [GLUCOSE, 'src/units/convert.ts'], keys: ['CR-4'] });
const passes = (target: string): Verification[] => [
  run(`${target}-88`, { tc: 'TC-88', target, commit: 'fix', at: at(10) }),
  run(`${target}-89`, { tc: 'TC-89', target, commit: 'fix', at: at(11) }),
];

const evaluate = (
  key: string,
  kind: 'REQ' | 'RC',
  changes: CodeChange[],
  extra: { runs?: Verification[]; waivers?: Waiver[]; safetyClass?: 'A' | 'B' | 'C' } = {},
): ItemEvaluation =>
  evaluateItem({
    item: item(key, { kind, tcs: ['TC-88', 'TC-89'], safetyClass: extra.safetyClass ?? 'C' }),
    verifications: extra.runs ?? passes(key),
    changes,
    waivers: extra.waivers ?? [],
    severityTable: DEFAULT_SEVERITY_TABLE,
  });

const subjects = new Map([[speed.id, 'CR-4 Speed up glucose unit conversion for batch imports']]);

const view = (key: string, kind: 'REQ' | 'RC', evaluation: ItemEvaluation): ItemView => {
  const findings = groupFindings(evaluation, kind, [], subjects);
  return {
    key,
    summary: key,
    role: kind,
    safetyClass: 'C',
    status: evaluation.status,
    reason: evaluation.reason,
    headline: itemHeadline(evaluation.status, findings),
    blocking: evaluation.blocking,
    findings,
    testCases: [],
  };
};

describe('grouping findings by cause', () => {
  it('shows one cause for one commit that affects several test cases', () => {
    const evaluation = evaluate('RC-2', 'RC', [fix, speed]);
    // The engine reports one R1 per test case.
    expect(evaluation.findings.filter((f) => f.ruleId === 'R1_STALE_VERIFICATION')).toHaveLength(2);

    const groups = groupFindings(evaluation, 'RC', [], subjects);
    // R3 only restates the stale tests shown on the first card, so it becomes a line there.
    expect(groups.map((g) => g.ruleId)).toEqual(['R1_STALE_VERIFICATION']);
    const [codeChange] = groups as [FindingView];
    expect(codeChange.explanation).toBe(`Commit ${sha('speed').slice(0, 7)} changed code covered by this risk control after its tests passed.`);
    expect(codeChange.testCaseKeys).toEqual(['TC-88', 'TC-89']);
    expect(codeChange.commits).toHaveLength(1);
    expect(codeChange.commits[0]).toMatchObject({ subject: 'CR-4 Speed up glucose unit conversion for batch imports', paths: [GLUCOSE] });
    expect(codeChange.blocking).toBe(true);
    // File names stay on the commit card, not in the sentence.
    expect(codeChange.explanation).not.toContain('src/');
    expect(codeChange.note).toBe('No other valid evidence for this risk control.');
  });

  it('keeps "risk control not verified" as its own card when it has another reason', () => {
    // TC-89 has no run at all: that is not explained by the code change.
    const runs = [run('rc-88', { tc: 'TC-88', target: 'RC-2', commit: 'fix', at: at(10) })];
    const groups = groupFindings(evaluate('RC-2', 'RC', [fix, speed], { runs }), 'RC', [], subjects);
    expect(groups.map((g) => g.ruleId)).toEqual(['R1_STALE_VERIFICATION', 'R3_UNVERIFIED_RISK_CONTROL']);
    expect(groups[1]?.explanation).toBe('No valid test evidence: TC-88 is stale; TC-89 has no recorded run.');
    expect(groups[0]?.note).toBeNull();
  });

  it('blocks and accepts the folded card together with the risk control finding', () => {
    // Class B: a stale test only warns, an unverified risk control blocks.
    const groups = groupFindings(evaluate('RC-2', 'RC', [fix, speed], { safetyClass: 'B' }), 'RC', [], subjects);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ ruleId: 'R1_STALE_VERIFICATION', severity: 'blocker', blocking: true });
  });

  it('keeps different commits as different causes only when the commit sets differ', () => {
    const second = change('second', { at: at(40), paths: [GLUCOSE] });
    const groups = groupFindings(evaluate('REQ-7', 'REQ', [fix, speed, second]), 'REQ', [], subjects);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.explanation).toBe('2 commits changed code covered by this requirement after its tests passed.');
    expect(groups[0]?.commits.map((c) => c.commitSha)).toEqual([sha('speed'), sha('second')]);
  });

  it('groups failures by commit and names the failed tests', () => {
    const runs = [
      run('f88', { tc: 'TC-88', target: 'REQ-7', commit: 'fix', at: at(10), result: 'failed' }),
      run('f89', { tc: 'TC-89', target: 'REQ-7', commit: 'fix', at: at(11), result: 'failed' }),
    ];
    const groups = groupFindings(evaluate('REQ-7', 'REQ', [fix], { runs }), 'REQ', [], subjects);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      ruleName: 'Test failed',
      explanation: `The tests failed on commit ${sha('fix').slice(0, 7)}.`,
      testCaseKeys: ['TC-88', 'TC-89'],
    });
  });

  it('marks a group accepted only when every finding in it is accepted', () => {
    const open = evaluate('RC-2', 'RC', [fix, speed]);
    const [first] = open.findings.filter((f) => f.ruleId === 'R1_STALE_VERIFICATION');
    const waiver: Waiver = {
      id: 'w1',
      ruleId: 'R1_STALE_VERIFICATION',
      subjectKey: 'RC-2',
      causeKey: first?.causeKey ?? '',
      rationale: 'Only one of two accepted',
      acceptedBy: 'qa',
      acceptedAt: at(50),
    };
    const partly = evaluate('RC-2', 'RC', [fix, speed], { waivers: [waiver] });
    const [codeChange] = groupFindings(partly, 'RC', [waiver], subjects);
    expect(codeChange?.waiver).toBeNull();
    expect(codeChange?.blocking).toBe(true);
  });

  it('gives short headlines', () => {
    expect(view('REQ-7', 'REQ', evaluate('REQ-7', 'REQ', [fix])).headline).toBe('Current');
    expect(view('REQ-7', 'REQ', evaluate('REQ-7', 'REQ', [fix, speed])).headline).toBe(
      `Code changed after test: commit ${sha('speed').slice(0, 7)}`,
    );
    const noRuns = evaluate('REQ-7', 'REQ', [fix], { runs: [] });
    expect(view('REQ-7', 'REQ', noRuns).headline).toBe('TC-88 and TC-89 have no recorded run');
  });
});

describe('release blockers', () => {
  it('names one commit once for every work item it made stale', () => {
    const items = [view('REQ-7', 'REQ', evaluate('REQ-7', 'REQ', [fix, speed])), view('RC-2', 'RC', evaluate('RC-2', 'RC', [fix, speed]))];
    const lines = groupBlockers(items);
    expect(lines).toHaveLength(1);
    const [line] = lines;
    if (line?.kind !== 'commit') throw new Error('expected a commit line');
    expect(line.itemKeys).toEqual(['RC-2', 'REQ-7']);
    expect(describeCommitLine(line)).toBe(
      `Commit ${sha('speed').slice(0, 7)} (CR-4 Speed up glucose unit conversion for batch i…) changed code covered by RC-2 and REQ-7.`,
    );
  });

  it('adds a line per work item blocked for another reason, and none for unblocked items', () => {
    const failed = evaluate('REQ-9', 'REQ', [fix], {
      runs: [run('f', { tc: 'TC-88', target: 'REQ-9', commit: 'fix', at: at(10), result: 'failed' })],
    });
    const warnOnly = evaluate('REQ-8', 'REQ', [fix, speed], { safetyClass: 'A' });
    const lines = groupBlockers([view('REQ-9', 'REQ', failed), view('REQ-8', 'REQ', warnOnly)]);
    expect(lines).toEqual([{ kind: 'item', itemKey: 'REQ-9', text: 'Test failed: TC-88' }]);
  });

  it('joins keys in plain English', () => {
    expect(joinKeys(['A-1'])).toBe('A-1');
    expect(joinKeys(['A-1', 'A-2'])).toBe('A-1 and A-2');
    expect(joinKeys(['A-1', 'A-2', 'A-3'])).toBe('A-1, A-2 and A-3');
  });
});
