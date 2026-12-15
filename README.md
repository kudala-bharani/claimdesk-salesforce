# ClaimDesk for Salesforce

A reviewer can find a claim, check its deadline, and record a decision without losing a note when another reviewer saves first. A partner application can submit a claim and check its status through Apex REST. Both entry points use the same Apex review rules.

[Download the offline demo](https://github.com/kudala-bharani/claimdesk-salesforce/raw/refs/heads/main/docs/ClaimDesk_Preview.zip) · [API examples](docs/api.md) · [Development org setup](docs/setup.md)

![Offline worklist with a selected high-priority claim, note editor and review history](docs/worklist.png)

## Try the worklist

Unzip the [demo](./docs/ClaimDesk_Preview.zip) and open `ClaimDesk_Preview.html` in a browser. It runs the project's Lightning Web Component with local controls, 12 fictional records and a simulated Apex service. No sign-in or network connection is needed. Reload to discard your changes.

1. Select **CD-DEMO-1001**. A new claim can only move to **In Review**. Enter “Started checking the submission” and save. Inspect the new history entry.
2. Choose **Resolved** and enter “Confirmed the missing attachment”. Enable **Simulate a conflict on next save** and save again.
3. Click **Refresh**. Check the other reviewer's change and your retained draft before deciding which status to use. The worklist never retries a stale write automatically.

## Inside the Salesforce project

| Area | Implementation |
| --- | --- |
| [Lightning worklist](force-app/main/default/lwc/claimDesk) | Searches the 200 most recent visible claims, orders them by deadline and separates each claim's draft. The component targets Lightning tabs, App Builder and Experience Builder. |
| [Apex controller](force-app/main/default/classes/ClaimDeskController.cls) | Uses user-mode SOQL and DML. Both the LWC and REST client submit an expected version. The controller locks the row, compares versions and rejects stale changes. |
| [Review policy](force-app/main/default/classes/ClaimDeskPolicy.cls) | Bulk triggers enforce the four-state workflow and append a child history record with each change. Invalid transitions and attempts to alter history fail. |
| [Salesforce Flow](force-app/main/default/flows) | On creation, a before-save Flow sets a deadline of one calendar day for high priority or three days for standard priority. |
| [Record access](force-app/main/default/permissionsets) | Claims are private. Reviews inherit access from their parent. An escalation group can edit high-priority claims. Separate permission sets govern review and partner intake. |
| [Partner API](docs/api.md) | POST, GET and PATCH use an external reference. The API returns a small status snapshot and signals duplicate intake or version conflicts with HTTP 409. |
| [Aura host](force-app/main/default/aura/ClaimDeskHost) | Hosts the same LWC on Aura pages and forwards page refresh events. No Experience Cloud site is provisioned. |

A new claim must go through **In Review** before it can be marked **Needs Information** or **Resolved**. Either status can return to **In Review**. Every change requires a new note of 10–500 characters. Resolution closes a simulated review and has no payment or coverage effect.

## Run locally

Use Node.js 22 or 24, npm and Python 3. From the repository root, run

```sh
npm ci
npm test
npm run check
npm run preview
python3 scripts/package-preview.py --check
```

Open `dist/ClaimDesk_Preview.html`. After a UI change, regenerate the downloadable copy with `python3 scripts/package-preview.py`.

| Verification | What it covers |
| --- | --- |
| 16 Jest tests | Component behavior with mocked Apex calls, including draft retention, error recovery and concurrent edits |
| 4 partner client tests | Request bodies, response handling and conflicts with a mocked HTTP transport |
| 7 project checks | Apex grammar, field references and metadata contracts for access, Flow and routing |
| Salesforce CLI source conversion | Assembles a Metadata API package without connecting to an org |
| 15 Apex test methods | Require a Salesforce development org. Include a 200-record batch, access boundaries, transition rules and REST responses. |

[GitHub Actions](.github/workflows/checks.yml) runs the local suite and source conversion on pull requests and pushes to main. An optional [manual workflow](.github/workflows/sandbox.yml) supports validation and deployment in a configured development org. Local checks cannot establish Apex compilation, code coverage, actual access enforcement or Flow execution.

This is a portfolio prototype for synthetic data only. Development and test writing used OpenAI Codex. The offline build includes the Salesforce LWC open-source runtime and its license notice. The Salesforce source is in `force-app/`. Preview adapters are excluded from deployments.
