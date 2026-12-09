# Still Verified?

**Verification freshness for medical device software teams in Jira.**

A test that passed last month proves something only about the code it ran on.
When the code changes afterwards, the trace link in Jira still looks green.
Still Verified? notices that the evidence went out of date, explains why in one
line, and stops the release until the tests have run again.

> Still Verified? is an early-warning layer for developers and QA. It is not a
> validated eQMS and does not replace your quality system or a regulatory
> assessment.

Built with Forge for Jira Cloud, for teams that develop software under IEC 62304.
It runs entirely on Atlassian: no remote servers and no outbound requests.

## What it does

- **Status on every requirement and risk control.** *Verified*, *Stale* or
  *Unverified*, with the reason: "Commit `129581f` changed code covered by this
  risk control after its tests passed." The status is in the right column of the
  work item. The work item
  panel shows the commit, the changed files and the tests that must run again.
- **Release readiness page** per project. Blockers are grouped by the commit that
  caused them, with a matrix of requirements, risk controls, test cases and their
  latest runs. **Export change impact record** gives a Markdown record to copy or
  download.
- **Release check.** A workflow validator stops a release work item (label
  `sv-release`) from moving to Done while the project has blockers. A blocking
  requirement or risk control cannot be closed either.
- **Decisions are recorded.** *Request re-verification* creates a linked task as
  the user, and reuses one that is still open. *Accept with rationale* lifts a
  block for that exact cause. The finding stays visible, with who accepted it and
  when.
- **CI ingestion.** A web trigger with a token accepts commits with their changed
  files, and test results as JSON or JUnit XML. Examples for Bitbucket Pipelines
  and GitHub Actions are in [`examples/ci`](examples/ci).
- **Teamwork Graph.** A connector sends repositories, commits and verification
  runs to the graph, linked to the work items they concern. The panel reads back
  the pull requests, commits, builds and deployments that any connected tool has
  linked to the work item, as the viewing user.
- **Verification Impact Analyst**, a Rovo agent. It explains the evidence chain,
  analyses the impact of a commit, lists what is stale and can request
  re-verification after the user confirms.
- **MCP server for coding agents.** Four read-only tools
  (`what_does_this_file_implement`, `check_freshness`, `list_stale_verifications`,
  `get_evidence_chain`), so an agent knows what a file implements *before* it
  edits it.
- **Demo mode.** One click loads *LabAlert*, a fictional lab-alert product of
  safety class C. Demo events go through the same ingestion and the same engine
  as real CI data. There are no demo branches in the code.

## How this differs

Requirements tools already flag "suspect links" when someone edits the text of a
requirement. Still Verified? starts from the other end:

- **The trigger is the code, not the document.** A commit that touches the files
  of a requirement after its tests passed makes the evidence stale. So does a
  failed run. Text drift is covered too, but it is the secondary rule.
- **Data comes from the dev tools.** Commits and test runs arrive from CI, and the
  app both writes to and reads from the Teamwork Graph.
- **The release is actually blocked** by a Jira workflow validator, not only
  reported.
- **Coding agents get the same context** through MCP, before they change the code.
- **It is a lightweight Jira app**, not an eQMS platform to migrate to. It works
  with the work types and links a team already has.

## Rules

The engine is deterministic: no language model takes part. Same ledger, same
result.

| Rule | Fires when |
| --- | --- |
| R1 Stale verification | After a test case last passed, a commit changed code in the trace scope of the item. |
| R2 Requirement drift | The text of the item changed after its tests last passed. |
| R3 Unverified risk control | A risk control has no valid evidence. |
| R4 Missing verification | A requirement has no test case, or a test case has no run. |
| R5 Untraced change | A commit references no requirement, risk control or change request. |
| R6 Failed verification | The latest run of a linked test case failed. |

What blocks depends on the safety class: in class C, R1 to R4 and R6 block; in
class B, R3 and R6; in class A, nothing. The table is configurable. Trace scope is
inferred from commits that mention the work item key and can be narrowed by hand.
Details and known limits: [`docs/ENGINE.md`](docs/ENGINE.md).

## Architecture

```mermaid
flowchart LR
  CI["CI pipeline<br/>commits, JUnit XML"] -->|token| WT["Web trigger<br/>static responses"]
  JE["Jira events<br/>work items, links"] --> SYNC["Projection<br/>and text fingerprint"]
  WT --> LEDGER[("Forge SQL ledger")]
  SYNC --> LEDGER
  LEDGER --> ENGINE["Rule engine<br/>pure functions"]
  ENGINE --> FINDINGS[("Findings<br/>waivers, requests")]
  FINDINGS --> UI["Panel, right column,<br/>Release readiness, settings"]
  FINDINGS --> VAL["Workflow validator"]
  FINDINGS --> AGENT["Rovo agent and<br/>MCP tools"]
  LEDGER -->|queue| CONN["Teamwork Graph<br/>connector"]
  TWG[("Teamwork Graph")] -->|"read as user"| UI
  CONN --> TWG
```

| Part | Forge feature |
| --- | --- |
| Ledger of work items, links, commits, runs, findings, waivers | Forge SQL, migrations through a queue |
| Ingestion token (hash only) and small state | Key-Value Store, secret storage |
| CI ingestion | `webtrigger` with static responses |
| Projection of work items | `trigger` on Jira issue and link events |
| Screens | UI Kit: `jira:issuePanel`, `jira:issueContext`, `jira:projectPage`, `jira:adminPage`; one small Custom UI frame for copy and download |
| Release check | `jira:workflowValidator` |
| Graph | `graph:connector`; Teamwork Graph API with a persisted query |
| Agent and tools | `rovo:agent`, `action`, `rovo:mcp` |

The engine in `src/engine` has no Forge imports.

## Security and data

- **Data stays on Atlassian.** The app declares no remotes and no egress.
  Teamwork Graph data is read as the viewing user and cached for five minutes
  for that user only.
- **Every screen checks permissions as the user.** Settings need a Jira
  administrator. The panel needs permission to see the work item, and recording a
  decision needs permission to edit it. Release readiness needs permission to
  browse the project. Agent and MCP tools only answer about work items in
  projects the user can browse.
- **Ingestion token.** 256 random bits, shown once. Only its SHA-256 hash is
  stored, in secret storage, and compared in constant time. The token is checked
  before anything else is read. Input is validated and size-limited.
- **No language model decides a status.** The agent explains the findings that
  the engine has already computed.

| Scope | Why |
| --- | --- |
| `read:jira-work` | Read work items, links and the user's permissions |
| `write:jira-work` | Status property, re-verification task, demo work items |
| `manage:jira-configuration` | Demo set-up (project, work types, link type) and connecting the release check to the workflow |
| `storage:app` | Key-Value Store |
| `read/write/delete:object:jira` | Teamwork Graph connector |
| `read:graph:*` (issue, pull request, commit, build, deployment) | Reading development evidence from the Teamwork Graph |

What the app stores and how to remove it: [`PRIVACY.md`](PRIVACY.md).

## Try it

[`docs/TESTING.md`](docs/TESTING.md) walks through the demo in 10 steps, about 10
minutes.

## Development

```sh
npm install
npm run check        # types, unit tests, export frame build
forge lint
forge deploy -e development
```

The Teamwork Graph query and how to register it: [`docs/TWG.md`](docs/TWG.md).

## Status

Built for Codegeist 2026. The LabAlert demo product and all its data are
fictional and contain no patient data.
