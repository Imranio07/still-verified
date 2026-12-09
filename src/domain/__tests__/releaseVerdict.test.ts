import { describe, expect, it } from 'vitest';
import { decideTransition } from '../releaseVerdict';
import type { ReleaseFindings } from '../releaseVerdict';

const base: ReleaseFindings = {
  issueKey: 'LAB-32',
  projectKey: 'LAB',
  isRelease: true,
  selfBlocking: null,
  blockers: { keys: [], total: 0 },
  failure: null,
};

describe('release check verdict', () => {
  it('lets a release move on when nothing blocks it', () => {
    expect(decideTransition(base)).toEqual({ result: true });
  });

  it('stops a release while its project has blockers and names them', () => {
    expect(decideTransition({ ...base, blockers: { keys: ['LAB-2', 'LAB-11'], total: 2 } })).toEqual({
      result: false,
      errorMessage: 'Still Verified?: 2 work items block this release: LAB-2, LAB-11. See Release readiness in project LAB.',
    });
    expect(decideTransition({ ...base, blockers: { keys: ['LAB-2', 'LAB-5', 'LAB-11'], total: 5 } })).toMatchObject({
      errorMessage: expect.stringContaining('5 work items block this release: LAB-2, LAB-5, LAB-11 and 2 more.'),
    });
    expect(decideTransition({ ...base, blockers: { keys: ['LAB-2'], total: 1 } })).toMatchObject({
      errorMessage: expect.stringContaining('1 work item blocks this release: LAB-2.'),
    });
  });

  it('stops a release when the check itself fails', () => {
    expect(decideTransition({ ...base, blockers: null, failure: 'the app database is still being prepared' })).toEqual({
      result: false,
      errorMessage:
        'Still Verified? could not check this release: the app database is still being prepared. Try again or ask your Jira admin.',
    });
  });

  it('lets other work items through when the check fails, including when it is unknown whether they are releases', () => {
    expect(decideTransition({ ...base, isRelease: false, blockers: null, failure: 'the evidence could not be read' })).toEqual({ result: true });
    expect(decideTransition({ ...base, isRelease: null, blockers: null, failure: 'the labels could not be read' })).toEqual({ result: true });
  });

  it('ignores project blockers for work items that are not releases', () => {
    expect(decideTransition({ ...base, isRelease: false, blockers: { keys: ['LAB-2'], total: 1 } })).toEqual({ result: true });
  });

  it('stops a requirement or risk control that blocks a release itself', () => {
    const verdict = decideTransition({
      ...base,
      issueKey: 'LAB-11',
      isRelease: false,
      selfBlocking: { reason: 'Code changed by commit e0c8719 after LAB-17 passed.' },
    });
    expect(verdict).toEqual({
      result: false,
      errorMessage:
        'Still Verified?: LAB-11 blocks a release. Code changed by commit e0c8719 after LAB-17 passed. Open Still Verified? on this work item to request re-verification or to accept the findings with a rationale.',
    });
  });
});
