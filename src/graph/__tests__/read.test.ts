import { describe, expect, it } from 'vitest';
import { EVIDENCE_QUERY, parseEvidenceAnswer } from '../read';

const node = (id: string, data: Record<string, unknown>) => ({
  node: { columns: [{ value: { __typename: 'CypherQueryResultNode', id, data } }] },
});

describe('reading evidence from the graph', () => {
  it('reads pull requests, commits, builds and deployments in that order', () => {
    const body = {
      data: {
        customQuery: {
          edges: [
            node('b1', { __typename: 'ExternalBuild', displayName: 'Verification run ci-3', buildState: 'SUCCESSFUL', url: 'https://x.test/b', lastUpdatedAt: '2026-12-09T10:00:00Z' }),
            node('p1', { __typename: 'ExternalPullRequest', displayName: 'PR 42', title: 'LAB-30 Speed up conversion', status: 'MERGED', url: 'https://x.test/p' }),
            node('c1', { __typename: 'ExternalCommit', displayName: '', message: 'LAB-30 Speed up\n\nDetails', url: 'javascript:alert(1)', createdAt: '2026-12-09T09:00:00Z' }),
            node('d1', { __typename: 'ExternalDeployment', displayName: 'staging #7', deploymentState: 'SUCCESSFUL', url: 'https://x.test/d' }),
            node('p1', { __typename: 'ExternalPullRequest', title: 'duplicate row' }),
            node('o1', { __typename: 'ConfluencePage', title: 'ignored' }),
          ],
        },
      },
    };
    const parsed = parseEvidenceAnswer(200, body);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.items.map((item) => [item.kind, item.title, item.status])).toEqual([
      ['pull-request', 'LAB-30 Speed up conversion', 'MERGED'],
      ['commit', 'LAB-30 Speed up', null],
      ['build', 'Verification run ci-3', 'SUCCESSFUL'],
      ['deployment', 'staging #7', 'SUCCESSFUL'],
    ]);
    // Only http(s) links survive.
    expect(parsed.items[1]?.url).toBeNull();
    expect(parsed.items[0]?.url).toBe('https://x.test/p');
  });

  it('never selects one field name with two different types', () => {
    // Build and deployment states are different enums: an unaliased "state" in both is rejected by GraphQL.
    const stateFields = EVIDENCE_QUERY.match(/(?<![A-Za-z:]\s?)\bstate\b(?!:)/g) ?? [];
    expect(EVIDENCE_QUERY).toContain('buildState: state');
    expect(EVIDENCE_QUERY).toContain('deploymentState: state');
    expect(stateFields.length).toBe(0);
  });

  it('reports an empty graph as an empty list', () => {
    expect(parseEvidenceAnswer(200, { data: { customQuery: { edges: [] } } })).toEqual({ ok: true, items: [] });
    expect(parseEvidenceAnswer(200, { data: null })).toEqual({ ok: true, items: [] });
  });

  it('marks a busy graph as retryable and other errors as final', () => {
    const busy = { errors: [{ message: 'Permission checks are temporarily unavailable', extensions: { code: 'PERMISSION_RATE_LIMITED', statusCode: 503, retryable: true } }] };
    expect(parseEvidenceAnswer(200, busy)).toMatchObject({ ok: false, retryable: true, code: 'PERMISSION_RATE_LIMITED' });
    expect(parseEvidenceAnswer(503, null)).toMatchObject({ ok: false, retryable: true });
    expect(parseEvidenceAnswer(200, { errors: [{ message: 'Unknown query key', extensions: { code: 'NOT_FOUND' } }] })).toMatchObject({
      ok: false,
      retryable: false,
      code: 'NOT_FOUND',
      detail: 'Unknown query key',
    });
    // Validation errors carry a classification instead of a code.
    expect(
      parseEvidenceAnswer(200, { errors: [{ message: "Validation error (FieldsConflict@[customQuery])", extensions: { classification: 'ValidationError' } }] }),
    ).toMatchObject({ ok: false, retryable: false, code: 'ValidationError' });
    expect(parseEvidenceAnswer(403, {})).toMatchObject({ ok: false, retryable: false, code: 'HTTP_403' });
  });
});
