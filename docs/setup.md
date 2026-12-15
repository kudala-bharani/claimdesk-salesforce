# Validate in a development org

Use a disposable Developer Edition org or isolated sandbox with Salesforce API 63.0 or newer. Start with an empty org to avoid collisions with existing `Claim__c` metadata. Use only fictional records. The project deliberately blocks deletion of review history and parent claims with history. Discard the demo org when finished.

## Check the target and run the Apex suite

Install Node.js 22 or 24 and Salesforce CLI. The validation script uses the alias `claimdesk-dev`, checks that the org is a sandbox or Developer Edition, then runs all four Apex test classes with `--dry-run`. The permission tests expect the standard `Minimum Access - Salesforce` profile. In the opened browser, sign in to a disposable development org.

```sh
npm run validate:org -- --login
```

If already authorized under that alias, use `npm run validate:org`. For a sandbox you can first use `sf org login web --alias claimdesk-dev --instance-url https://test.salesforce.com`. Never paste an authorization URL or token into an issue. The script asks the CLI for a coverage summary and JUnit reports under the ignored `coverage/salesforce/` folder. It does not install the app, schedule a job or seed data.

Inspect the component and Apex test results. Only after a successful validation, install into the same disposable org and seed as its administrator.

```sh
sf project deploy start --source-dir force-app --target-org claimdesk-dev \
  --test-level RunSpecifiedTests --tests ClaimDeskControllerTest --tests ClaimDeskRestTest \
  --tests ClaimDeskCoverageTest --tests ClaimDeskEscalationTest --wait 20
sf org assign permset --target-org claimdesk-dev --name ClaimDesk_Reviewer
sf apex run --target-org claimdesk-dev --file scripts/apex/seed.apex
sf org open --target-org claimdesk-dev
```

Open **App Launcher → ClaimDesk → Worklist**. A first run creates 12 claims and 12 history entries. The script skips existing demo references so rerunning leaves reviews intact.

The [policy check](policy.md) needs a Named Credential and the [overdue job](escalations.md) needs a schedule. Configure each separately in your test org. Fresh seeds are due in the future. The web preview includes two fictional overdue claims so visitors can see the escalation state immediately.

## Verify the workflow

- As a reviewer, filter by high priority. Confirm that the due date is one calendar day from creation. A standard claim should have three days. Start a review and check that saving adds a history entry without changing the deadline.
- Open a claim in two tabs. Save in the first tab, then try a different note in the second. Expect a conflict. Refresh the second tab, check the latest status and confirm the unsaved note is still present.
- As an administrator, give a second user the reviewer permission set and a minimum-access profile. Without ownership, hierarchy access or other grants, that user should see no seeded claims. Add the user to the initially empty `ClaimDesk_Escalations` public group. Once sharing recalculates, only high-priority seeded claims should appear. Check that review history follows the parent.
- For [partner intake](api.md), grant a dedicated API-enabled test user both `ClaimDesk_Reviewer` and `ClaimDesk_Integration`. Newly created standard claims are private to their owner unless separately shared. Never put credentials in this repository.
- For Experience Builder, place the LWC on an authenticated page or use `ClaimDeskHost` for an Aura page. Check license, object, class and record access with a test user. Do not give guest users access.

## Optional GitHub deployment

The automatic checks require no org secret. The manual workflow runs only on main. To enable it, configure a protected GitHub environment named `salesforce-development` with a required reviewer, a main-branch restriction and a secret named `SF_DEV_AUTH_URL` containing the disposable org's Salesforce CLI authorization URL. Treat the URL as a credential and revoke it after use.

Use **Validate or deploy to a development org** with the default **validate** mode first. The job checks the org type, then performs a dry run with all four Apex test classes. **deploy** installs metadata and runs the same tests. Assign permissions and seed separately. No live Salesforce environment or Experience Cloud site is bundled with this project.
