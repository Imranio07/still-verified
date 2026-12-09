import { describe, expect, it } from 'vitest';
import { DEFAULT_SEVERITY_TABLE, evaluateChange, shortSha } from '../index';
import type { SeverityTable } from '../index';
import { at, change, evaluate, FP_V1, FP_V2, GLUCOSE, item, REPO, ruleIds, run, sha, waiver } from './builders';

// Shared story: REQ-7 "convert glucose units before the threshold check" is
// verified by TC-88. Commit "fix" references REQ-7 and touches the converter,
// which puts the converter into the trace scope of REQ-7.
const fix = change('fix', { at: at(0), paths: [GLUCOSE], keys: ['REQ-7'] });
const passOnFix = run('v1', { tc: 'TC-88', target: 'REQ-7', commit: 'fix', at: at(10) });
const req7 = item('REQ-7', { tcs: ['TC-88'] });

describe('verified state', () => {
  it('is VERIFIED when the latest run passed and nothing changed after it', () => {
    const result = evaluate(req7, [passOnFix], [fix]);
    expect(result.status).toBe('VERIFIED');
    expect(result.findings).toEqual([]);
    expect(result.blocking).toBe(false);
    expect(result.reason).toBe(
      `TC-88 passed on commit ${shortSha(sha('fix'))} and no relevant change was recorded after it.`,
    );
    expect(result.testCases).toEqual([{ testCaseKey: 'TC-88', state: 'VALID', latest: passOnFix }]);
  });

  it('does not treat the verified commit itself as a later change', () => {
    // "fix" references REQ-7 and touches its scope, but the run was on "fix".
    expect(evaluate(req7, [passOnFix], [fix]).status).toBe('VERIFIED');
  });
});

describe('R1 stale verification', () => {
  it('fires when a later commit touches the trace scope without referencing the item', () => {
    const refactor = change('refactor', { at: at(20), paths: [GLUCOSE, 'README.md'], keys: [] });
    const result = evaluate(req7, [passOnFix], [fix, refactor]);

    expect(result.status).toBe('STALE');
    expect(ruleIds(result)).toEqual(['R1_STALE_VERIFICATION']);
    const finding = result.findings[0];
    expect(finding?.severity).toBe('blocker');
    expect(finding?.blocking).toBe(true);
    expect(finding?.testCaseKey).toBe('TC-88');
    expect(finding?.explanation).toBe(
      `Code changed by commit ${shortSha(sha('refactor'))} (${GLUCOSE}) after TC-88 passed on commit ${shortSha(sha('fix'))}.`,
    );
    expect(result.reason).toBe(finding?.explanation);
    // Only the path inside the scope is evidence, not README.md.
    expect(finding?.evidence[0]).toMatchObject({ type: 'commit', commitSha: sha('refactor'), paths: [GLUCOSE], totalPaths: 1 });
    expect(finding?.evidence[1]).toMatchObject({ type: 'verification', verificationId: 'v1' });
  });

  it('fires when a later commit references the item and so extends the scope', () => {
    const followUp = change('follow-up', { at: at(20), paths: ['src/alerts/threshold.ts'], keys: ['REQ-7'] });
    const result = evaluate(req7, [passOnFix], [fix, followUp]);
    expect(result.status).toBe('STALE');
    expect(result.findings[0]?.evidence[0]).toMatchObject({ paths: ['src/alerts/threshold.ts'] });
  });

  it('ignores a later commit that touches only unrelated paths', () => {
    const docs = change('docs', { at: at(20), paths: ['README.md'], keys: [] });
    expect(evaluate(req7, [passOnFix], [fix, docs]).status).toBe('VERIFIED');
  });

  it('ignores a commit made before the verified commit', () => {
    const earlier = change('earlier', { at: at(-30), paths: [GLUCOSE], keys: [] });
    expect(evaluate(req7, [passOnFix], [fix, earlier]).status).toBe('VERIFIED');
  });

  it('compares with the verified commit, not with the time the run was executed', () => {
    // The run finished at minute 30 but it ran on "fix" (minute 0). The
    // refactor at minute 20 was not part of what the run tested.
    const refactor = change('refactor', { at: at(20), paths: [GLUCOSE] });
    const lateRun = run('v1', { tc: 'TC-88', target: 'REQ-7', commit: 'fix', at: at(30) });
    expect(evaluate(req7, [lateRun], [fix, refactor]).status).toBe('STALE');
  });

  it('falls back to the run time when the verified commit is unknown', () => {
    const tagged = change('tagged', { at: at(-60), paths: [GLUCOSE], keys: ['REQ-7'] });
    const unknownCommitRun = run('v1', { tc: 'TC-88', target: 'REQ-7', commit: 'never-reported', at: at(10) });
    const before = change('before', { at: at(5), paths: [GLUCOSE] });
    const after = change('after', { at: at(15), paths: [GLUCOSE] });

    expect(evaluate(req7, [unknownCommitRun], [tagged, before]).status).toBe('VERIFIED');
    expect(evaluate(req7, [unknownCommitRun], [tagged, after]).status).toBe('STALE');
  });

  it('lists every later commit and names the latest one', () => {
    const first = change('first', { at: at(20), paths: [GLUCOSE] });
    const second = change('second', { at: at(40), paths: [GLUCOSE] });
    const result = evaluate(req7, [passOnFix], [second, fix, first]);
    const finding = result.findings[0];
    expect(finding?.explanation).toBe(
      `Code changed by 2 commits, latest ${shortSha(sha('second'))} (${GLUCOSE}), after TC-88 passed on commit ${shortSha(sha('fix'))}.`,
    );
    expect(finding?.evidence.filter((e) => e.type === 'commit').map((e) => (e.type === 'commit' ? e.commitSha : ''))).toEqual([
      sha('first'),
      sha('second'),
    ]);
  });

  it('becomes VERIFIED again after a passing run on the new commit', () => {
    const refactor = change('refactor', { at: at(20), paths: [GLUCOSE] });
    const rerun = run('v2', { tc: 'TC-88', target: 'REQ-7', commit: 'refactor', at: at(30) });
    const result = evaluate(req7, [passOnFix, rerun], [fix, refactor]);
    expect(result.status).toBe('VERIFIED');
    expect(result.findings).toEqual([]);
  });

  it('uses manual include rules and lets exclude rules win', () => {
    const untagged = change('untagged', { at: at(20), paths: ['src/units/potassium.ts', 'src/units/units.md'] });
    const noScope = item('REQ-7', { tcs: ['TC-88'] });
    const included = item('REQ-7', { tcs: ['TC-88'], scope: [{ pattern: 'src/units/', mode: 'include', repo: null }] });
    const excluded = item('REQ-7', {
      tcs: ['TC-88'],
      scope: [
        { pattern: 'src/units/', mode: 'include', repo: null },
        { pattern: 'src/units/**', mode: 'exclude', repo: null },
      ],
    });
    const docsExcluded = item('REQ-7', {
      tcs: ['TC-88'],
      scope: [
        { pattern: 'src/units/', mode: 'include', repo: null },
        { pattern: '**/*.md', mode: 'exclude', repo: null },
      ],
    });

    expect(evaluate(noScope, [passOnFix], [fix, untagged]).status).toBe('VERIFIED');
    expect(evaluate(included, [passOnFix], [fix, untagged]).status).toBe('STALE');
    expect(evaluate(excluded, [passOnFix], [fix, untagged]).status).toBe('VERIFIED');
    expect(evaluate(docsExcluded, [passOnFix], [fix, untagged]).findings[0]?.evidence[0]).toMatchObject({
      paths: ['src/units/potassium.ts'],
    });
  });

  it('keeps inferred scope inside the repository it came from', () => {
    const otherRepo = change('other', { at: at(20), paths: [GLUCOSE], repo: 'labalert-mobile' });
    expect(evaluate(req7, [passOnFix], [fix, otherRepo]).status).toBe('VERIFIED');
  });
});

describe('events with the same time', () => {
  it('uses arrival order when a change has the same commit time as the verified commit', () => {
    const verified = change('fix', { at: at(0), seq: 100, paths: [GLUCOSE], keys: ['REQ-7'] });
    const arrivedLater = change('twin', { at: at(0), seq: 101, paths: [GLUCOSE] });
    const arrivedEarlier = change('twin', { at: at(0), seq: 99, paths: [GLUCOSE] });

    expect(evaluate(req7, [passOnFix], [verified, arrivedLater]).status).toBe('STALE');
    expect(evaluate(req7, [passOnFix], [verified, arrivedEarlier]).status).toBe('VERIFIED');
  });

  it('uses arrival order when a change has the same time as a run on an unknown commit', () => {
    const tagged = change('tagged', { at: at(-60), paths: [GLUCOSE], keys: ['REQ-7'] });
    const unknownCommitRun = run('v1', { tc: 'TC-88', target: 'REQ-7', commit: 'never-reported', at: at(10), seq: 500 });
    const arrivedLater = change('same-minute', { at: at(10), seq: 501, paths: [GLUCOSE] });
    const arrivedEarlier = change('same-minute', { at: at(10), seq: 499, paths: [GLUCOSE] });

    expect(evaluate(req7, [unknownCommitRun], [tagged, arrivedLater]).status).toBe('STALE');
    expect(evaluate(req7, [unknownCommitRun], [tagged, arrivedEarlier]).status).toBe('VERIFIED');
  });

  it('picks the later arrival when two runs carry the same time', () => {
    const pass = run('v1', { tc: 'TC-88', target: 'REQ-7', commit: 'fix', at: at(10), seq: 1 });
    const fail = run('v2', { tc: 'TC-88', target: 'REQ-7', commit: 'fix', at: at(10), seq: 2, result: 'failed' });
    expect(evaluate(req7, [pass, fail], [fix]).status).toBe('UNVERIFIED');
    expect(evaluate(req7, [fail, pass], [fix]).status).toBe('UNVERIFIED');
  });
});

describe('R2 requirement drift', () => {
  it('fires when the text changed after the latest run', () => {
    const edited = item('REQ-7', { tcs: ['TC-88'], fingerprint: FP_V2 });
    const result = evaluate(edited, [passOnFix], [fix]);
    expect(result.status).toBe('STALE');
    expect(ruleIds(result)).toEqual(['R2_REQUIREMENT_DRIFT']);
    expect(result.findings[0]?.evidence[0]).toEqual({ type: 'fingerprint', verified: FP_V1, current: FP_V2 });
    expect(result.findings[0]?.explanation).toContain('The text of REQ-7 changed after TC-88 passed');
  });

  it('clears after a run that verified the new text', () => {
    const edited = item('REQ-7', { tcs: ['TC-88'], fingerprint: FP_V2 });
    const rerun = run('v2', { tc: 'TC-88', target: 'REQ-7', commit: 'fix', at: at(30), fingerprint: FP_V2 });
    expect(evaluate(edited, [passOnFix, rerun], [fix]).status).toBe('VERIFIED');
  });

  it('does not guess when a fingerprint is unknown', () => {
    const unknownNow = item('REQ-7', { tcs: ['TC-88'], fingerprint: null });
    const unknownThen = run('v1', { tc: 'TC-88', target: 'REQ-7', commit: 'fix', at: at(10), fingerprint: null });
    expect(evaluate(unknownNow, [passOnFix], [fix]).status).toBe('VERIFIED');
    expect(evaluate(req7, [unknownThen], [fix]).status).toBe('VERIFIED');
  });

  it('reports code change and text change together', () => {
    const edited = item('REQ-7', { tcs: ['TC-88'], fingerprint: FP_V2 });
    const refactor = change('refactor', { at: at(20), paths: [GLUCOSE] });
    const result = evaluate(edited, [passOnFix], [fix, refactor]);
    expect(result.status).toBe('STALE');
    expect(ruleIds(result)).toEqual(['R1_STALE_VERIFICATION', 'R2_REQUIREMENT_DRIFT']);
  });
});

describe('R3 unverified risk control', () => {
  const rcFix = change('fix', { at: at(0), paths: [GLUCOSE], keys: ['RC-2'] });
  const rcPass = run('v1', { tc: 'TC-88', target: 'RC-2', commit: 'fix', at: at(10) });

  it('does not fire for a validly verified risk control', () => {
    const rc = item('RC-2', { kind: 'RC', tcs: ['TC-88'] });
    const result = evaluate(rc, [rcPass], [rcFix]);
    expect(result.status).toBe('VERIFIED');
    expect(result.findings).toEqual([]);
  });

  it('fires when no test case is linked', () => {
    const result = evaluate(item('RC-2', { kind: 'RC' }));
    expect(result.status).toBe('UNVERIFIED');
    expect(ruleIds(result)).toEqual(['R3_UNVERIFIED_RISK_CONTROL']);
    expect(result.reason).toBe('Risk control RC-2 has no valid verification: no test case is linked.');
  });

  it('fires next to R1 when the only verification is stale, and the status stays STALE', () => {
    const rc = item('RC-2', { kind: 'RC', tcs: ['TC-88'] });
    const refactor = change('refactor', { at: at(20), paths: [GLUCOSE] });
    const result = evaluate(rc, [rcPass], [rcFix, refactor]);
    expect(result.status).toBe('STALE');
    expect(ruleIds(result)).toEqual(['R1_STALE_VERIFICATION', 'R3_UNVERIFIED_RISK_CONTROL']);
    // The reason is the specific cause, not the summary rule.
    expect(result.reason).toContain('Code changed by commit');
    expect(result.findings[1]?.explanation).toBe('Risk control RC-2 has no valid verification: TC-88 is stale.');
  });

  it('requires every linked test case to be valid', () => {
    const rc = item('RC-2', { kind: 'RC', tcs: ['TC-88', 'TC-90'] });
    const result = evaluate(rc, [rcPass], [rcFix]);
    expect(result.status).toBe('UNVERIFIED');
    expect(ruleIds(result)).toEqual(['R3_UNVERIFIED_RISK_CONTROL']);
    expect(result.findings[0]?.explanation).toBe('Risk control RC-2 has no valid verification: TC-90 has no recorded run.');
  });

  it('never raises R4 for a risk control', () => {
    const rc = item('RC-2', { kind: 'RC', tcs: ['TC-88'] });
    expect(ruleIds(evaluate(rc))).not.toContain('R4_MISSING_VERIFICATION');
  });
});

describe('R4 missing verification', () => {
  it('fires when a requirement has no linked test case', () => {
    const result = evaluate(item('REQ-9'));
    expect(result.status).toBe('UNVERIFIED');
    expect(ruleIds(result)).toEqual(['R4_MISSING_VERIFICATION']);
    expect(result.reason).toBe('No test case is linked to REQ-9.');
  });

  it('fires when no linked test case has a run', () => {
    const single = evaluate(item('REQ-9', { tcs: ['TC-1'] }));
    expect(single.findings[0]?.explanation).toBe('TC-1 is linked to REQ-9 but has no recorded run.');

    const several = evaluate(item('REQ-9', { tcs: ['TC-1', 'TC-2'] }));
    expect(several.status).toBe('UNVERIFIED');
    expect(several.findings[0]?.explanation).toBe('None of the 2 test cases linked to REQ-9 has a recorded run.');
  });

  it('fires when only some linked test cases have a run', () => {
    const result = evaluate(item('REQ-7', { tcs: ['TC-88', 'TC-90', 'TC-91'] }), [passOnFix], [fix]);
    expect(result.status).toBe('UNVERIFIED');
    expect(ruleIds(result)).toEqual(['R4_MISSING_VERIFICATION']);
    expect(result.findings[0]?.explanation).toBe(
      'TC-90 and TC-91 have no recorded run (2 of 3 test cases linked to REQ-7).',
    );
  });

  it('does not count a skipped run as a run', () => {
    const skipped = run('v1', { tc: 'TC-88', target: 'REQ-7', commit: 'fix', at: at(10), result: 'skipped' });
    const result = evaluate(req7, [skipped], [fix]);
    expect(result.status).toBe('UNVERIFIED');
    expect(ruleIds(result)).toEqual(['R4_MISSING_VERIFICATION']);
  });
});

describe('R6 failed verification', () => {
  it('fires when a failure follows a pass, even if code also changed', () => {
    const refactor = change('refactor', { at: at(20), paths: [GLUCOSE] });
    const fail = run('v2', { tc: 'TC-88', target: 'REQ-7', commit: 'refactor', at: at(30), result: 'failed' });
    const result = evaluate(req7, [passOnFix, fail], [fix, refactor]);
    expect(result.status).toBe('UNVERIFIED');
    expect(ruleIds(result)).toEqual(['R6_FAILED_VERIFICATION']);
    expect(result.findings[0]?.explanation).toBe(`TC-88 failed on commit ${shortSha(sha('refactor'))} (run ci-v2).`);
  });

  it('clears when a pass follows the failure', () => {
    const fail = run('v0', { tc: 'TC-88', target: 'REQ-7', commit: 'fix', at: at(5), result: 'failed' });
    expect(evaluate(req7, [fail, passOnFix], [fix]).status).toBe('VERIFIED');
  });

  it('keeps an earlier pass when the newest run was skipped', () => {
    const skipped = run('v2', { tc: 'TC-88', target: 'REQ-7', commit: 'fix', at: at(30), result: 'skipped' });
    expect(evaluate(req7, [passOnFix, skipped], [fix]).status).toBe('VERIFIED');
  });
});

describe('several test cases on one requirement', () => {
  const req = item('REQ-7', { tcs: ['TC-88', 'TC-89'] });
  const refactor = change('refactor', { at: at(20), paths: [GLUCOSE] });

  it('is VERIFIED only when every linked test case is valid', () => {
    const second = run('v2', { tc: 'TC-89', target: 'REQ-7', commit: 'fix', at: at(11) });
    const result = evaluate(req, [passOnFix, second], [fix]);
    expect(result.status).toBe('VERIFIED');
    expect(result.reason).toBe('Both linked test cases passed and no relevant change was recorded after them.');
  });

  it('words the verified reason for three or more test cases', () => {
    const three = item('REQ-7', { tcs: ['TC-88', 'TC-89', 'TC-90'] });
    const runs = ['TC-88', 'TC-89', 'TC-90'].map((tc, i) => run(`v${i}`, { tc, target: 'REQ-7', commit: 'fix', at: at(10 + i) }));
    expect(evaluate(three, runs, [fix]).reason).toBe('All 3 linked test cases passed and no relevant change was recorded after them.');
  });

  it('reports only the stale test case when the other was re-run', () => {
    const old = run('v2', { tc: 'TC-89', target: 'REQ-7', commit: 'fix', at: at(11) });
    const rerun = run('v3', { tc: 'TC-88', target: 'REQ-7', commit: 'refactor', at: at(30) });
    const result = evaluate(req, [passOnFix, old, rerun], [fix, refactor]);
    expect(result.status).toBe('STALE');
    expect(result.findings.map((f) => [f.ruleId, f.testCaseKey])).toEqual([['R1_STALE_VERIFICATION', 'TC-89']]);
    expect(result.testCases.map((t) => [t.testCaseKey, t.state])).toEqual([
      ['TC-88', 'VALID'],
      ['TC-89', 'STALE'],
    ]);
  });

  it('puts a failure before staleness', () => {
    const fail = run('v2', { tc: 'TC-89', target: 'REQ-7', commit: 'fix', at: at(11), result: 'failed' });
    const result = evaluate(req, [passOnFix, fail], [fix, refactor]);
    expect(result.status).toBe('UNVERIFIED');
    expect(ruleIds(result)).toEqual(['R6_FAILED_VERIFICATION', 'R1_STALE_VERIFICATION']);
    expect(result.reason).toContain('TC-89 failed');
  });

  it('ignores runs recorded for another work item and runs of unlinked test cases', () => {
    const otherTarget = run('v2', { tc: 'TC-89', target: 'REQ-8', commit: 'fix', at: at(11) });
    const unlinked = run('v3', { tc: 'TC-99', target: 'REQ-7', commit: 'fix', at: at(12), result: 'failed' });
    const result = evaluate(req, [passOnFix, otherTarget, unlinked], [fix]);
    expect(result.testCases.map((t) => [t.testCaseKey, t.state])).toEqual([
      ['TC-88', 'VALID'],
      ['TC-89', 'NO_RUN'],
    ]);
  });

  it('sorts test cases naturally and ignores duplicate links', () => {
    const result = evaluate(item('REQ-7', { tcs: ['TC-10', 'TC-2', 'TC-10'] }));
    expect(result.testCases.map((t) => t.testCaseKey)).toEqual(['TC-2', 'TC-10']);
  });
});

describe('waivers', () => {
  const refactor = change('refactor', { at: at(20), paths: [GLUCOSE] });

  it('lifts the block but keeps the finding and the status visible', () => {
    const before = evaluate(req7, [passOnFix], [fix, refactor]);
    const cause = before.findings[0]?.causeKey ?? '';
    const after = evaluate(req7, [passOnFix], [fix, refactor], {
      waivers: [waiver('w1', 'R1_STALE_VERIFICATION', 'REQ-7', cause)],
    });

    expect(before.blocking).toBe(true);
    expect(after.status).toBe('STALE');
    expect(after.blocking).toBe(false);
    expect(after.findings[0]).toMatchObject({ waived: true, waiverId: 'w1', blocking: false, severity: 'blocker' });
  });

  it('does not cover a new commit that arrives after the waiver', () => {
    const cause = evaluate(req7, [passOnFix], [fix, refactor]).findings[0]?.causeKey ?? '';
    const another = change('another', { at: at(40), paths: [GLUCOSE] });
    const result = evaluate(req7, [passOnFix], [fix, refactor, another], {
      waivers: [waiver('w1', 'R1_STALE_VERIFICATION', 'REQ-7', cause)],
    });
    expect(result.findings[0]).toMatchObject({ waived: false, blocking: true });
    expect(result.blocking).toBe(true);
  });

  it('applies only to the rule and work item it was recorded for', () => {
    const cause = evaluate(req7, [passOnFix], [fix, refactor]).findings[0]?.causeKey ?? '';
    const wrongRule = evaluate(req7, [passOnFix], [fix, refactor], {
      waivers: [waiver('w1', 'R2_REQUIREMENT_DRIFT', 'REQ-7', cause)],
    });
    const wrongItem = evaluate(req7, [passOnFix], [fix, refactor], {
      waivers: [waiver('w1', 'R1_STALE_VERIFICATION', 'REQ-8', cause)],
    });
    expect(wrongRule.blocking).toBe(true);
    expect(wrongItem.blocking).toBe(true);
  });

  it('must cover every blocking finding of a risk control to unblock it', () => {
    const rc = item('RC-2', { kind: 'RC', tcs: ['TC-88'] });
    const rcFix = change('fix', { at: at(0), paths: [GLUCOSE], keys: ['RC-2'] });
    const rcPass = run('v1', { tc: 'TC-88', target: 'RC-2', commit: 'fix', at: at(10) });
    const open = evaluate(rc, [rcPass], [rcFix, refactor]);
    const [stale, unverified] = open.findings;

    const onlyStale = evaluate(rc, [rcPass], [rcFix, refactor], {
      waivers: [waiver('w1', 'R1_STALE_VERIFICATION', 'RC-2', stale?.causeKey ?? '')],
    });
    const both = evaluate(rc, [rcPass], [rcFix, refactor], {
      waivers: [
        waiver('w1', 'R1_STALE_VERIFICATION', 'RC-2', stale?.causeKey ?? ''),
        waiver('w2', 'R3_UNVERIFIED_RISK_CONTROL', 'RC-2', unverified?.causeKey ?? ''),
      ],
    });
    expect(onlyStale.blocking).toBe(true);
    expect(both.blocking).toBe(false);
    expect(both.status).toBe('STALE');
  });
});

describe('severity by safety class', () => {
  const refactor = change('refactor', { at: at(20), paths: [GLUCOSE] });

  it('only warns in class A', () => {
    const result = evaluate(item('REQ-7', { tcs: ['TC-88'], safetyClass: 'A' }), [passOnFix], [fix, refactor]);
    expect(result.status).toBe('STALE');
    expect(result.findings[0]?.severity).toBe('warning');
    expect(result.blocking).toBe(false);
  });

  it('in class B warns for a stale requirement but blocks a stale risk control', () => {
    const req = evaluate(item('REQ-7', { tcs: ['TC-88'], safetyClass: 'B' }), [passOnFix], [fix, refactor]);
    expect(req.blocking).toBe(false);

    const rcFix = change('fix', { at: at(0), paths: [GLUCOSE], keys: ['RC-2'] });
    const rcPass = run('v1', { tc: 'TC-88', target: 'RC-2', commit: 'fix', at: at(10) });
    const rc = evaluate(item('RC-2', { kind: 'RC', tcs: ['TC-88'], safetyClass: 'B' }), [rcPass], [rcFix, refactor]);
    expect(rc.findings.map((f) => [f.ruleId, f.severity])).toEqual([
      ['R1_STALE_VERIFICATION', 'warning'],
      ['R3_UNVERIFIED_RISK_CONTROL', 'blocker'],
    ]);
    expect(rc.blocking).toBe(true);
  });

  it('follows a customised table', () => {
    const table: SeverityTable = {
      ...DEFAULT_SEVERITY_TABLE,
      C: { ...DEFAULT_SEVERITY_TABLE.C, R1_STALE_VERIFICATION: 'warning' },
    };
    const result = evaluate(req7, [passOnFix], [fix, refactor], { severityTable: table });
    expect(result.findings[0]?.severity).toBe('warning');
    expect(result.blocking).toBe(false);
  });
});

describe('empty data and determinism', () => {
  it('handles a work item with no links, runs or changes', () => {
    const result = evaluate(item('REQ-1'));
    expect(result).toMatchObject({ key: 'REQ-1', status: 'UNVERIFIED', blocking: true, testCases: [] });
  });

  it('handles runs without any reported change', () => {
    expect(evaluate(req7, [passOnFix], []).status).toBe('VERIFIED');
  });

  it('gives the same result for any input order and for duplicated changes', () => {
    const first = change('first', { at: at(20), paths: [GLUCOSE] });
    const second = change('second', { at: at(40), paths: [GLUCOSE] });
    const old = run('v0', { tc: 'TC-88', target: 'REQ-7', commit: 'fix', at: at(5), result: 'failed' });
    const a = evaluate(req7, [old, passOnFix], [fix, first, second]);
    const b = evaluate(req7, [passOnFix, old], [second, second, first, fix, fix]);
    expect(b).toEqual(a);
  });
});

describe('R5 untraced change', () => {
  const tracedKeys = new Set(['REQ-7', 'RC-2', 'CR-4']);
  const check = (keys: string[], safetyClass: 'A' | 'B' | 'C' = 'C') =>
    evaluateChange({
      change: change('some-change', { at: at(0), paths: ['a.ts', 'b.ts'], keys }),
      tracedKeys,
      safetyClass,
      waivers: [],
      severityTable: DEFAULT_SEVERITY_TABLE,
    });

  it('fires for a commit without any work item key', () => {
    const finding = check([]);
    expect(finding).toMatchObject({
      ruleId: 'R5_UNTRACED_CHANGE',
      subjectType: 'change',
      severity: 'warning',
      blocking: false,
    });
    expect(finding?.explanation).toBe(`Commit ${shortSha(sha('some-change'))} in ${REPO} does not reference any work item.`);
    expect(finding?.evidence[0]).toMatchObject({ type: 'commit', paths: ['a.ts', 'b.ts'], totalPaths: 2 });
  });

  it('fires when the referenced work items are not requirements, risk controls or change requests', () => {
    expect(check(['OPS-1', 'OPS-2'])?.explanation).toBe(
      `Commit ${shortSha(sha('some-change'))} in ${REPO} references OPS-1 and OPS-2, which is not a requirement, risk control or change request.`,
    );
  });

  it('does not fire when at least one referenced work item is traced', () => {
    expect(check(['OPS-1', 'CR-4'])).toBeNull();
    expect(check(['REQ-7'])).toBeNull();
  });

  it('can be waived and can be made blocking by settings', () => {
    const open = check([]);
    const table: SeverityTable = {
      ...DEFAULT_SEVERITY_TABLE,
      C: { ...DEFAULT_SEVERITY_TABLE.C, R5_UNTRACED_CHANGE: 'blocker' },
    };
    const input = {
      change: change('some-change', { at: at(0), keys: [] }),
      tracedKeys,
      safetyClass: 'C' as const,
      severityTable: table,
    };
    expect(evaluateChange({ ...input, waivers: [] })?.blocking).toBe(true);
    const waived = evaluateChange({
      ...input,
      waivers: [waiver('w1', 'R5_UNTRACED_CHANGE', open?.subjectKey ?? '', open?.causeKey ?? '')],
    });
    expect(waived).toMatchObject({ waived: true, blocking: false });
  });
});
