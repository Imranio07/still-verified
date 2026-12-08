import { Queue } from '@forge/events';
import { kvs } from '@forge/kvs';
import { applyMigrations, SCHEMA_VERSION } from '../storage/migrations';

/**
 * Database schema lifecycle.
 *
 * Migrations run in a queue consumer, which may take minutes, not in a web
 * trigger or resolver. Every other entry point only checks a version marker
 * and, when the schema is behind, asks for a migration and reports "not ready".
 */

const SCHEMA_VERSION_KEY = 'schema-version';
export const MIGRATION_QUEUE = 'schema-migration';

const RETRY_WINDOW_MS = 60_000;
const RETRY_PAUSE_MS = 3_000;

const queue = new Queue({ key: MIGRATION_QUEUE });

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Read from storage each time: a warm runtime can serve another installation next. */
export const isSchemaReady = async (): Promise<boolean> => {
  const version = await kvs.get<number>(SCHEMA_VERSION_KEY);
  return typeof version === 'number' && version >= SCHEMA_VERSION;
};

export const requestMigration = async (reason: string): Promise<void> => {
  await queue.push({ body: { reason } });
};

/**
 * Applies pending migrations. DDL is rate limited per installation, so a failed
 * attempt is retried for up to a minute before the error is passed on and the
 * queue retries the whole job later.
 */
export const migrate = async (): Promise<void> => {
  const deadline = Date.now() + RETRY_WINDOW_MS;
  let lastError: unknown;
  for (;;) {
    try {
      const applied = await applyMigrations();
      await kvs.set(SCHEMA_VERSION_KEY, SCHEMA_VERSION);
      console.log(`schema: version ${SCHEMA_VERSION} ready, applied now: ${applied.length > 0 ? applied.join(', ') : 'none'}`);
      return;
    } catch (error) {
      lastError = error;
      console.warn(`schema: migration attempt failed: ${error instanceof Error ? error.message : String(error)}`);
      if (Date.now() + RETRY_PAUSE_MS >= deadline) break;
      await sleep(RETRY_PAUSE_MS);
    }
  }
  throw lastError;
};
