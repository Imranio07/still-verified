import { describe, expect, it } from 'vitest';
import { LIMITS, parseIngestRequest, readToken, repoHint } from '../events';
import type { ParseResult, WebTriggerRequest } from '../events';
import { parseJUnit, resultsByIssueKey } from '../junit';
import { extractIssueKeys, isIssueKey } from '../keys';

const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

const json = (body: unknown, headers: Record<string, string[]> = {}): WebTriggerRequest => ({
  method: 'POST',
  headers: { 'Content-Type': ['application/json'], ...headers },
  body: JSON.stringify(body),
});

const parse = (request: WebTriggerRequest): ParseResult => parseIngestRequest(request, NOW);

const expectInvalid = (result: ParseResult, fragment: string): void => {
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.reason).toBe('invalid');
    expect(result.message).toContain(fragment);
  }
};

const commit = (overrides: Record<string, unknown> = {}) => ({
  sha: SHA_A,
  committedAt: '2026-12-08T10:15:00Z',
  author: 'Dana Developer',
  message: 'LAB-7 Fix mmol/L to mg/dL conversion\n\nDetails.',
  paths: ['src/units/glucose.ts'],
  ...overrides,
});

const codeChange = (overrides: Record<string, unknown> = {}) => ({
  type: 'code-change',
  repo: 'labalert-core',
  commits: [commit()],
  ...overrides,
});

const testResult = (overrides: Record<string, unknown> = {}) => ({
  type: 'test-result',
  repo: 'labalert-core',
  commitSha: SHA_A,
  runId: 'pipeline-88',
  results: [{ testCaseKey: 'LAB-21', result: 'passed' }],
  ...overrides,
});

describe('work item keys', () => {
  it('finds unique keys in order and ignores look-alikes', () => {
    expect(extractIssueKeys('LAB-7 and LAB-21, again LAB-7')).toEqual(['LAB-7', 'LAB-21']);
    expect(extractIssueKeys('XLAB-21x lab-3 A-1 LAB-0 LAB-21x LAB_2-5')).toEqual(['LAB_2-5']);
    // A longer project key is its own key, never a shorter one inside it.
    expect(extractIssueKeys('XLAB-21 done')).toEqual(['XLAB-21']);
    expect(extractIssueKeys('feature/LAB-7-glucose-units')).toEqual(['LAB-7']);
    expect(extractIssueKeys('')).toEqual([]);
  });

  it('validates a single key', () => {
    expect(isIssueKey('LAB-21')).toBe(true);
    expect(isIssueKey('LAB-21 ')).toBe(false);
    expect(isIssueKey('lab-21')).toBe(false);
    expect(isIssueKey(21)).toBe(false);
  });
});

describe('JUnit XML', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="units" tests="4">
    <testcase name="LAB-21 converts mmol/L to mg/dL" classname="units.glucose" time="0.01"/>
    <testcase name="LAB-22 rejects unknown unit" classname="units.glucose">
      <failure message="expected error">stack</failure>
    </testcase>
    <testcase name="LAB-23 pending" classname="units.glucose"><skipped/></testcase>
    <testcase name="no key here" classname="units.misc"/>
    <testsuite name="nested">
      <testcase name="rounding" classname="LAB-24.rounding"><error message="boom"/></testcase>
    </testsuite>
  </testsuite>
</testsuites>`;

  it('reads outcomes from nested suites', () => {
    const parsed = parseJUnit(xml);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.testCases.map((t) => [t.name, t.outcome])).toEqual([
        ['LAB-21 converts mmol/L to mg/dL', 'passed'],
        ['LAB-22 rejects unknown unit', 'failed'],
        ['LAB-23 pending', 'skipped'],
        ['no key here', 'passed'],
        ['rounding', 'failed'],
      ]);
      expect(resultsByIssueKey(parsed.testCases)).toEqual([
        { testCaseKey: 'LAB-21', result: 'passed' },
        { testCaseKey: 'LAB-22', result: 'failed' },
        { testCaseKey: 'LAB-23', result: 'skipped' },
        { testCaseKey: 'LAB-24', result: 'failed' },
      ]);
    }
  });

  it('accepts a single <testsuite> root with one test', () => {
    const parsed = parseJUnit('<testsuite><testcase name="LAB-21 ok"/></testsuite>');
    expect(parsed).toEqual({ ok: true, testCases: [{ name: 'LAB-21 ok', classname: '', outcome: 'passed' }] });
  });

  it('combines several tests with the same key: any failure fails, a pass beats a skip', () => {
    const cases = (outcomes: Array<'passed' | 'failed' | 'skipped'>) =>
      outcomes.map((outcome, index) => ({ name: `LAB-21 case ${index}`, classname: '', outcome }));
    expect(resultsByIssueKey(cases(['passed', 'failed', 'passed']))).toEqual([{ testCaseKey: 'LAB-21', result: 'failed' }]);
    expect(resultsByIssueKey(cases(['skipped', 'passed']))).toEqual([{ testCaseKey: 'LAB-21', result: 'passed' }]);
    expect(resultsByIssueKey(cases(['skipped', 'skipped']))).toEqual([{ testCaseKey: 'LAB-21', result: 'skipped' }]);
    expect(resultsByIssueKey(cases(['failed', 'skipped']))).toEqual([{ testCaseKey: 'LAB-21', result: 'failed' }]);
  });

  it('rejects broken XML, other roots and DTD or entity declarations', () => {
    expect(parseJUnit('<testsuite><testcase name="x"></testsuite>').ok).toBe(false);
    expect(parseJUnit('<report><testcase name="LAB-21"/></report>')).toMatchObject({ ok: false });
    expect(parseJUnit('not xml at all').ok).toBe(false);
    const bomb = '<!DOCTYPE t [<!ENTITY a "aaaa">]><testsuite><testcase name="&a;"/></testsuite>';
    expect(parseJUnit(bomb)).toEqual({ ok: false, message: 'JUnit XML must not contain a DOCTYPE or ENTITY declaration.' });
  });
});

describe('code-change events', () => {
  it('accepts a valid event and derives keys and subject from the message', () => {
    const result = parse(json(codeChange()));
    expect(result).toEqual({
      ok: true,
      event: {
        type: 'code-change',
        repo: 'labalert-core',
        source: 'ci',
        commits: [
          {
            commitSha: SHA_A,
            committedAt: Date.UTC(2026, 11, 8, 10, 15, 0),
            author: 'Dana Developer',
            subject: 'LAB-7 Fix mmol/L to mg/dL conversion',
            paths: ['src/units/glucose.ts'],
            issueKeys: ['LAB-7'],
          },
        ],
      },
    });
  });

  it('merges explicit keys with keys from the message, normalizes paths and the hash', () => {
    const result = parse(
      json(
        codeChange({
          source: 'github-actions',
          commits: [
            commit({
              sha: SHA_A.toUpperCase(),
              issueKeys: ['LAB-9'],
              paths: ['./src\\units\\glucose.ts', 'src/units/glucose.ts', '/README.md', ''],
              committedAt: '2026-12-08T16:15:00+06:00',
            }),
          ],
        }),
      ),
    );
    expect(result.ok).toBe(true);
    if (result.ok && result.event.type === 'code-change') {
      expect(result.event.source).toBe('github-actions');
      expect(result.event.commits[0]).toMatchObject({
        commitSha: SHA_A,
        issueKeys: ['LAB-9', 'LAB-7'],
        paths: ['src/units/glucose.ts', 'README.md'],
        committedAt: Date.UTC(2026, 11, 8, 10, 15, 0),
      });
    }
  });

  it('accepts a commit without message, author or paths', () => {
    const result = parse(json(codeChange({ commits: [{ sha: SHA_A, committedAt: '2026-12-08T10:15:00Z' }] })));
    expect(result.ok).toBe(true);
    if (result.ok && result.event.type === 'code-change') {
      expect(result.event.commits[0]).toMatchObject({ author: 'unknown', subject: '', paths: [], issueKeys: [] });
    }
  });

  it('rejects invalid fields with a message that names the field', () => {
    expectInvalid(parse(json(codeChange({ repo: 'bad repo!' }))), '"repo"');
    expectInvalid(parse(json(codeChange({ repo: undefined }))), '"repo"');
    expectInvalid(parse(json(codeChange({ commits: [] }))), '"commits"');
    expectInvalid(parse(json(codeChange({ commits: 'x' }))), '"commits"');
    expectInvalid(parse(json(codeChange({ commits: [commit({ sha: 'abc1234' })] }))), 'full commit hash');
    expectInvalid(parse(json(codeChange({ commits: [commit({ committedAt: '2026-12-08 10:15' })] }))), 'ISO 8601');
    expectInvalid(parse(json(codeChange({ commits: [commit({ committedAt: '2026-12-08T10:15:00' })] }))), 'time zone');
    expectInvalid(parse(json(codeChange({ commits: [commit({ committedAt: 1765188900 })] }))), 'committedAt');
    expectInvalid(parse(json(codeChange({ commits: [commit({ paths: 'src' })] }))), '.paths');
    expectInvalid(parse(json(codeChange({ commits: [commit({ paths: [1] })] }))), '.paths');
    expectInvalid(parse(json(codeChange({ commits: [commit({ paths: ['a\u0000b'] })] }))), 'control characters');
    expectInvalid(parse(json(codeChange({ commits: [commit({ issueKeys: ['nope'] })] }))), '.issueKeys');
    expectInvalid(parse(json(codeChange({ commits: [commit(), commit()] }))), 'more than once');
    expectInvalid(parse(json(codeChange({ source: 'with space' }))), '"source"');
  });

  it('rejects times in the far future or the far past but allows a small clock skew', () => {
    expectInvalid(parse(json(codeChange({ commits: [commit({ committedAt: '2026-12-10T12:00:01Z' })] }))), 'in the future');
    expectInvalid(parse(json(codeChange({ commits: [commit({ committedAt: '1999-12-31T23:59:59Z' })] }))), 'in the past');
    expect(parse(json(codeChange({ commits: [commit({ committedAt: '2026-12-08T13:00:00Z' })] }))).ok).toBe(true);
  });

  it('enforces size limits', () => {
    const many = Array.from({ length: LIMITS.commitsPerEvent + 1 }, (_, i) => commit({ sha: i.toString(16).padStart(40, '0') }));
    expectInvalid(parse(json(codeChange({ commits: many }))), 'more than 100');
    const longPath = 'a'.repeat(LIMITS.pathChars + 1);
    expectInvalid(parse(json(codeChange({ commits: [commit({ paths: [longPath] })] }))), 'longer than');
    const manyPaths = Array.from({ length: LIMITS.pathsPerCommit + 1 }, (_, i) => `f${i}.ts`);
    expectInvalid(parse(json(codeChange({ commits: [commit({ paths: manyPaths })] }))), 'more than 2000 paths');
  });

  it('strips control characters from free text', () => {
    const result = parse(json(codeChange({ commits: [commit({ author: 'Dana\u0007\tDev', message: 'LAB-7 a\u0000b' })] })));
    expect(result.ok).toBe(true);
    if (result.ok && result.event.type === 'code-change') {
      expect(result.event.commits[0]?.author).toBe('Dana  Dev');
      expect(result.event.commits[0]?.subject).toBe('LAB-7 a b');
    }
  });
});

describe('test-result events', () => {
  it('accepts explicit results and defaults the run time to now', () => {
    expect(parse(json(testResult()))).toEqual({
      ok: true,
      event: {
        type: 'test-result',
        repo: 'labalert-core',
        source: 'ci',
        commitSha: SHA_A,
        runId: 'pipeline-88',
        executedAt: NOW,
        results: [{ testCaseKey: 'LAB-21', result: 'passed' }],
      },
    });
  });

  it('accepts JUnit XML inside JSON', () => {
    const result = parse(
      json(
        testResult({
          results: undefined,
          executedAt: '2026-12-08T11:00:00Z',
          junitXml: '<testsuite><testcase name="LAB-21 ok"/><testcase name="LAB-22 bad"><failure/></testcase></testsuite>',
        }),
      ),
    );
    expect(result.ok).toBe(true);
    if (result.ok && result.event.type === 'test-result') {
      expect(result.event.executedAt).toBe(Date.UTC(2026, 11, 8, 11, 0, 0));
      expect(result.event.results).toEqual([
        { testCaseKey: 'LAB-21', result: 'passed' },
        { testCaseKey: 'LAB-22', result: 'failed' },
      ]);
    }
  });

  it('accepts a raw JUnit XML body with metadata in the query string', () => {
    const result = parse({
      method: 'post',
      headers: { 'content-type': ['application/xml; charset=utf-8'] },
      queryParameters: { repo: ['labalert-core'], commit: [SHA_B], runId: ['gh-run-7/attempt-1'], source: ['github-actions'] },
      body: '<testsuites><testsuite><testcase name="LAB-21 ok"/></testsuite></testsuites>',
    });
    expect(result).toEqual({
      ok: true,
      event: {
        type: 'test-result',
        repo: 'labalert-core',
        source: 'github-actions',
        commitSha: SHA_B,
        runId: 'gh-run-7/attempt-1',
        executedAt: NOW,
        results: [{ testCaseKey: 'LAB-21', result: 'passed' }],
      },
    });
  });

  it('rejects invalid input', () => {
    expectInvalid(parse(json(testResult({ results: undefined }))), 'either "results" or "junitXml"');
    expectInvalid(parse(json(testResult({ junitXml: '<testsuite/>' }))), 'either "results" or "junitXml"');
    expectInvalid(parse(json(testResult({ results: [] }))), 'no test result');
    expectInvalid(parse(json(testResult({ results: [{ testCaseKey: 'LAB-21', result: 'ok' }] }))), '.result');
    expectInvalid(parse(json(testResult({ results: [{ testCaseKey: 'x', result: 'passed' }] }))), '.testCaseKey');
    expectInvalid(
      parse(json(testResult({ results: [{ testCaseKey: 'LAB-21', result: 'passed' }, { testCaseKey: 'LAB-21', result: 'failed' }] }))),
      'more than once',
    );
    expectInvalid(parse(json(testResult({ commitSha: 'short' }))), '"commitSha"');
    expectInvalid(parse(json(testResult({ runId: 'has space' }))), '"runId"');
    expectInvalid(parse(json(testResult({ runId: undefined }))), '"runId"');
    expectInvalid(parse(json(testResult({ executedAt: 'yesterday' }))), '"executedAt"');
    expectInvalid(
      parse(json(testResult({ results: undefined, junitXml: '<testsuite><testcase name="no key"/></testsuite>' }))),
      'no test result',
    );
    expectInvalid(parse(json(testResult({ results: undefined, junitXml: '<broken' }))), 'JUnit XML');
    expectInvalid(
      parse({ method: 'POST', headers: { 'Content-Type': ['text/xml'] }, body: '<testsuite><testcase name="LAB-21"/></testsuite>' }),
      '"repo"',
    );
  });
});

describe('request envelope', () => {
  it('rejects other methods, media types, sizes and shapes', () => {
    expect(parse({ ...json(codeChange()), method: 'GET' })).toMatchObject({ ok: false, reason: 'method-not-allowed' });
    expect(parse({ body: '{}' })).toMatchObject({ ok: false, reason: 'method-not-allowed' });
    expect(parse({ method: 'POST', headers: { 'Content-Type': ['text/plain'] }, body: '{}' })).toMatchObject({
      ok: false,
      reason: 'unsupported-media-type',
    });
    expect(parse({ method: 'POST', body: '{}' })).toMatchObject({ ok: false, reason: 'unsupported-media-type' });
    expect(parse({ method: 'POST', headers: { 'Content-Type': ['application/json'] }, body: 'x'.repeat(LIMITS.bodyChars + 1) })).toMatchObject({
      ok: false,
      reason: 'too-large',
    });
    expectInvalid(parse({ method: 'POST', headers: { 'Content-Type': ['application/json'] } }), 'empty');
    expectInvalid(parse({ method: 'POST', headers: { 'Content-Type': ['application/json'] }, body: '{nope' }), 'not valid JSON');
    expectInvalid(parse(json([1, 2])), 'JSON object');
    expectInvalid(parse(json({ type: 'deploy' })), '"type"');
    expectInvalid(parse(json({})), '"type"');
  });

  it('reads the token from headers only', () => {
    expect(readToken({ headers: { Authorization: ['Bearer svt_abc'] } })).toBe('svt_abc');
    expect(readToken({ headers: { authorization: ['bearer   svt_abc'] } })).toBe('svt_abc');
    expect(readToken({ headers: { 'X-SV-Token': [' svt_xyz '] } })).toBe('svt_xyz');
    expect(readToken({ headers: { Authorization: ['Basic abc'] } })).toBeNull();
    expect(readToken({ headers: { Authorization: ['Bearer a b'] } })).toBeNull();
    expect(readToken({ headers: {}, queryParameters: { token: ['svt_abc'] } })).toBeNull();
    expect(readToken({})).toBeNull();
  });
});

describe('repository of a rejected request', () => {
  it('is read from the body or the query string when it is valid', () => {
    expect(repoHint(json({ type: 'code-change', repo: 'labalert-core', commits: 'broken' }))).toBe('labalert-core');
    expect(repoHint({ method: 'POST', queryParameters: { repo: ['labalert-core'] }, body: '<x/>' })).toBe('labalert-core');
  });

  it('is null when missing, malformed or not JSON', () => {
    expect(repoHint(json({ type: 'code-change' }))).toBeNull();
    expect(repoHint(json({ repo: 'bad repo!' }))).toBeNull();
    expect(repoHint({ method: 'POST', body: '{nope' })).toBeNull();
    expect(repoHint({})).toBeNull();
  });
});
