import { describe, expect, it } from 'vitest';
import {
  buildNumberFor,
  buildObject,
  buildObjectId,
  commitObject,
  commitObjectId,
  repositoryObject,
  repositoryObjectId,
} from '../objects';

const LINK = { baseUrl: 'https://example.atlassian.net' };
const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const SHA = '4f2a9c1e7b3d5a6089c1d2e3f4a5b6c7d8e9f0a1';

describe('graph object ids', () => {
  it('are stable, distinct per repository and safe to use as external ids', () => {
    expect(commitObjectId('labalert-core', SHA)).toBe(commitObjectId('labalert-core', SHA.toUpperCase()));
    expect(commitObjectId('labalert-core', SHA)).not.toBe(commitObjectId('labalert-mobile', SHA));
    expect(buildObjectId('labalert-core', 'ci-1')).not.toBe(buildObjectId('labalert-core', 'ci-2'));
    for (const id of [repositoryObjectId('a/b c'), commitObjectId('a', SHA), buildObjectId('a', 'gh-1/attempt 2')]) {
      expect(id).toMatch(/^[a-z]+-[0-9a-f]+$/);
    }
  });

  it('derive a build number from the run id', () => {
    expect(buildNumberFor('labalert-ci-12')).toBe(12);
    expect(buildNumberFor('github-123-2')).toBe(2);
    expect(buildNumberFor('nightly')).toBeGreaterThan(0);
    expect(buildNumberFor('nightly')).toBe(buildNumberFor('nightly'));
  });
});

describe('graph objects', () => {
  it('builds a repository', () => {
    const object = repositoryObject({ repo: 'labalert-core', firstSeenAt: NOW - 1000 }, LINK, NOW);
    expect(object).toMatchObject({
      id: repositoryObjectId('labalert-core'),
      displayName: 'labalert-core',
      updateSequenceNumber: NOW,
      'atlassian:repository': { name: 'labalert-core' },
    });
  });

  it('builds a commit inside its repository, associated with the keys in its message', () => {
    const object = commitObject(
      {
        repo: 'labalert-core',
        commitSha: SHA,
        subject: 'LAB-30 Speed up glucose unit conversion',
        author: 'Sam Rivera (fictional)',
        committedAt: NOW - 5000,
        paths: ['src/units/glucose.ts', 'src/units/convert.ts'],
        issueKeys: ['LAB-30', 'LAB-30', 'LAB-2'],
      },
      LINK,
      NOW,
    );
    expect(object.containerKey).toEqual({ type: 'atlassian:repository', value: { repositoryId: repositoryObjectId('labalert-core') } });
    expect(object.associations?.set[0]).toEqual({ associationType: 'issueIdOrKeys', values: ['LAB-30', 'LAB-2'] });
    expect(object.url).toBe(`https://example.atlassian.net/issues/?jql=${encodeURIComponent('key in (LAB-30, LAB-2) ORDER BY key')}`);
    expect(object['atlassian:commit']).toMatchObject({ hash: SHA, displayId: '4f2a9c1', fileCount: 2 });
  });

  it('leaves out associations for a commit without work item keys', () => {
    const object = commitObject(
      { repo: 'r', commitSha: SHA, subject: '', author: 'a', committedAt: NOW, paths: [], issueKeys: [] },
      LINK,
      NOW,
    );
    expect(object.associations).toBeUndefined();
    expect(object.displayName).toBe('Commit 4f2a9c1');
  });

  it('builds a verification run as a build with test counts', () => {
    const object = buildObject(
      {
        repo: 'labalert-core',
        runId: 'labalert-ci-3',
        commitSha: SHA,
        source: 'demo',
        executedAt: NOW - 100,
        results: [
          { testCaseKey: 'LAB-17', result: 'passed' },
          { testCaseKey: 'LAB-18', result: 'failed' },
          { testCaseKey: 'LAB-19', result: 'skipped' },
        ],
        targetKeys: ['LAB-2', 'LAB-11'],
      },
      LINK,
      NOW,
    );
    expect(object['atlassian:build']).toMatchObject({
      pipelineId: 'demo',
      buildNumber: 3,
      state: 'FAILED',
      testInfo: { totalNumber: 3, numberPassed: 1, numberFailed: 1, numberSkipped: 1 },
      references: [{ commit: { id: SHA } }],
    });
    expect(object.description).toBe('1 of 3 test cases passed on commit 4f2a9c1 (demo).');
    // A run concerns several work items, so it links to all of them, not to the first one.
    expect(decodeURIComponent(object.url)).toBe('https://example.atlassian.net/issues/?jql=key in (LAB-2, LAB-11, LAB-17, LAB-18, LAB-19) ORDER BY key');
    expect(object.associations?.set[0]?.values).toEqual(['LAB-2', 'LAB-11', 'LAB-17', 'LAB-18', 'LAB-19']);
  });
});
