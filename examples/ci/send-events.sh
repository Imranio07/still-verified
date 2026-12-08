#!/usr/bin/env bash
# Sends the current commit and a JUnit report to Still Verified?.
#
# Required environment:
#   SV_URL     ingestion endpoint from Jira settings > Apps > Still Verified?
#   SV_TOKEN   ingestion token from the same page (store it as a CI secret)
#   SV_REPO    repository name as it should appear in Jira, for example "labalert-core"
#   SV_RUN_ID  unique id of this CI run, including the attempt number if runs can be retried
# Optional:
#   SV_SOURCE  name of the CI system, default "ci"
#   SV_JUNIT   path to a JUnit XML report; when unset, only the commit is sent
#
# Test cases are matched by the Jira work item key in the test name,
# for example: it("LAB-21 converts mmol/L to mg/dL", ...).
#
# Needs: bash, git, curl, jq. Run from inside the checked-out repository, on the
# branch you release from: Still Verified? orders commits by commit time.
set -euo pipefail

: "${SV_URL:?SV_URL is not set}"
: "${SV_TOKEN:?SV_TOKEN is not set}"
: "${SV_REPO:?SV_REPO is not set}"
: "${SV_RUN_ID:?SV_RUN_ID is not set}"
SV_SOURCE="${SV_SOURCE:-ci}"

sha="$(git rev-parse HEAD)"

post() {
  # Prints the HTTP status. The token goes in a header, never in the URL.
  local status
  status="$(curl --silent --show-error --output /dev/stderr --write-out '%{http_code}' \
    --request POST "$@" --header "Authorization: Bearer ${SV_TOKEN}")"
  echo >&2
  if [ "${status}" != "202" ]; then
    echo "Still Verified? answered HTTP ${status}. The reason is shown in Jira settings > Apps > Still Verified?." >&2
    return 1
  fi
}

# 1. The commit: hash, time, author, message and changed paths.
# quotepath=false keeps non-ASCII file names readable instead of octal-escaped.
paths_json="$(git -c core.quotepath=false diff-tree --no-commit-id --name-only -r --root "${sha}" | jq --raw-input . | jq --slurp .)"
payload="$(jq --null-input \
  --arg repo "${SV_REPO}" \
  --arg source "${SV_SOURCE}" \
  --arg sha "${sha}" \
  --arg committedAt "$(git show --no-patch --format=%cI "${sha}")" \
  --arg author "$(git show --no-patch --format=%an "${sha}")" \
  --arg message "$(git show --no-patch --format=%B "${sha}")" \
  --argjson paths "${paths_json}" \
  '{type: "code-change", repo: $repo, source: $source,
    commits: [{sha: $sha, committedAt: $committedAt, author: $author, message: $message, paths: $paths}]}')"
echo "Sending commit ${sha} to Still Verified?" >&2
post "${SV_URL}" --header 'Content-Type: application/json' --data-binary "${payload}"

# 2. The test results of this commit.
if [ -n "${SV_JUNIT:-}" ]; then
  if [ ! -f "${SV_JUNIT}" ]; then
    echo "JUnit report ${SV_JUNIT} not found." >&2
    exit 1
  fi
  echo "Sending test results from ${SV_JUNIT} to Still Verified?" >&2
  # The report is the request body; the metadata travels in the query string.
  query="$(jq --null-input --raw-output \
    --arg repo "${SV_REPO}" --arg commit "${sha}" --arg runId "${SV_RUN_ID}" --arg source "${SV_SOURCE}" \
    '"repo=\($repo|@uri)&commit=\($commit|@uri)&runId=\($runId|@uri)&source=\($source|@uri)"')"
  post "${SV_URL}?${query}" --header 'Content-Type: application/xml' --data-binary "@${SV_JUNIT}"
fi
