import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Code,
  Heading,
  HelperMessage,
  Inline,
  Label,
  List,
  ListItem,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Stack,
  Text,
  Textfield,
} from '@forge/react';
import type { GraphDiagnosticsView, GraphTestView } from '../shared/api';
import { call, Count, ErrorState, loadInto, LoadingState, When } from './ui';
import type { Load } from './ui';

/**
 * Settings tab "Teamwork Graph": is the connector sending, and can the app
 * read development evidence back? Each part works on its own; the rest of
 * Still Verified? works without either.
 */

const KIND_LABEL = { 'pull-request': 'pull requests', commit: 'commits', build: 'builds', deployment: 'deployments' } as const;

export const GraphTab = () => {
  const [view, setView] = useState<Load<GraphDiagnosticsView>>({ status: 'loading' });
  const [busy, setBusy] = useState<'resend' | 'key' | 'test' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Uncontrolled fields: a value sent back on every key press through the UI
  // Kit bridge can arrive late and overwrite fast typing. Changing keyField
  // remounts the key field empty after a save.
  const [keyInput, setKeyInput] = useState('');
  const [keyField, setKeyField] = useState(0);
  const [testKey, setTestKey] = useState('');
  const [test, setTest] = useState<GraphTestView | null>(null);
  const reload = useCallback(() => loadInto<GraphDiagnosticsView>('getGraphDiagnostics', setView), []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const run = async (name: 'resend' | 'key' | 'test', action: () => Promise<void>) => {
    setBusy(name);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
    }
  };

  if (view.status === 'loading') return <LoadingState label="Loading the Teamwork Graph status" />;
  if (view.status === 'error') {
    return (
      <ErrorState
        title="The Teamwork Graph status could not be loaded"
        message={view.message}
        forbidden={view.forbidden}
        onRetry={() => void reload()}
      />
    );
  }
  const { data } = view;
  const { connector, query } = data;

  return (
    <Stack space="space.400">
      <Text>
        Still Verified? keeps its own record of commits and test runs. The Teamwork Graph is an addition: the connector
        shares that record with Atlassian search and agents, and the work item panel reads pull requests, commits, builds
        and deployments that other tools linked. If either part is off, verification statuses are unaffected.
      </Text>

      {error !== null && (
        <SectionMessage appearance="error" title="That did not work">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {notice !== null && (
        <SectionMessage appearance="success" title="Done">
          <Text>{notice}</Text>
        </SectionMessage>
      )}

      <Stack space="space.150" alignInline="start">
        <Inline space="space.100" alignBlock="center">
          <Heading as="h3" size="small">
            Connector: sending evidence
          </Heading>
          {connector.connected ? <Lozenge appearance="success">Connected</Lozenge> : <Lozenge>Not connected</Lozenge>}
        </Inline>
        {connector.connected ? (
          <Stack space="space.100" alignInline="start">
            {connector.connectedAt !== null && (
              <Inline space="space.075" alignBlock="center">
                <Text size="small" color="color.text.subtle">
                  Connected
                </Text>
                <When at={connector.connectedAt} />
              </Inline>
            )}
            {connector.lastSync === null ? (
              <Text size="small" color="color.text.subtle">
                Nothing has been sent yet. The first sending starts right after connecting and takes up to a minute.
              </Text>
            ) : (
              <Stack space="space.075">
                <Inline space="space.075" alignBlock="center">
                  <Text weight="medium">Last sending</Text>
                  <When at={connector.lastSync.at} />
                </Inline>
                <Inline space="space.200" alignBlock="center" shouldWrap>
                  <Count value={connector.lastSync.sent} label="objects sent" />
                  <Count value={connector.lastSync.accepted} label="accepted" tone="good" />
                  <Count value={connector.lastSync.rejected} label="rejected" tone="attention" />
                </Inline>
                {connector.lastSync.error !== null && (
                  <Text size="small" color="color.text.subtle">
                    {connector.lastSync.error}
                  </Text>
                )}
              </Stack>
            )}
            <LoadingButton
              isLoading={busy === 'resend'}
              isDisabled={busy !== null}
              onClick={() =>
                void run('resend', async () => {
                  const result = await call<{ queued: boolean }>('resendToGraph');
                  if (!result.ok) throw new Error(result.message);
                  setNotice('All commits and test runs are being sent again. Check back in a minute.');
                })
              }
            >
              Send everything again
            </LoadingButton>
          </Stack>
        ) : (
          <Stack space="space.075">
            <Text>An organization administrator connects it once:</Text>
            <List type="ordered">
              <ListItem>Open admin.atlassian.com, then Apps, Sites, this site, Connected apps.</ListItem>
              <ListItem>Open Still Verified?, View app details, Connections.</ListItem>
              <ListItem>Select Connect next to Still Verified?.</ListItem>
            </List>
            <Text size="small" color="color.text.subtle">
              Everything already recorded is sent right after connecting. Disconnecting removes the sent objects from the
              graph.
            </Text>
          </Stack>
        )}
      </Stack>

      <Stack space="space.150" alignInline="start">
        <Inline space="space.100" alignBlock="center">
          <Heading as="h3" size="small">
            Reading development evidence
          </Heading>
          {query.key !== null ? <Lozenge appearance="success">Set up</Lozenge> : <Lozenge>Not set up</Lozenge>}
        </Inline>
        <Text>
          The work item panel shows development evidence through a query registered for this app in the Teamwork Graph. It
          reads as the person viewing the work item, so everyone sees only what they are allowed to see.
        </Text>
        {query.key !== null && (
          <Inline space="space.075" alignBlock="center" shouldWrap>
            <Text size="small" color="color.text.subtle">
              {query.source === 'setting' ? 'Query key set on this site:' : 'Built-in query key:'}
            </Text>
            <Code>{query.key}</Code>
          </Inline>
        )}
        <Stack space="space.050">
          <Label labelFor="query-key">{query.source === 'setting' ? 'Replace the query key' : 'Use another query key'}</Label>
          <Inline space="space.100" alignBlock="center">
            <Textfield
              key={`query-key-${keyField}`}
              id="query-key"
              name="query-key"
              placeholder="00000000-0000-0000-0000-000000000000"
              onChange={(event) => setKeyInput(event.target.value)}
            />
            <LoadingButton
              isLoading={busy === 'key'}
              isDisabled={busy !== null}
              onClick={() =>
                void run('key', async () => {
                  const result = await call<GraphDiagnosticsView>('saveGraphQueryKey', { key: keyInput });
                  if (!result.ok) throw new Error(result.message);
                  setView({ status: 'ready', data: result.data });
                  setKeyInput('');
                  setKeyField((value) => value + 1);
                  setNotice(keyInput.trim() === '' ? 'The site setting was removed.' : 'The query key was saved.');
                })
              }
            >
              Save
            </LoadingButton>
          </Inline>
          <HelperMessage>
            Only needed after registering a new version of the query in TWG Labs. Save an empty value to go back to the
            built-in key.
          </HelperMessage>
        </Stack>

        <Stack space="space.050">
          <Label labelFor="test-key">Test with a work item</Label>
          <Inline space="space.100" alignBlock="center">
            <Textfield id="test-key" name="test-key" placeholder="LAB-11" onChange={(event) => setTestKey(event.target.value)} />
            <LoadingButton
              isLoading={busy === 'test'}
              isDisabled={busy !== null || testKey.trim() === ''}
              onClick={() =>
                void run('test', async () => {
                  setTest(null);
                  const result = await call<GraphTestView>('testGraphRead', { issueKey: testKey });
                  if (!result.ok) throw new Error(result.message);
                  setTest(result.data);
                })
              }
            >
              Test
            </LoadingButton>
          </Inline>
        </Stack>
        {test !== null && (
          <Stack space="space.075">
            <Inline space="space.100" alignBlock="center">
              <Lozenge appearance={test.echo.ok ? 'success' : 'moved'}>{test.echo.ok ? 'Reachable' : 'Not reachable'}</Lozenge>
              <Text size="small">{test.echo.detail}</Text>
            </Inline>
            {test.read.state === 'not-configured' && <Text size="small">No query key is set up, so nothing was read.</Text>}
            {test.read.state === 'error' && <Text size="small">{test.read.message}</Text>}
            {test.read.state === 'ok' && (
              <Stack space="space.050">
                <Text size="small">
                  {test.read.items.length === 0
                    ? `Nothing is linked to ${test.issueKey} in the graph. If the work item has development data, check that the administrator allowed every Teamwork Graph permission of the app: a missing one gives an empty answer, not an error.`
                    : `Found for ${test.issueKey}:`}
                </Text>
                {test.read.items.length > 0 && (
                  <Inline space="space.200" shouldWrap>
                    {(['pull-request', 'commit', 'build', 'deployment'] as const).map((kind) => (
                      <Count
                        key={kind}
                        value={test.read.state === 'ok' ? test.read.items.filter((item) => item.kind === kind).length : 0}
                        label={KIND_LABEL[kind]}
                      />
                    ))}
                  </Inline>
                )}
              </Stack>
            )}
          </Stack>
        )}
      </Stack>

      {!data.schemaReady && (
        <Text size="small" color="color.text.subtle">
          The app database is still being prepared; sending starts when it is ready.
        </Text>
      )}
      <Button appearance="subtle" onClick={() => void reload()}>
        Refresh
      </Button>
    </Stack>
  );
};
