# Privacy policy: Still Verified?

Last updated: 9 December 2026

Still Verified? is an app for Jira Cloud, built on Atlassian Forge. This page
describes what data the app stores, where it is kept, where it is sent, and how
to remove it.

## In short

- The app runs only on the Atlassian platform. It has no servers of its own and
  makes no requests to services outside Atlassian. The one exception is an
  external MCP client that a user chooses to connect (see below).
- The developer of the app cannot read the data the app stores on your site.
  The developer can read the app's logs, described below.
- The app has no analytics, tracking or advertising, and no data is sold.

## What the app stores

The app stores data per Jira site, in Forge SQL and the Forge Key-Value Store.

| Data | Source | Purpose |
| --- | --- | --- |
| Atlassian account IDs of people who accepted a finding, withdrew an acceptance, requested re-verification, edited the trace scope of a work item, or created the ingestion token | Actions in Jira | Show who decided what and when |
| The rationale text written when accepting a finding | The person accepting | Show why a finding was accepted |
| Keys, IDs, summaries and project keys of tracked work items, the links between them, and a SHA-256 hash of the text of requirements and risk controls | Jira | Work out verification status |
| Repository names, commit hashes and times, commit author names, the first line of each commit message, changed file paths, and the work item keys in commit messages | Your CI | Work out verification status |
| Test results: test case key, result, time, run ID, commit hash and CI source name | Your CI | Work out verification status |
| The ingestion token as a SHA-256 hash, its last four characters, and when and by whom it was created. The token itself is never stored | A Jira administrator | Check CI requests |
| App settings, the outcome of the latest accepted and rejected CI request, and connector status | The app | Settings page |
| Pull requests, commits, builds and deployments read from the Teamwork Graph for a work item (title, link, state), kept for 5 minutes for the user who read them | Teamwork Graph, read as the viewing user | Faster work item panel |

Atlassian stores this data on its own infrastructure, separately for each
installation, in the same location as the data of your Jira site. See
[Forge hosted storage](https://developer.atlassian.com/platform/forge/storage-reference/).

The app also writes to Jira itself. These records are governed by Jira's
permissions:

- a work item property `still-verified` with the verification status of
  requirements and risk controls;
- re-verification work items, created as the person who requested them;
- when an administrator loads the demo: a project, work types, a link type, demo
  work items, and the release check in the demo project's workflow.

## Teamwork Graph

The app sends data to the Atlassian Teamwork Graph only after an organization
administrator connects the app's connector in Atlassian Administration. It then
sends:

- repositories: name;
- commits: hash, first line of the message, author name, changed file paths and
  the work item keys they mention;
- verification runs: run ID, numbers of passed, failed and skipped tests, commit
  hash and CI source name, and the work items the run concerns.

These objects are visible to everyone in your Atlassian workspace, including
people who cannot browse the Jira project. When the connector is disconnected,
Atlassian removes the objects it sent.

## Rovo agent and MCP tools

The Verification Impact Analyst agent runs in Rovo. The app itself calls no
language model. Its actions return data to Rovo for the user who asked.

The MCP tools are off until an administrator turns them on. If a user then
connects an external MCP client, the tool answers go to that client. They can
contain work item keys and summaries, statuses, commit hashes and file paths.
This is the only way app data leaves Atlassian, and only a user can start it.

## Logs

Atlassian keeps app logs, and the developer can read them to fix problems. They
contain work item keys, repository names, counts and error messages. They do not
contain tokens, work item text, commit messages or rationales.

## How to remove data

- **Settings > Apps > Still Verified? > CI ingestion > Repositories > Remove
  data** deletes the commits and test results of one repository and the
  findings they caused. It does not remove objects already sent to the Teamwork
  Graph, and it keeps the records of accepted findings and re-verification
  requests.
- **Reset demo** on the Demo tab deletes the demo commits, test results,
  acceptances and requests. The demo work items stay in Jira; delete the demo
  project in Jira if you no longer need it.
- **Revoke token** on the CI ingestion tab deletes the stored token hash.
- **Disconnecting the connector** makes Atlassian remove the objects the app
  sent to the Teamwork Graph.
- **Uninstalling the app** makes Atlassian delete everything the app stored on
  that site, after a short retention period that allows recovery. See
  [Data lifecycle for Forge-hosted storage](https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/).
  Records the app wrote to Jira, listed above, stay in Jira until you delete
  them.

Account IDs in records of accepted findings and re-verification requests stay
until the app's data is deleted as described above. The app does not use
Atlassian's personal data reporting API.

## Contact

Questions about this policy or the app's data: imrannarbaev77@gmail.com
