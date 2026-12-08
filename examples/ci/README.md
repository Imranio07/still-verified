# Sending CI data to Still Verified?

Still Verified? learns about code changes and test results from your CI system.
All data in these examples is fictional.

## What you need

1. In Jira, open **Settings > Apps > Still Verified?**.
2. Copy the **Endpoint** and select **Create token**. The token is shown once.
3. Store both as secrets in your CI system: `SV_URL` and `SV_TOKEN`.

Every request is a `POST` with the header `Authorization: Bearer <token>`.
The endpoint answers `202` with `{"status":"accepted"}`. When a request is
rejected, the exact reason is shown on the settings page under **Ingestion status**.

Sending the same event twice is safe.

## Ready-made files

| File | Use |
| --- | --- |
| [send-events.sh](send-events.sh) | Sends the current commit and a JUnit report. Works in any CI system with bash, git, curl and jq. |
| [bitbucket-pipelines.yml](bitbucket-pipelines.yml) | Bitbucket Pipelines step that runs the script. |
| [github-actions.yml](github-actions.yml) | GitHub Actions workflow that runs the script. |

## How test results are matched

A test is matched to a Jira test case by the work item key in its name or class
name, for example `LAB-21 converts mmol/L to mg/dL`. If several tests carry the
same key, one failure makes the result "failed".

A result is recorded as verification of every requirement and risk control the
test case is linked to **at the time the result arrives**. Link the test case
first, then run the pipeline.

## Event formats

### Code change

`Content-Type: application/json`

```json
{
  "type": "code-change",
  "repo": "labalert-core",
  "source": "github-actions",
  "commits": [
    {
      "sha": "4f2a9c1e7b3d5a6089c1d2e3f4a5b6c7d8e9f0a1",
      "committedAt": "2026-12-08T10:15:00Z",
      "author": "Dana Developer",
      "message": "LAB-7 Fix mmol/L to mg/dL conversion",
      "paths": ["src/units/glucose.ts"]
    }
  ]
}
```

- `sha`: full commit hash (40 or 64 hexadecimal characters).
- `committedAt`: ISO 8601 with a time zone.
- Work item keys are read from `message`. You can also pass `issueKeys`.
- Limits: 100 commits per request, 2000 paths per commit.

### Test result, JUnit XML

`Content-Type: application/xml`, metadata in the query string:

```
POST <endpoint>?repo=labalert-core&commit=<full hash>&runId=github-123-1&source=github-actions
```

The body is the JUnit XML report. `executedAt` is optional and defaults to the
time of arrival.

### Test result, JSON

`Content-Type: application/json`

```json
{
  "type": "test-result",
  "repo": "labalert-core",
  "commitSha": "4f2a9c1e7b3d5a6089c1d2e3f4a5b6c7d8e9f0a1",
  "runId": "github-123-1",
  "executedAt": "2026-12-08T10:20:00Z",
  "results": [{ "testCaseKey": "LAB-21", "result": "passed" }]
}
```

`result` is `passed`, `failed` or `skipped`. Instead of `results` you can send the
report as a string in `junitXml`.

## Good practice

- Report from the branch you release from. Commits are ordered by commit time,
  so commits from unmerged branches would look like later changes.
- Include the attempt number in `runId` when your CI system can re-run a job.
- Keep the token in a secret store. If it leaks, select **Replace token** on the
  settings page: the old token stops working immediately.
