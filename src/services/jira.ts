import api, { NeedsAuthenticationError } from '@forge/api';
import type { Route } from '@forge/api';

/**
 * Small wrapper around Jira REST calls that returns the status instead of
 * throwing, so callers can turn a refusal into a clear message. The one error
 * it lets through is "user has not granted access yet": Forge shows its consent
 * prompt only when that error reaches the platform.
 */

export interface JiraResult<T = unknown> {
  ok: boolean;
  status: number;
  data: T | null;
}

/** Either `api.asUser()` or `api.asApp()`. */
type Client = Pick<ReturnType<typeof api.asUser>, 'requestJira'>;

const NEEDS_AUTHENTICATION = 'NEEDS_AUTHENTICATION_ERR';

export const isConsentError = (error: unknown): boolean =>
  error instanceof NeedsAuthenticationError || (error as { name?: string } | null)?.name === NEEDS_AUTHENTICATION;

export const callJira = async <T = unknown>(
  client: Client,
  path: Route,
  options: { method?: string; body?: unknown } = {},
): Promise<JiraResult<T>> => {
  const response = await client.requestJira(path, {
    method: options.method ?? 'GET',
    headers: {
      Accept: 'application/json',
      ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await response.text();
  let data: T | null = null;
  if (text !== '') {
    try {
      data = JSON.parse(text) as T;
    } catch {
      data = null;
    }
  }
  return { ok: response.ok, status: response.status, data };
};

/** Jira's own error text, when the response carries one. Never includes request data. */
export const jiraErrorText = (result: JiraResult): string => {
  const body = result.data as { errorMessages?: unknown; errors?: unknown } | null;
  const messages = Array.isArray(body?.errorMessages) ? body.errorMessages.filter((m): m is string => typeof m === 'string') : [];
  const fieldErrors =
    body?.errors && typeof body.errors === 'object'
      ? Object.values(body.errors as Record<string, unknown>).filter((m): m is string => typeof m === 'string')
      : [];
  const all = [...messages, ...fieldErrors];
  return all.length > 0 ? all.join(' ') : `Jira answered with status ${result.status}.`;
};

/** Plain text as an Atlassian Document Format document, one paragraph per line. */
export const textToAdf = (text: string): unknown => ({
  type: 'doc',
  version: 1,
  content: text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] })),
});
