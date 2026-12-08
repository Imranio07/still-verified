#!/usr/bin/env bash
# End-to-end check of the stage 1 core on the test site.
#
# It builds a throw-away git repository with fictional LabAlert commits and
# sends them, with JUnit reports, through examples/ci/send-events.sh. So it
# checks the ingestion endpoint, the rule engine and the CI example script.
#
# Before running:
#   1. Three work items exist and are linked (Relates): a requirement, a risk
#      control and a test case. Defaults below are the ones created on the
#      test site.
#   2. .env.local in the repository root contains two lines:
#        SV_URL=<endpoint from Jira settings > Apps > Still Verified?>
#        SV_TOKEN=<ingestion token from the same page>
#
# Usage: bash scripts/stage1-check.sh [--no-pause]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${ROOT}/.env.local"
if [ ! -f "${ENV_FILE}" ]; then
  echo "Missing ${ENV_FILE}. Create it with SV_URL and SV_TOKEN (see the header of this script)." >&2
  exit 1
fi
set -a
# shellcheck disable=SC1090
. "${ENV_FILE}"
set +a
: "${SV_URL:?SV_URL is empty in .env.local}"
: "${SV_TOKEN:?SV_TOKEN is empty in .env.local}"

REQ="${SV_CHECK_REQ:-SVSPU-4}"
RC="${SV_CHECK_RC:-SVSPU-5}"
TC="${SV_CHECK_TC:-SVSPU-6}"
PAUSE=1
[ "${1:-}" = "--no-pause" ] && PAUSE=0

export SV_URL SV_TOKEN
export SV_REPO="sv-stage1-check"
export SV_SOURCE="stage1-check"
RUN_PREFIX="check-$(date +%s)"

WORK="$(mktemp -d)"
trap 'rm -rf "${WORK}"' EXIT
cd "${WORK}"
git init --quiet
git config user.name "Dana Developer (fictional)"
git config user.email "dana@example.com"
mkdir -p src/units test-results

junit() { # junit <passed|failed>
  local body=""
  [ "$1" = "failed" ] && body='<failure message="expected 99 mg/dL but got 5.5">fictional failure</failure>'
  cat > test-results/junit.xml <<XML
<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="units" tests="2">
    <testcase name="${TC} converts mmol/L to mg/dL" classname="units.glucose">${body}</testcase>
    <testcase name="helper without a work item key" classname="units.misc"/>
  </testsuite>
</testsuites>
XML
}

step() {
  echo
  echo "=== $1"
  echo "    Expected: $2"
}

settle() {
  echo "    Done. Press Refresh on the settings page to see it under Ingestion status."
  if [ "${PAUSE}" = "1" ]; then
    read -r -p "    Press Enter for the next step... " _
  else
    sleep 3
  fi
}

step "1. Commit that references ${REQ} and ${RC}, then a passing run of ${TC}" "${REQ} and ${RC} become VERIFIED"
echo "export const toMgDl = (mmol: number) => mmol * 18;" > src/units/glucose.ts
git add -A && git commit --quiet -m "${REQ} ${RC} Convert glucose from mmol/L to mg/dL before the threshold check"
junit passed
SV_RUN_ID="${RUN_PREFIX}-1" SV_JUNIT="test-results/junit.xml" bash "${ROOT}/examples/ci/send-events.sh"
settle

step "2. Commit without a work item key that changes the same file" "${REQ} and ${RC} become STALE; the commit is reported as untraced"
echo "export const toMgDl = (mmol: number) => Math.round(mmol * 18.016);" > src/units/glucose.ts
git add -A && git commit --quiet -m "Refactor unit converter"
SV_RUN_ID="${RUN_PREFIX}-2" bash "${ROOT}/examples/ci/send-events.sh"
settle

step "3. Failing run of ${TC} on the new commit" "${REQ} and ${RC} become UNVERIFIED"
junit failed
# send-events.sh always sends the commit first; sending it again is safe.
SV_RUN_ID="${RUN_PREFIX}-3" SV_JUNIT="test-results/junit.xml" bash "${ROOT}/examples/ci/send-events.sh"
settle

step "4. Passing run of ${TC} on the new commit" "${REQ} and ${RC} become VERIFIED again"
junit passed
SV_RUN_ID="${RUN_PREFIX}-4" SV_JUNIT="test-results/junit.xml" bash "${ROOT}/examples/ci/send-events.sh"

echo
echo "All four steps were accepted (HTTP 202)."
