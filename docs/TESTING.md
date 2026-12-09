# Testing Still Verified?

About 10 minutes. You need a Jira Cloud site where you are a site administrator.
Rovo is needed only for step 8. Everything else works without it.

The demo product, LabAlert, is fictional. It contains no patient data. All demo
events go through the same ingestion and the same rule engine as real CI events.

## Steps

1. **Install.** Open the installation link, choose your site and **Jira**, and
   accept the permissions.

2. **Load the demo.** In Jira, open **Settings (gear) > Apps > Still Verified?**.
   On the **Demo** tab, click **Load demo project**. It creates the project
   *LabAlert* (key `LAB`, or `LABA` if `LAB` is taken) with requirements, risk
   controls, test cases, and a history of commits and passing test runs. It also
   adds the release check to the project workflow. All items are **Verified**.
   This takes about a minute.

3. **Open the key risk control.** Open *Check the glucose unit before comparing
   with the threshold* (a link is on the Demo tab). The right column shows
   **Still Verified?** with **Verified**. For details and actions, open
   **Still Verified?** from the **Apps** button under the work item title.

4. **Change the code.** Back on the Demo tab, click **Simulate code change to unit
   converter**. This sends one commit through the ingestion web trigger: it changes
   `src/units/convert.ts` and `src/units/glucose.ts` after the tests last passed.
   Reload the risk control. It is now **Stale** and **Blocks release**. The panel
   shows the commit, the changed files and the two test cases that must run again.

5. **See the release impact.** In project *LabAlert*, open **Release readiness**
   in the project sidebar (under Apps). The banner names the commit and every
   requirement and risk control it affected. **Export change impact record**
   gives a Markdown record you can copy or download.

6. **Try to release.** Open *Release LabAlert 2.1* and move it to **Done**. Jira
   refuses: the release check lists the blocking work items.

7. **Act on it.** On the risk control, click **Request re-verification**. A linked
   task is created as you. Clicking it again links to the same open task instead
   of creating a second one. (Or use **Accept with rationale** to lift the block
   with a written reason. The finding stays visible, and **Withdraw** brings the
   block back.)

8. **Ask the agent (needs Rovo).** Open Rovo Chat, choose **Verification Impact
   Analyst**, and pick *"What is stale in this project and what blocks the
   release?"* (name the project `LAB` if it asks). Then ask *"What else did that
   commit affect?"* It names the commit, the files, the affected work items and
   the tests to run again. It can also create a re-verification request, after
   you confirm. Rovo may answer in the language of your Atlassian profile, even
   when you ask in English.

9. **Re-run the tests.** On the Demo tab, click **Simulate test re-run**. The
   risk control is **Verified** again, Release readiness has no blockers, and
   *Release LabAlert 2.1* can move to **Done**.

10. **Optional: administrator switches.** These are off until an administrator
    turns them on in **admin.atlassian.com > Apps > Sites > your site > Connected
    apps > Still Verified? > View app details**:
    - **Connections > Connect** sends commits and test runs to the Teamwork Graph.
      The panel then shows **Development evidence** read back from the graph.
    - **Tools** turns on the MCP server for coding agents. Connect an MCP client to
      `https://mcp.atlassian.com/forge/ebb675ac-5a15-4964-9857-5f55e7c1d33a` and
      ask *"What does src/units/glucose.ts implement?"*

**Reset demo** on the Demo tab returns everything to the starting point, so you
can run the steps again.

## Sending real CI data

On **Settings > Apps > Still Verified? > CI ingestion**, create a token and copy
the web trigger URL. `examples/ci/` has a script and ready-made steps for
Bitbucket Pipelines and GitHub Actions. They send commits with their changed
files, and JUnit XML test results. A test is matched to its Jira test case by the
work item key in the test name.
