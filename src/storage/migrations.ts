import { migrationRunner } from '@forge/sql';

/**
 * Ledger schema. Rules for changing it:
 *   - never edit a migration that has shipped; add a new one at the end;
 *   - keep every statement idempotent (IF NOT EXISTS), because a run can be retried;
 *   - bump SCHEMA_VERSION with every added migration.
 *
 * Forge SQL has no foreign keys. Rows are tied together by work item key and
 * by change id (`repo@commitSha`).
 */
export const SCHEMA_VERSION = 3;

const MIGRATIONS: ReadonlyArray<readonly [name: string, statement: string]> = [
  [
    'v001_create_trace_items',
    `CREATE TABLE IF NOT EXISTS trace_items (
      issue_key VARCHAR(30) NOT NULL,
      issue_id VARCHAR(30) NOT NULL,
      project_key VARCHAR(20) NOT NULL,
      kind VARCHAR(4) NOT NULL,
      summary VARCHAR(255) NOT NULL,
      safety_class_override CHAR(1) NULL,
      fingerprint CHAR(64) NULL,
      fingerprint_changed_at BIGINT NULL,
      status VARCHAR(12) NULL,
      status_reason TEXT NULL,
      blocking TINYINT NOT NULL DEFAULT 0,
      evaluated_at BIGINT NULL,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (issue_key),
      KEY idx_trace_items_issue_id (issue_id),
      KEY idx_trace_items_project_kind (project_key, kind)
    )`,
  ],
  [
    'v002_create_trace_links',
    `CREATE TABLE IF NOT EXISTS trace_links (
      tc_key VARCHAR(30) NOT NULL,
      target_key VARCHAR(30) NOT NULL,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (tc_key, target_key),
      KEY idx_trace_links_target (target_key)
    )`,
  ],
  [
    'v003_create_scope_rules',
    `CREATE TABLE IF NOT EXISTS scope_rules (
      id BIGINT NOT NULL AUTO_INCREMENT,
      item_key VARCHAR(30) NOT NULL,
      mode VARCHAR(8) NOT NULL,
      repo VARCHAR(200) NULL,
      pattern VARCHAR(500) NOT NULL,
      created_by VARCHAR(128) NOT NULL,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (id),
      KEY idx_scope_rules_item (item_key)
    )`,
  ],
  [
    'v004_create_code_changes',
    `CREATE TABLE IF NOT EXISTS code_changes (
      change_id VARCHAR(265) NOT NULL,
      repo VARCHAR(200) NOT NULL,
      commit_sha VARCHAR(64) NOT NULL,
      committed_at BIGINT NOT NULL,
      seq BIGINT NOT NULL,
      author VARCHAR(200) NOT NULL,
      subject VARCHAR(200) NOT NULL,
      source VARCHAR(50) NOT NULL,
      path_count INT NOT NULL,
      PRIMARY KEY (change_id),
      KEY idx_code_changes_committed (committed_at)
    )`,
  ],
  [
    'v005_create_change_paths',
    `CREATE TABLE IF NOT EXISTS change_paths (
      change_id VARCHAR(265) NOT NULL,
      path_hash CHAR(64) NOT NULL,
      path VARCHAR(500) NOT NULL,
      PRIMARY KEY (change_id, path_hash),
      KEY idx_change_paths_hash (path_hash),
      KEY idx_change_paths_path (path(191))
    )`,
  ],
  [
    'v006_create_change_keys',
    `CREATE TABLE IF NOT EXISTS change_keys (
      issue_key VARCHAR(30) NOT NULL,
      change_id VARCHAR(265) NOT NULL,
      PRIMARY KEY (issue_key, change_id),
      KEY idx_change_keys_change (change_id)
    )`,
  ],
  [
    'v007_create_verifications',
    `CREATE TABLE IF NOT EXISTS verifications (
      id BIGINT NOT NULL AUTO_INCREMENT,
      tc_key VARCHAR(30) NOT NULL,
      target_key VARCHAR(30) NOT NULL,
      repo VARCHAR(200) NOT NULL,
      commit_sha VARCHAR(64) NOT NULL,
      result VARCHAR(8) NOT NULL,
      executed_at BIGINT NOT NULL,
      seq BIGINT NOT NULL,
      run_id VARCHAR(200) NOT NULL,
      source VARCHAR(50) NOT NULL,
      target_fingerprint CHAR(64) NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_verifications_run (repo, run_id, tc_key, target_key, executed_at),
      KEY idx_verifications_target (target_key, tc_key, executed_at)
    )`,
  ],
  [
    'v008_create_waivers',
    `CREATE TABLE IF NOT EXISTS waivers (
      id BIGINT NOT NULL AUTO_INCREMENT,
      rule_id VARCHAR(40) NOT NULL,
      subject_key VARCHAR(265) NOT NULL,
      cause_key CHAR(64) NOT NULL,
      rationale TEXT NOT NULL,
      accepted_by VARCHAR(128) NOT NULL,
      accepted_at BIGINT NOT NULL,
      revoked_by VARCHAR(128) NULL,
      revoked_at BIGINT NULL,
      PRIMARY KEY (id),
      KEY idx_waivers_subject (subject_key)
    )`,
  ],
  [
    'v009_create_findings',
    `CREATE TABLE IF NOT EXISTS findings (
      id BIGINT NOT NULL AUTO_INCREMENT,
      rule_id VARCHAR(40) NOT NULL,
      subject_type VARCHAR(8) NOT NULL,
      subject_key VARCHAR(265) NOT NULL,
      tc_key VARCHAR(30) NULL,
      cause_key CHAR(64) NOT NULL,
      severity VARCHAR(8) NOT NULL,
      safety_class CHAR(1) NOT NULL,
      waiver_id BIGINT NULL,
      blocking TINYINT NOT NULL,
      explanation TEXT NOT NULL,
      evidence MEDIUMTEXT NOT NULL,
      opened_at BIGINT NOT NULL,
      resolved_at BIGINT NULL,
      PRIMARY KEY (id),
      KEY idx_findings_subject (subject_key, resolved_at),
      KEY idx_findings_open (resolved_at, subject_type)
    )`,
  ],
  [
    'v010_create_reverify_requests',
    `CREATE TABLE IF NOT EXISTS reverify_requests (
      id BIGINT NOT NULL AUTO_INCREMENT,
      target_key VARCHAR(30) NOT NULL,
      issue_key VARCHAR(30) NOT NULL,
      requested_by VARCHAR(128) NOT NULL,
      requested_at BIGINT NOT NULL,
      PRIMARY KEY (id),
      KEY idx_reverify_target (target_key, requested_at)
    )`,
  ],
  [
    // What was last written to the work item property that shows the status
    // in the issue view, so the property is only written when it changes.
    'v011_add_trace_items_property_state',
    'ALTER TABLE trace_items ADD COLUMN IF NOT EXISTS property_state VARCHAR(40) NULL',
  ],
];

// Enqueued once per container. Calling `enqueue` on every invocation would
// append the same migrations again to the shared runner.
const runner = MIGRATIONS.reduce((queue, [name, statement]) => queue.enqueue(name, statement), migrationRunner);

/** Applies pending migrations and returns the names of those applied in this call. */
export const applyMigrations = async (): Promise<string[]> => runner.run();

export const listAppliedMigrations = async (): Promise<string[]> => (await runner.list()).map((migration) => migration.name);

export const MIGRATION_NAMES: readonly string[] = MIGRATIONS.map(([name]) => name);
