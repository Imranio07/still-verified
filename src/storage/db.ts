import { sql } from '@forge/sql';
import type { UpdateQueryResponse } from '@forge/sql';

/**
 * Thin helpers over Forge SQL. Every statement is parameterised: values never
 * end up inside the SQL text.
 */

export type SqlParam = string | number | null;

/** Forge SQL accepts one statement per call and at most 1 MiB per request. */
const IN_LIST_CHUNK = 400;

export const query = async <Row>(statement: string, params: readonly SqlParam[] = []): Promise<Row[]> => {
  const prepared = sql.prepare<Row>(statement);
  const result = await (params.length > 0 ? prepared.bindParams(...params) : prepared).execute();
  return (result.rows ?? []) as Row[];
};

export const execute = async (statement: string, params: readonly SqlParam[] = []): Promise<UpdateQueryResponse> => {
  const prepared = sql.prepare<UpdateQueryResponse>(statement);
  const result = await (params.length > 0 ? prepared.bindParams(...params) : prepared).execute();
  return result.rows as UpdateQueryResponse;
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
