# ClaimDesk for Salesforce

[**Open the interactive demo**](https://kudala-bharani.github.io/claimdesk-salesforce/) · [Offline copy](https://github.com/kudala-bharani/claimdesk-salesforce/raw/refs/heads/main/docs/ClaimDesk_Preview.zip) · [Salesforce setup](docs/setup.md) · [Partner API](docs/api.md) · [Test runs](https://github.com/kudala-bharani/claimdesk-salesforce/actions/workflows/checks.yml)

An insurance reviewer can find the oldest overdue claim, check a sample policy and record a decision. If a second reviewer saves first, ClaimDesk keeps the original draft and asks the reviewer to reconcile the change. An external partner can also submit a claim or check its status through Apex REST.

[![ClaimDesk worklist showing overdue claims and a sample policy response](docs/worklist.png)](https://kudala-bharani.github.io/claimdesk-salesforce/)

## Try it in a minute

The browser demo runs the actual Lightning Web Component with adapted controls, a simulated Apex service and 12 synthetic claims. It starts with two overdue cases. No sign-in is required. Use fictional notes only. Changes stay in memory until you reload or reset.

1. **Check a policy.** Open CD-DEMO-1001 and run the policy check. The hosted demo fetches a [public JSON snapshot](https://kudala-bharani.github.io/claimdesk-salesforce/policies/DEMO-1001.json). Try CD-DEMO-1003 for an expired policy or CD-DEMO-1006 for a missing policy. Policy status never decides a claim.
2. **Test the queue.** On CD-DEMO-1001, choose **In Review** and type “Checking the submitted documents”. Go to the next page, refresh and return. The note should still be there. Save and check the history.
3. **Simulate two reviewers.** Choose **Resolved**, enter a new note and check **Simulate a conflict on next save**. Save, then refresh. Read the second reviewer's decision before choosing a new status. The pending note survives.
4. **Check the totals.** Resolve an overdue claim from In Review. Open and overdue counts fall and the resolved count rises. The totals reflect all visible claims, independent of queue filters. The Escalated only filter includes historical escalations, even after resolution.

## Design decisions

| Problem | Implementation |
| --- | --- |
| An older urgent record could disappear once 200 newer claims arrived. | The [Apex controller](force-app/main/default/classes/ClaimDeskController.cls) searches and filters in user mode before sorting by deadline and record ID. It returns six records and a cursor. An independent access check keeps drafts for off-page records and discards them if access is lost. |
| Concurrent edits could overwrite a decision. | [The worklist](force-app/main/default/lwc/claimDesk) and [the API](docs/api.md) submit an expected version. Apex locks the record before comparing versions. A stale request cannot write a duplicate audit entry. |
| A partner may retry intake or submit a partial request. | A unique external reference and strict validation protect intake. The [Node client](scripts/partner-demo.mjs) creates a fictional claim, submits a review and verifies it with a separate read. |
| Overdue cases need a reviewer. | A before-save Flow sets one- or three-day deadlines. [Scheduled Batch Apex](docs/escalations.md) rechecks open cases under lock, raises priority and flags overdue records once. A sharing rule grants the escalation group access to high-priority claims. |
| A policy service may be unavailable. | A [Named Credential and Apex callout](docs/policy.md) request only a synthetic policy key. Unavailable responses are distinct from a valid “Not found” result. The [standalone Node service](scripts/policy-service.mjs) and static HTTPS snapshots share the same JSON contract. |
| Reviewers and partners need different access. | [Permission sets](force-app/main/default/permissionsets) separate review and intake. Claims are private. Child history inherits parent access. [Bulk triggers](force-app/main/default/classes/ClaimDeskPolicy.cls) reject invalid transitions and preserve append-only history. |

A new claim must enter **In Review** before moving to **Needs Information** or **Resolved**. Either state can return to review. Each transition requires a fresh note of 10–500 characters. The LWC supports Lightning tabs, App Builder and Experience Builder. An [Aura wrapper](force-app/main/default/aura/ClaimDeskHost) forwards refresh events.

## Run and verify

Use Node.js 22 or 24, Python 3 and Chrome. Set `CHROME_PATH` to a Chromium executable if Chrome is unavailable.

```sh
npm ci
npm test
npm run check
npm run site
npm run test:browser
python3 scripts/package-preview.py --check
```

Serve the hosted version with `python3 -m http.server 8000 --bind 127.0.0.1 --directory dist/site`. Open [localhost](http://127.0.0.1:8000/) or open `dist/ClaimDesk_Preview.html` directly for the offline version. Run `npm run policy` to start the optional Node service on port 8787. Regenerate the ZIP after UI changes with `python3 scripts/package-preview.py`.

| Check | Scope |
| --- | --- |
| 25 Lightning Jest tests | Mocked Apex responses, 201-record regression, draft recovery, stale responses, policy checks and filters |
| 22 Node tests | HTTP service and partner client, 211-claim preview traversal, policy fixtures, Apex grammar, metadata and permissions |
| Chromium walkthroughs | Both hosted and offline builds, desktop and mobile, simulated failures, retry and changing totals |
| Salesforce CLI conversion | Builds a Metadata API package without connecting to an org |
| 27 Apex test methods | Require a development org. Cover access, pagination, bulk updates, HTTP mocks, version conflicts, REST and escalation. |

[CI](.github/workflows/checks.yml) checks pull requests and publishes only the preview and synthetic policy files after a passing main build. **Salesforce runtime validation is separate.** Follow [development org setup](docs/setup.md) to run the Apex suite and obtain real coverage. A separate [manual workflow](.github/workflows/sandbox.yml) can validate or deploy to a configured development environment. No Salesforce credentials, live insurer, real claims, payments or Experience Cloud site are included.

Built with assistance from OpenAI Codex. The browser builds include the LWC open-source runtime and license notice. Only `force-app/` is Salesforce metadata.
