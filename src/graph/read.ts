/**
 * Reading development evidence from the Teamwork Graph: the query and the
 * parser for its answer. Pure; the service in services/twgRead.ts calls Forge.
 *
 * New apps cannot send raw Cypher. The traversal below is registered once per
 * app in TWG Labs (docs/TWG.md) and called by its query key.
 */

export const EVIDENCE_QUERY_CYPHER = `MATCH (item:JiraWorkItem {ari: $issueAri})-[:jira_work_item_links_external_pull_request|jira_work_item_links_external_commit|jira_work_item_links_external_build|jira_work_item_links_external_deployment]->(target)
RETURN target
LIMIT 25`;

/**
 * Fields come from the Teamwork Graph API reference of each object type.
 * Builds and deployments both have a "state" field, but of different enum
 * types; GraphQL rejects two same-named fields of different types in one
 * selection, so they are aliased.
 */
export const EVIDENCE_QUERY = `
query StillVerified_Evidence($queryKey: String!, $queryParams: CypherRequestParams) {
  customQuery(queryKey: $queryKey, queryParams: $queryParams, first: 25) {
    edges {
      node {
        columns {
          value {
            __typename
            ... on CypherQueryResultNode {
              id
              data {
                __typename
                ... on ExternalPullRequest { displayName title url status lastUpdatedAt }
                ... on ExternalCommit { displayName message url createdAt }
                ... on ExternalBuild { displayName buildState: state url lastUpdatedAt }
                ... on ExternalDeployment { displayName deploymentState: state url lastUpdatedAt }
              }
            }
          }
        }
      }
    }
  }
}`;

export const ECHO_QUERY = 'query StillVerified_Echo { echo(myString: "Still Verified? diagnostics") }';

export type EvidenceKind = 'pull-request' | 'commit' | 'build' | 'deployment';

export interface GraphEvidence {
  kind: EvidenceKind;
  title: string;
  status: string | null;
  url: string | null;
  at: string | null;
}

const KIND_BY_TYPE: Record<string, EvidenceKind> = {
  ExternalPullRequest: 'pull-request',
  ExternalCommit: 'commit',
  ExternalBuild: 'build',
  ExternalDeployment: 'deployment',
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

/** Only http(s) links are kept: the panel renders them as links. */
const safeUrl = (value: unknown): string | null => {
  const url = text(value);
  return url !== null && /^https?:\/\//i.test(url) ? url : null;
};

export type ParsedAnswer =
  | { ok: true; items: GraphEvidence[] }
  | { ok: false; retryable: boolean; code: string; message: string; detail: string };

/**
 * The graph answers HTTP 200 with GraphQL errors when something is wrong,
 * for example PERMISSION_RATE_LIMITED, which is worth retrying.
 */
export const parseEvidenceAnswer = (httpStatus: number, body: unknown): ParsedAnswer => {
  const errors = isRecord(body) && Array.isArray(body.errors) ? body.errors.filter(isRecord) : [];
  if (httpStatus === 429 || httpStatus >= 500) {
    return { ok: false, retryable: true, code: `HTTP_${httpStatus}`, message: 'The Teamwork Graph is busy.', detail: '' };
  }
  if (errors.length > 0) {
    const first = errors[0] as Record<string, unknown>;
    const extensions = isRecord(first.extensions) ? first.extensions : {};
    const classification = typeof extensions.classification === 'string' ? extensions.classification : null;
    const code = typeof extensions.code === 'string' ? extensions.code : (classification ?? 'GRAPHQL_ERROR');
    const retryable = extensions.retryable === true || code === 'PERMISSION_RATE_LIMITED';
    // For the log: GraphQL messages describe the query, not data.
    const detail = (text(first.message) ?? '').slice(0, 300);
    return { ok: false, retryable, code, message: text(first.message) ?? 'The Teamwork Graph returned an error.', detail };
  }
  if (httpStatus !== 200) {
    return { ok: false, retryable: false, code: `HTTP_${httpStatus}`, message: 'The Teamwork Graph refused the request.', detail: '' };
  }

  const data = isRecord(body) && isRecord(body.data) ? body.data : {};
  const query = isRecord(data.customQuery) ? data.customQuery : {};
  const edges = Array.isArray(query.edges) ? query.edges : [];
  const items: GraphEvidence[] = [];
  const seen = new Set<string>();
  for (const edge of edges) {
    const columns = isRecord(edge) && isRecord(edge.node) && Array.isArray(edge.node.columns) ? edge.node.columns : [];
    for (const column of columns) {
      const value = isRecord(column) && isRecord(column.value) ? column.value : null;
      const node = value && isRecord(value.data) ? value.data : null;
      const kind = node ? KIND_BY_TYPE[String(node.__typename)] : undefined;
      if (!node || !kind) continue;
      const id = text(value?.id) ?? `${kind}:${items.length}`;
      if (seen.has(id)) continue;
      seen.add(id);
      items.push({
        kind,
        title: text(node.title) ?? text(node.displayName) ?? text(node.message)?.split('\n')[0] ?? 'Untitled',
        status: text(node.status) ?? text(node.buildState) ?? text(node.deploymentState),
        url: safeUrl(node.url),
        at: text(node.lastUpdatedAt) ?? text(node.createdAt),
      });
    }
  }
  const order: EvidenceKind[] = ['pull-request', 'commit', 'build', 'deployment'];
  items.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || (b.at ?? '').localeCompare(a.at ?? ''));
  return { ok: true, items };
};
