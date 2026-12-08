import { sql } from '@forge/sql';
import type { UpdateQueryResponse } from '@forge/sql';

/**
 * Thin helpers over Forge SQL. Every statement is parameterised: values never
 * end up inside the SQL text.
 */

export type SqlParam = string | number | null;

/** Forge SQL accepts one statement per call and at most 1 MiB per request. */
const IN_LIST_CHUNK = 400;

/**
 * Forge SQL reports database errors as "Unknown SQL execution error" and puts
 * the database's own message in `context.debug`. This rethrows with that
 * message and the start of the statement, so the logs say what failed. Bound
 * values are never included: they can contain work item data.
 */
const describeSqlError = (error: unknown, statement: string): Error => {
  const details = error as { code?: unknown; context?: { debug?: { sqlMessage?: unknown } } } | null;
  const code = typeof details?.code === 'string' ? details.code : 'UNKNOWN';
  const sqlMessage = details?.context?.debug?.sqlMessage;
  const head = statement.replace(/\s+/g, ' ').trim().slice(0, 80);
  const reason = typeof sqlMessage === 'string' ? sqlMessage : error instanceof Error ? error.message : String(error);
  return new Error(`SQL ${code}: ${reason} [${head}]`);
};

export const query = async <Row>(statement: string, params: readonly SqlParam[] = []): Promise<Row[]> => {
  try {
    const prepared = sql.prepare<Row>(statement);
    const result = await (params.length > 0 ? prepared.bindParams(...params) : prepared).execute();
    return (result.rows ?? []) as Row[];
  } catch (error) {
    throw describeSqlError(error, statement);
  }
};

export const execute = async (statement: string, params: readonly SqlParam[] = []): Promise<UpdateQueryResponse> => {
  try {
    const prepared = sql.prepare<UpdateQueryResponse>(statement);
    const result = await (params.length > 0 ? prepared.bindParams(...params) : prepared).execute();
    return result.rows as UpdateQueryResponse;
  } catch (error) {
    throw describeSqlError(error, statement);
  }
};

/**
 * A LIMIT clause with the number written into the statement. Bound parameters
 * reach the database as JSON numbers; on 8 Dec 2026 the only queries that
 * failed on the test site were the ones with `LIMIT ?`. The value is always an
 * integer chosen by the app, never user input, and is checked here.
 */
export const limitClause = (limit: number): string => {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10_000) throw new Error(`Invalid LIMIT ${limit}`);
  return `LIMIT ${limit}`;
};

export const placeholders = (count: number): string => Array.from({ length: count }, () => '?').join(', ');

export const chunk = <T>(list: readonly T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let i = 0; i < list.length; i += size) chunks.push(list.slice(i, i + size));
  return chunks;
};

/**
 * Runs `SELECT ... WHERE column IN (...)` for a list of any length by splitting
 * it into several statements. `buildStatement` receives the placeholder list.
 */
export const queryIn = async <Row>(
  values: readonly string[],
  buildStatement: (inList: string) => string,
  paramsBefore: readonly SqlParam[] = [],
  paramsAfter: readonly SqlParam[] = [],
): Promise<Row[]> => {
  const unique = [...new Set(values)];
  const rows: Row[] = [];
  for (const part of chunk(unique, IN_LIST_CHUNK)) {
    rows.push(...(await query<Row>(buildStatement(placeholders(part.length)), [...paramsBefore, ...part, ...paramsAfter])));
  }
  return rows;
};

/** Multi-row insert. `rows` are flattened in order; `columnsPerRow` values each. */
export const insertRows = async (
  statementHead: string,
  rows: readonly (readonly SqlParam[])[],
  columnsPerRow: number,
  statementTail = '',
): Promise<void> => {
  const rowsPerStatement = Math.max(1, Math.floor(1000 / columnsPerRow));
  const rowPlaceholder = `(${placeholders(columnsPerRow)})`;
  for (const part of chunk(rows, rowsPerStatement)) {
    const values = part.map(() => rowPlaceholder).join(', ');
    await execute(`${statementHead} VALUES ${values} ${statementTail}`.trim(), part.flat());
  }
};

/** BIGINT columns come back as strings. Our values are epoch-based and fit a JS number. */
export const toNumber = (value: string | number | null | undefined): number => (value == null ? 0 : Number(value));

export const toNullableNumber = (value: string | number | null | undefined): number | null =>
  value == null ? null : Number(value);
