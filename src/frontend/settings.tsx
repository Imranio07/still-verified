import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  ButtonGroup,
  CodeBlock,
  Heading,
  Inline,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  User,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import type { CreatedToken, IngestionView, IngestOutcomeView, ResolverResult } from '../shared/api';

/**
 * Settings page (Jira settings > Apps > Still Verified?).
 * Stage 1 scope: the CI ingestion endpoint, its token and the ingestion status.
 */

type ViewState =
  | { status: 'loading' }
  | { status: 'forbidden'; message: string }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: IngestionView };

type Confirmation = 'replace' | 'revoke' | null;

const formatTime = (at: number): string => new Date(at).toLocaleString();

/**
 * Typed resolver call. Without the rate-limit metadata option the bridge
 * returns the resolver result itself, which is what every call here uses.
 */
const call = async <T,>(functionKey: string): Promise<ResolverResult<T>> =>
  (await invoke(functionKey)) as unknown as ResolverResult<T>;

const sampleCommand = (url: string): string =>
  [
    `curl -X POST "${url}" \\`,
    '  -H "Authorization: Bearer $SV_TOKEN" \\',
    '  -H "Content-Type: application/json" \\',
    "  -d '{",
    '    "type": "code-change",',
    '    "repo": "my-repo",',
    '    "commits": [{',
    '      "sha": "<full 40-character commit hash>",',
    '      "committedAt": "2026-12-08T10:15:00Z",',
    '      "author": "Dana Developer",',
    '      "message": "LAB-7 Fix unit conversion",',
    '      "paths": ["src/units/glucose.ts"]',
    '    }]',
    "  }'",
  ].join('\n');

const Outcome = ({ label, outcome }: { label: string; outcome: IngestOutcomeView }) => (
  <Stack space="space.050">
    <Inline space="space.100" alignBlock="center">
      <Text weight="bold">{label}</Text>
      <Lozenge>{outcome.type}</Lozenge>
      <Text>{formatTime(outcome.at)}</Text>
    </Inline>
    <Text>{outcome.detail}</Text>
  </Stack>
);

const App = () => {
  const [view, setView] = useState<ViewState>({ status: 'loading' });
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation>(null);
  const [created, setCreated] = useState<CreatedToken | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await call<IngestionView>('getIngestion');
      if (result.ok) setView({ status: 'ready', data: result.data });
      else setView({ status: result.code === 'forbidden' ? 'forbidden' : 'error', message: result.message });
    } catch (error) {
      // Also reached while Jira shows the one-time "Allow access" prompt.
      setView({ status: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setActionError(null);
    try {
      await action();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
      setConfirmation(null);
    }
  };

  const createToken = () =>
    run(async () => {
      const result = await call<CreatedToken>('createIngestToken');
      if (!result.ok) throw new Error(result.message);
      setCreated(result.data);
      await load();
    });

  const revokeToken = () =>
    run(async () => {
      const result = await call<{ revoked: true }>('revokeIngestToken');
      if (!result.ok) throw new Error(result.message);
      setCreated(null);
      await load();
    });

  if (view.status === 'loading') {
    return <Spinner size="medium" label="Loading Still Verified? settings" />;
  }

  if (view.status === 'forbidden') {
    return (
      <SectionMessage appearance="warning" title="You do not have access to these settings">
        <Text>{view.message}</Text>
        <Text>Ask a Jira administrator to open this page.</Text>
      </SectionMessage>
    );
  }

  if (view.status === 'error') {
    return (
      <SectionMessage appearance="error" title="The settings could not be loaded">
        <Text>{view.message}</Text>
        <Text>
          If Jira asked you to allow access, accept and select Try again. Otherwise reload the page: the app may still be
          starting after an installation or upgrade.
        </Text>
        <Button onClick={() => void load()}>Try again</Button>
      </SectionMessage>
    );
  }

  const { data } = view;
  const rejectedIsLatest =
    data.lastRejected !== null && (data.lastAccepted === null || data.lastRejected.at > data.lastAccepted.at);

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Heading as="h2">Still Verified? settings</Heading>
        <Text>
          Still Verified? is an early-warning layer: it shows when verification evidence is out of date. It supports your
          quality process and does not replace a validated quality management system.
        </Text>
      </Stack>

      {!data.schemaReady && (
        <SectionMessage appearance="warning" title="The app database is being prepared">
          <Text>
            This normally takes less than a minute after an installation or upgrade. Until it is ready, incoming events
            are answered with status 503 and can be sent again.
          </Text>
          <Button isDisabled={busy} onClick={() => void load()}>
            Check again
          </Button>
        </SectionMessage>
      )}

      <Stack space="space.150">
        <Heading as="h3">CI ingestion</Heading>
        <Text>
          Your CI system reports code changes and test results to the endpoint below. Every request must carry the
          ingestion token in the Authorization header.
        </Text>
        <Text weight="bold">Endpoint</Text>
        <CodeBlock language="text" text={data.webTriggerUrl} />

        {created !== null && (
          <SectionMessage appearance="success" title="Copy the token now">
            <Text>
              This is the only time the token is shown: the app keeps only a hash of it. Store it as a secret in your CI
              system, for example as SV_TOKEN.
            </Text>
            <CodeBlock language="text" text={created.token} />
            <Button onClick={() => setCreated(null)}>Done, I stored the token</Button>
          </SectionMessage>
        )}

        {data.token === null && created === null && (
          <SectionMessage appearance="information" title="No ingestion token yet">
            <Text>Ingestion is closed until you create a token. Requests without a valid token are rejected.</Text>
          </SectionMessage>
        )}

        {data.token !== null && (
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Text>
              Active token ends with <Text as="strong">{data.token.hint}</Text>, created {formatTime(data.token.createdAt)} by
            </Text>
            <User accountId={data.token.createdBy} />
          </Inline>
        )}

        {confirmation === 'replace' && (
          <SectionMessage appearance="warning" title="Replace the token?">
            <Text>
              The current token stops working immediately. CI jobs that still use it are rejected until you update their
              secret.
            </Text>
            <ButtonGroup>
              <Button appearance="warning" isDisabled={busy} onClick={() => void createToken()}>
                Yes, replace it
              </Button>
              <Button isDisabled={busy} onClick={() => setConfirmation(null)}>
                Cancel
              </Button>
            </ButtonGroup>
          </SectionMessage>
        )}

        {confirmation === 'revoke' && (
          <SectionMessage appearance="warning" title="Revoke the token?">
            <Text>Ingestion is closed until you create a new token. Data that was already received stays.</Text>
            <ButtonGroup>
              <Button appearance="danger" isDisabled={busy} onClick={() => void revokeToken()}>
                Yes, revoke it
              </Button>
              <Button isDisabled={busy} onClick={() => setConfirmation(null)}>
                Cancel
              </Button>
            </ButtonGroup>
          </SectionMessage>
        )}

        {confirmation === null && (
          <ButtonGroup>
            {data.token === null ? (
              <Button appearance="primary" isDisabled={busy} onClick={() => void createToken()}>
                Create token
              </Button>
            ) : (
              <>
                <Button isDisabled={busy} onClick={() => setConfirmation('replace')}>
                  Replace token
                </Button>
                <Button isDisabled={busy} onClick={() => setConfirmation('revoke')}>
                  Revoke token
                </Button>
              </>
            )}
          </ButtonGroup>
        )}

        {busy && <Spinner size="small" label="Working" />}
        {actionError !== null && (
          <SectionMessage appearance="error" title="The action failed">
            <Text>{actionError}</Text>
            <Text>Nothing was changed. Try again.</Text>
          </SectionMessage>
        )}
      </Stack>

      <Stack space="space.150">
        <Heading as="h3">Send a test event</Heading>
        <Text>
          Replace the commit hash with a real one and run the command with the token in SV_TOKEN. The endpoint answers
          202 with status "accepted". Ready-made pipeline examples are in the examples/ci folder of the repository.
        </Text>
        <CodeBlock language="shell" text={sampleCommand(data.webTriggerUrl)} />
      </Stack>

      <Stack space="space.150">
        <Heading as="h3">Ingestion status</Heading>
        {data.lastAccepted === null && data.lastRejected === null && (
          <Text>No event has been received yet. Create a token and send the test event above.</Text>
        )}
        {data.lastRejected !== null && rejectedIsLatest && (
          <SectionMessage appearance="warning" title="The latest event was rejected">
            <Outcome label="Rejected" outcome={data.lastRejected} />
            <Text>Fix the request and send it again. Sending an event twice is safe.</Text>
          </SectionMessage>
        )}
        {data.lastAccepted !== null && <Outcome label="Last accepted" outcome={data.lastAccepted} />}
        {data.lastRejected !== null && !rejectedIsLatest && <Outcome label="Last rejected" outcome={data.lastRejected} />}

        {data.counts !== null && (
          <Stack space="space.050">
            <Text weight="bold">In the ledger</Text>
            <Text>
              {data.counts.requirements} requirements, {data.counts.riskControls} risk controls, {data.counts.testCases} test
              cases, {data.counts.changeRequests} change requests
            </Text>
            <Text>
              {data.counts.commits} commits, {data.counts.testRuns} recorded test runs
            </Text>
            <Text>
              {data.counts.openFindings} open findings, {data.counts.blockingFindings} of them blocking
            </Text>
          </Stack>
        )}
        <Button isDisabled={busy} onClick={() => void load()}>
          Refresh
        </Button>
      </Stack>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
