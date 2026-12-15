# Overdue claim escalation

The intake Flow sets a review deadline. A separate, optional Scheduled Apex job looks for open claims whose deadline has **already passed**. It changes priority and visibility without resolving the claim or sending business notifications.

| At the start of the daily batch | Result |
| --- | --- |
| Due yesterday or earlier and still open | Set priority to High and mark Escalated. |
| Already High, overdue and unmarked | Mark Escalated once. |
| Already High and marked | Leave the record and version unchanged. |
| Due today, due later, missing a date or resolved | Skip the record. |

The marker remains set when a reviewer resolves a claim. The job never changes owners, deadlines, statuses or notes. If someone later lowers the priority of a marked claim while it is overdue and open, the next run restores High.

## Access and behavior

- The batch runs in system mode across claim owners. No REST, Lightning or Flow action exposes it. Install the schedule using an administrator in an isolated development org containing only synthetic claims.
- The reviewer permission set grants read access to the marker. The existing criteria rule shares High claims with the **ClaimDesk Escalations** public group. It starts empty. Only add designated test reviewers who need those records. Object and field permissions still apply. Other High claims qualify for that rule too.
- The job captures one calendar date per batch. It processes up to 200 rows per transaction and locks each scope before rechecking eligibility. If another reviewer resolves a claim or another batch promotes it first, the stale candidate is skipped.
- Each changed record goes through the normal claim trigger. Its version increments once, so a reviewer holding an older version must refresh. The automation does not create a status-history entry. If a batch scope fails, its writes roll back and eligible claims can be retried on the next run.

## Validate and schedule

Follow [development org setup](setup.md) and deploy the metadata first. Verify the CLI alias refers to your disposable org. Run the isolated Apex tests without installing a persistent schedule.

```sh
sf apex run test --target-org claimdesk-dev --class-names ClaimDeskEscalationTest --result-format human --wait 10
```

The four tests cover date boundaries, already-high and resolved claims, a stale batch scope, repeat processing, a 200-record transaction and repeat scheduling. The intake Flow assigns future due dates, so the tests move their own synthetic deadlines into the past after insert.

To opt in to daily automation, run the following command once.

```sh
sf apex run --target-org claimdesk-dev --file scripts/apex/schedule-escalations.apex
```

The installer creates **ClaimDesk daily escalation** for 06:00 in the scheduling user's Salesforce time zone. Running it again returns the existing job ID. It will not replace or resume a paused schedule. Deployment alone does not schedule anything.

Check **Setup → Scheduled Jobs** for the owner and next execution, and **Setup → Apex Jobs** for batch results and failed scopes. In the same development org, inspect the resulting flags with an administrator account that can read the fields.

```sh
sf data query --target-org claimdesk-dev --query "SELECT Reference__c, Status__c, Review_Due__c, Priority__c, Escalated__c, Version__c FROM Claim__c WHERE Escalated__c = true LIMIT 20"
```

To stop future runs, remove only **ClaimDesk daily escalation** from Scheduled Jobs. This leaves prior changes intact. Review an active batch separately in Apex Jobs.
