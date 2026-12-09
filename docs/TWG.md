# Teamwork Graph in Still Verified?

Still Verified? keeps its own ledger of commits and test runs; verification
statuses are computed from it alone. The Teamwork Graph is used in two optional
ways.

## 1. Sending evidence (connector)

The `graph:connector` module `evidence-connector` sends:

| Object | From | Associated with |
| --- | --- | --- |
| `atlassian:repository` | each repository that reported to the ledger | — |
| `atlassian:commit` | each code-change event | work items whose keys are in the commit message |
| `atlassian:build` | each verification run (one per CI run) | the test cases of the run and the requirements and risk controls they verify |

- An organization administrator connects it once: admin.atlassian.com → Apps →
  Sites → the site → Connected apps → Still Verified? → View app details →
  Connections → Connect.
- Right after connecting, the whole ledger is sent in the background. After
  that, every accepted CI event is sent through the `graph-sync` queue.
- Objects are visible to everyone in the Atlassian workspace
  (`ATLASSIAN_WORKSPACE`), including people who cannot browse the Jira project.
  CI data has no per-project access list to copy. Connect the connector only
  where commit subjects and file paths may be seen by the whole workspace.
- The ledger has no URLs of the source system, so each commit and build links
  to a Jira search for all the work items it concerns. It never links to a
  single work item: a run verifies several, and a `/browse/` link made Query
  Builder show the object as that one work item.
- Test objects (`atlassian:test-run` and others) are not sent: the Teamwork
  Graph API cannot read them and Rovo Search does not index them (spike S3).
- Disconnecting the connector removes everything it sent. Reset demo does not
  remove objects from the graph; later sends update them.

## 2. Reading development evidence (Teamwork Graph API)

The work item panel shows pull requests, commits, builds and deployments that
any connected tool linked to the work item, read as the viewing user.

New apps cannot send raw Cypher. The query below is registered once for this
app and called by its key. A key belongs to the app, not to a site, so the key
built into the code works on every site the app is installed on.

### Registering the query

1. Open TWG Labs Query Builder: https://teamwork-graph.atlassian.com/query-builder
2. Choose the app **Still Verified** (app id
   `ari:cloud:ecosystem::app/ebb675ac-5a15-4964-9857-5f55e7c1d33a`).
3. Name: `still-verified-issue-evidence`.
4. Paste the query:

   ```cypher
   MATCH (item:JiraWorkItem {ari: $issueAri})-[:jira_work_item_links_external_pull_request|jira_work_item_links_external_commit|jira_work_item_links_external_build|jira_work_item_links_external_deployment]->(target)
   RETURN target
   LIMIT 25
   ```

5. Parameter: `issueAri`, type ARI, required. Example:
   `ari:cloud:jira:<cloudId>:issue/<issueId>`.
6. Validate and register. Copy the query key.

The registered key `15f4c11e-ee83-465c-801e-974b43e80261` (9 Dec 2026) is
built into `DEFAULT_EVIDENCE_QUERY_KEY` in `src/services/twgRead.ts`.
An administrator can also paste a key on the settings page, tab Teamwork Graph,
which overrides the built-in one on that site.

### Scopes

`read:graph:issue:jira`, `read:graph:pull-request:external`,
`read:graph:commit:external`, `read:graph:build:external`,
`read:graph:deployment:external`. A scope the administrator did not allow
gives an empty answer, not an error; the settings tab says so.

### Behaviour

- The graph sometimes answers HTTP 200 with `PERMISSION_RATE_LIMITED`
  (`retryable: true`). The app retries after 1, 3 and 6 seconds.
- Builds and deployments both have a `state` field of different enum types.
  GraphQL rejects a query that selects both under the same name, so the query
  aliases them (`buildState`, `deploymentState`). A unit test guards this.
- Answers are cached for 5 minutes per user and work item, never shared
  between users, because the graph filters by the viewer's permissions.
- When the graph is not set up, busy or refusing, the panel says so in one line
  and the verification status is unaffected.
