import { getItemsWithOpenFindings, purgeChangeRecords } from '../storage/findings';
import { getIssueKeysUsingRepository, listRepositories, purgeRepository } from '../storage/ledger';
import type { RepositorySummary } from '../storage/ledger';
import { ActionError } from './actions';
import { clearOutcomesFor } from './ingestStatus';
import { recomputeItems } from './recompute';
import { loadSettings } from './settingsStore';

/**
 * Data of one repository can be removed, for example after a pipeline was
 * tested with a sample repository. Work items whose evaluation used that data
 * are evaluated again right away.
 */

export const getRepositories = (): Promise<RepositorySummary[]> => listRepositories();

export const removeRepositoryData = async (repo: unknown, now: number): Promise<{ repo: string; reevaluated: number }> => {
  const known = await listRepositories();
  const target = known.find((entry) => entry.repo === repo);
  if (!target) throw new ActionError('invalid', 'This repository has no data in Still Verified?. Reload the page.');

  // Collected before removal: afterwards nothing links these work items to the repository.
  const affected = new Set([...(await getIssueKeysUsingRepository(target.repo)), ...(await getItemsWithOpenFindings())]);
  await purgeRepository(target.repo);
  await purgeChangeRecords(target.repo);
  await clearOutcomesFor(target.repo);
  const summary = await recomputeItems([...affected], await loadSettings(), now);
  console.log(`repositories: data of one repository removed, ${summary.evaluated} work items re-evaluated`);
  return { repo: target.repo, reevaluated: summary.evaluated };
};
