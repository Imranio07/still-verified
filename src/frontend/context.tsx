import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, { Inline, Lozenge, Stack, Text } from '@forge/react';
import { events } from '@forge/bridge';
import type { PanelView } from '../shared/api';
import { STATUS_CHANGED_EVENT } from '../shared/statusEvents';
import {
  AffectsTests,
  BlocksReleaseLozenge,
  CommitCard,
  ErrorState,
  loadInto,
  LoadingState,
  NotReadyState,
  plural,
  StatusLozenge,
} from './ui';
import type { Load } from './ui';

/**
 * Summary in the right column of the issue view: status, the main cause and
 * where to find the full panel. Narrow on purpose; details and actions stay in
 * the Still Verified? panel.
 */

const WHERE_IS_THE_PANEL =
  'Details, test cases and actions: open Still Verified? from the Apps button below the work item title.';

const App = () => {
  const [view, setView] = useState<Load<PanelView>>({ status: 'loading' });
  const reload = useCallback(() => loadInto<PanelView>('getPanel', setView), []);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Reload when the panel on this page records a decision.
  useEffect(() => {
    const subscription = events.on(STATUS_CHANGED_EVENT, async () => {
      await reload();
    });
    return () => {
      void subscription.then((active) => active.unsubscribe()).catch(() => undefined);
    };
  }, [reload]);

  if (view.status === 'loading') return <LoadingState label="Checking evidence" />;
  if (view.status === 'error') {
    return (
      <ErrorState
        title="The status could not be loaded"
        message={view.message}
        forbidden={view.forbidden}
        onRetry={() => void reload()}
      />
    );
  }
  const { data } = view;
  if (data.state === 'not-ready') return <NotReadyState onRetry={() => void reload()} />;
  if (data.state !== 'tracked') {
    return <Text color="color.text.subtle">This work item is not a requirement or risk control.</Text>;
  }

  const { item } = data;
  const open = item.findings.filter((finding) => finding.waiver === null);
  const main = open[0];
  const latestCommit = main?.commits[main.commits.length - 1];
  const validTests = item.testCases.filter((testCase) => testCase.state === 'VALID').length;

  return (
    <Stack space="space.150">
      <Inline space="space.075" alignBlock="center" shouldWrap>
        <StatusLozenge status={item.status} isBold />
        {item.blocking && <BlocksReleaseLozenge />}
        {!item.blocking && open.length === 0 && item.findings.length > 0 && <Lozenge appearance="new">Accepted</Lozenge>}
      </Inline>

      {main === undefined ? (
        <Text>{item.status === 'VERIFIED' ? item.reason : item.headline}</Text>
      ) : (
        <Stack space="space.075">
          <Text weight="bold">{main.ruleName}</Text>
          <Text>{main.explanation}</Text>
          <AffectsTests keys={main.testCaseKeys} />
          {main.note !== null && <Text>{main.note}</Text>}
          {latestCommit !== undefined && <CommitCard commit={latestCommit} maxPaths={2} />}
          {open.length > 1 && (
            <Text size="small" color="color.text.subtle">
              and {plural(open.length - 1, 'more finding')}
            </Text>
          )}
        </Stack>
      )}

      <Text size="small" color="color.text.subtle">
        {item.testCases.length === 0
          ? 'No test case is linked.'
          : `${validTests} of ${plural(item.testCases.length, 'linked test case')} ${validTests === 1 ? 'is' : 'are'} valid.`}
      </Text>
      <Text size="small" color="color.text.subtle">
        {WHERE_IS_THE_PANEL}
      </Text>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
