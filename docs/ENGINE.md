# Rule engine v1

Still Verified? is an early-warning layer. The engine tells you when verification
evidence is out of date. It does not decide whether a product is safe, and it does
not replace a validated quality management system.

The engine is deterministic: the same ledger always gives the same result, and no
language model takes part. It lives in `src/engine` as pure functions with no Forge
imports, covered by unit tests (`npm test`).

## What is evaluated

| Role | Meaning |
| --- | --- |
| Requirement (REQ) | A software requirement that must be verified. |
| Risk control (RC) | A risk control measure that must be verified. |
| Test case (TC) | A test that verifies requirements and risk controls through "verifies" links. |
| Change request (CR) | A work item that justifies a code change. |

Each requirement and risk control gets one status:

| Status | Meaning |
| --- | --- |
| Verified | Every linked test case has a latest run that passed, and nothing relevant changed after it. |
| Stale | Every linked test case passed, but code or text changed after at least one of those runs. |
| Unverified | No test case is linked, a linked test case has no run, or a latest run failed. |

A requirement with several test cases is Verified only when **all** of them are valid.

## Rules

| Rule | Fires when |
| --- | --- |
| R1 Stale verification | After the latest passing run of a test case, a commit touched the trace scope of the item. |
| R2 Requirement drift | The text of the item changed after the latest passing run. |
| R3 Unverified risk control | A risk control is not validly verified: no test case, or any linked test case without a valid run. |
| R4 Missing verification | A requirement has no test case, or a linked test case has no recorded run. |
| R5 Untraced change | A commit references no requirement, risk control or change request. |
| R6 Failed verification | The latest run of a linked test case failed. |

R3 accompanies R1, R2 and R6 on risk controls. It exists so that a risk control
without valid evidence can block even where a stale requirement only warns.

### Severity

Severity depends on the safety class of the project, which can be overridden per
work item. The table is configurable.

| Class | Blockers | Warnings |
| --- | --- | --- |
| C | R1, R2, R3, R4, R6 | R5 |
| B | R3, R6 | R1, R2, R4, R5 |
| A | none | all |

Projects without a configured class are treated as class C, the strictest.

### Waivers

A waiver accepts one finding with a rationale, a person and a time. It lifts the
block; the finding and the Stale status stay visible. A waiver covers the exact
cause it was recorded for. A new commit, a new failed run or another text change
is a new cause and is **not** covered.

## Release check

The workflow validator "Still Verified? release check" uses the stored
evaluation. The decision is a pure function (`src/domain/releaseVerdict.ts`):

| Work item | Check ran | Result |
| --- | --- | --- |
| Requirement or risk control that blocks a release | yes | Stopped, with the reason. |
| Labelled `sv-release`, project has blockers | yes | Stopped; the message names up to three blockers and their count. |
| Labelled `sv-release`, no blockers | yes | Passes. |
| Labelled `sv-release` | no (for example the app database is not ready or the evidence cannot be read) | Stopped: "Still Verified? could not check this release: <reason>. Try again or ask your Jira admin." A release must not slip through unchecked. |
| Any other work item | yes or no | Passes. A failure of the check is logged but does not stop work: an early-warning tool must not block a whole project. |

Labels changed on the transition screen count. When the app cannot read the
labels of a work item at all (for example it has no access to the project), it
cannot tell whether the work item is a release and lets it pass; the failure is
logged.

## Trace scope

The trace scope is the set of code paths that belong to a requirement or risk control.

- **Inferred:** every path changed by a commit that references the work item key.
  Inferred paths belong to the repository of that commit.
- **Manual:** include and exclude rules (a path, a directory such as `src/units/`,
  or a glob such as `src/**/*.ts`). Exclude always wins.

## Text fingerprint

The fingerprint is a SHA-256 hash of the summary and the plain text of the
description. Whitespace and formatting are ignored, so making a word bold does not
invalidate a verification; changing a number, a unit or the letter case does.
Attachments and images are not part of the fingerprint.

Each recorded run stores the fingerprint of the text it verified.

## How "after" is decided

The engine has no commit graph. It orders events like this:

1. A commit is "after a run" when its commit time is later than the commit time of
   the commit the run was executed on.
2. If that commit was never reported, the time of the run is used instead.
3. When two times are equal, the event that arrived later counts as later.

## Known limits

Read these before relying on a status.

- **Branches.** Commit time says nothing about ancestry. A commit on an unmerged
  branch that is newer than the tested commit looks like a later change. Report
  commits only from the branch you release from.
- **Rewritten history and wrong clocks.** Rebased or amended commits carry new
  times, and a machine with a wrong clock produces wrong times. Times more than
  24 hours in the future are rejected.
- **Same-second events.** Ties are broken by arrival order, which can differ from
  the real order when two pipelines report at the same moment.
- **Scope is inferred from commit messages.** A commit that references a work item
  and touches many files widens the scope of that item. Narrow it with exclude rules.
  A file that implements a requirement but was never committed with its key is not
  in scope until someone adds an include rule.
- **Links at the time of the run.** A test result is recorded for the items the test
  case is linked to when the result arrives. A link added later shows "no recorded
  run" until the next run.
- **Skipped tests** are not evidence. An earlier pass stays in force, subject to R1 and R2.
- **Moved work items.** When a work item moves to another project its key changes.
  CI data refers to keys, so the item starts without evidence under its new key.
- **R5 has no project.** An untraced commit cannot be assigned to a Jira project, so
  it is reported for the whole site with the default safety class.
- **Passing tests are taken at face value.** The engine does not judge whether a
  test is a meaningful verification of the requirement.
