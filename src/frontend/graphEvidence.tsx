import React, { useCallback, useEffect, useState } from 'react';
import { Button, Heading, Inline, Link, Lozenge, Spinner, Stack, Text } from '@forge/react';
import type { GraphEvidenceItem, GraphEvidenceView } from '../shared/api';
import { loadInto, relativeTime } from './ui';
import type { Load } from './ui';

/**
 * Development evidence from the Teamwork Graph: pull requests, commits, builds
 * and deployments linked to the work item by any connected tool. Optional by
 * design: the verification status above never depends on it.
 */

const KIND_LABEL: Record<GraphEvidenceItem['kind'], string> = {
  'pull-request': 'Pull request',
  commit: 'Commit',
  build: 'Build',
  deployment: 'Deployment',
};

const statusAppearance = (status: string): 'success' | 'moved' | 'inprogress' | 'default' => {
  const value = status.toUpperCase();
  if (['MERGED', 'SUCCESSFUL', 'PASSED'].includes(value)) return 'success';
  if (['FAILED', 'DECLINED', 'ROLLED_BACK', 'CANCELLED'].includes(value)) return 'moved';
  if (['OPEN', 'IN_PROGRESS', 'PENDING'].includes(value)) return 'inprogress';
  return 'default';
};

const Row = ({ item }: { item: GraphEvidenceItem }) => (
  <Inline space="space.100" alignBlock="center" shouldWrap>
    <Lozenge>{KIND_LABEL[item.kind]}</Lozenge>
    {item.url !== null ? <Link href={item.url} openNewTab>{item.title}</Link> : <Text>{item.title}</Text>}
    {item.status !== null && <Lozenge appearance={statusAppearance(item.status)}>{item.status.replace(/_/g, ' ').toLowerCase()}</Lozenge>}
    {item.at !== null && !Number.isNaN(Date.parse(item.at)) && (
      <Text size="small" color="color.text.subtle">
        {relativeTime(Date.parse(item.at))}
      </Text>
    )}
  </Inline>
);

const LIMIT = 8;

export const GraphEvidence = () => {
  const [view, setView] = useState<Load<GraphEvidenceView>>({ status: 'loading' });
  const [showAll, setShowAll] = useState(false);
  const load = useCallback(() => loadInto<GraphEvidenceView>('getGraphEvidence', setView), []);

  useEffect(() => {
    void load();
  }, [load]);

  // Nothing to show until the evidence query is set up for this app.
  if (view.status === 'ready' && view.data.state === 'not-configured') return null;

  const heading = (
    <Stack space="space.025">
      <Heading as="h4" size="xsmall">
        Development evidence
      </Heading>
      <Text size="small" color="color.text.subtle">
        Linked to this work item in the Teamwork Graph by any connected tool.
      </Text>
    </Stack>
  );

  if (view.status === 'loading') {
    return (
      <Stack space="space.100">
        {heading}
        <Inline space="space.100" alignBlock="center">
          <Spinner size="small" label="Reading the Teamwork Graph" />
          <Text size="small" color="color.text.subtle">
            Reading the Teamwork Graph
          </Text>
        </Inline>
      </Stack>
    );
  }

  const failure = view.status === 'error' ? view.message : view.data.state === 'error' ? view.data.message : null;
  if (failure !== null) {
    return (
      <Stack space="space.100" alignInline="start">
        {heading}
        <Text size="small" color="color.text.subtle">
          {failure} The verification status above does not depend on it.
        </Text>
        <Button appearance="subtle" spacing="compact" onClick={() => void load()}>
          Try again
        </Button>
      </Stack>
    );
  }
  if (view.status !== 'ready' || view.data.state !== 'ok') return null;

  const items = view.data.items;
  return (
    <Stack space="space.100" alignInline="start">
      {heading}
      {items.length === 0 ? (
        <Text size="small" color="color.text.subtle">
          No pull request, commit, build or deployment is linked to this work item in the Teamwork Graph.
        </Text>
      ) : (
        <Stack space="space.075">
          {(showAll ? items : items.slice(0, LIMIT)).map((item, index) => (
            <Row key={`${item.kind}-${index}`} item={item} />
          ))}
        </Stack>
      )}
      {items.length > LIMIT && !showAll && (
        <Button appearance="subtle" spacing="compact" onClick={() => setShowAll(true)}>
          Show all {items.length}
        </Button>
      )}
    </Stack>
  );
};
