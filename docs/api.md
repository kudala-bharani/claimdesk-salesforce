# Partner intake and review API

A partner can submit a fictional claim, check its status, and send a versioned review through the same workflow used by the Lightning worklist. This example uses inbound Apex REST. It does not contact a real insurer or send data to an outside provider.

Use only synthetic data in a disposable Salesforce development org. Avoid personal information even in the reference, which appears in request paths. Do not use this example to make real claims decisions.

## Try the client

1. Deploy the project to the development org. Assign the API user both `ClaimDesk_Reviewer` and `ClaimDesk_Integration`. The user also needs Salesforce API access. The integration permission set grants intake and endpoint access in addition to the reviewer permissions.
2. Supply the org’s HTTPS My Domain origin as `SF_INSTANCE_URL` and a short-lived Salesforce OAuth token with API access as `SF_ACCESS_TOKEN` in the client environment. Keep credentials out of source control, command history and logs.
3. Run the example using Node.js 22 or later. The live command creates **one synthetic claim and one review**. The review is retained as audit history. Every invocation uses a fresh reference.

```sh
# Local client tests with a mock transport, no Salesforce credentials required
node --test tests/partner-demo.test.cjs

# Write to the configured disposable org, then read the result back
node scripts/partner-demo.mjs --write-demo
```

The client checks the initial version, submits a review and verifies the saved status independently with a GET. It prints only the generated reference, final status and version. The local tests check the client contract. Run the Apex tests and live client separately to check the deployed service.

## HTTP contract

All paths start with `/services/apexrest/claimdesk/v1`. Use a bearer token on every request. POST and PATCH require `Content-Type: application/json` and one flat JSON object of at most 8,192 bytes. Send exactly the fields shown. Unknown keys, duplicate keys and quoted numbers are rejected.

| Method | Relative path | Success | Purpose |
| --- | --- | --- | --- |
| POST | `/claims` | 201 | Create one claim with status `New` and version 0 |
| GET | `/claims/{reference}` | 200 | Read a claim visible to the caller |
| PATCH | `/claims/{reference}` | 200 | Change review status with a fresh note and matching version |

All successes return a minimal snapshot. No member name, provider, amount, reviewer note, or Salesforce record ID is included. The deadline is set by the record-triggered Flow at creation. For example, a high-priority claim created on April 7, 2026 returns a snapshot like this.

```json
{"reference":"EXAMPLE-070","status":"New","version":0,"reviewDue":"2026-04-08"}
```

### Example requests

These shell examples create another synthetic record. They use the same environment variables as the Node client. Use the exact trusted origin of your development org. The helper passes the token to curl through standard input.

```sh
base="${SF_INSTANCE_URL%/}/services/apexrest/claimdesk/v1/claims"
partner_request() {
    printf 'Authorization: Bearer %s\n' "$SF_ACCESS_TOKEN" |
        curl --silent --show-error --fail-with-body --proto '=https' \
             --header @- --header 'Content-Type: application/json' "$@"
}

partner_request "$base" --request POST --data '{
  "reference": "EXAMPLE-070",
  "member": "Sample Member",
  "provider": "Example Clinic",
  "service": "Demo visit",
  "amount": 125.45,
  "priority": "High"
}'

partner_request "$base/EXAMPLE-070"

# Only after confirming the current version is 0 and status is New
partner_request "$base/EXAMPLE-070" --request PATCH --data '{
  "nextStatus": "In Review",
  "note": "Synthetic intake received for review.",
  "expectedVersion": 0
}'
```

- **Intake.** References are unique, case insensitive and immutable. Use 1–64 ASCII letters, digits, hyphens or underscores, starting with a letter or digit. Member, provider and service are nonblank strings of up to 100 characters each. Amount must be a positive JSON number with at most 14 whole digits and 2 decimal places. Priority is `High` or `Standard`.
- **Review.** Supply a new note of 10–500 characters after trimming. Use the most recent nonnegative integer version. A review goes from `New` to `In Review`, then to either `Needs Information` or `Resolved`. Both can return to `In Review`. A resolution only finishes the simulated review.
- **Conflicts.** The unique reference prevents retries from overwriting the original intake. For updates, the controller locks the row before comparing versions. A stale or repeated review does not append another history entry. On conflict, read the visible record again and reconcile the state before deciding whether to submit another review.
- **Access.** Queries and intake writes run in user mode. Sharing rules determine who can see the newly created record. Reviewers need ownership, a sharing rule or another explicit grant to work on partner-created records. The review trigger creates audit entries internally.

### Error handling

The Apex service returns a JSON error code such as `{"error":"CONFLICT"}`. Salesforce may reject an invalid token, an unsupported method or a request that exceeds platform limits before the Apex code runs. In these cases the platform error format can differ.

| HTTP | Code | Action |
| --- | --- | --- |
| 400 | `INVALID_INPUT`, `INVALID_REVIEW` | Check the payload, note and allowed next status. |
| 403 | `FORBIDDEN` | Check permissions and record access. |
| 404 | `NOT_FOUND` | Check the route and visible reference. Missing and invisible records use the same result. |
| 409 | `CONFLICT` | Reconcile the duplicate reference, stale version or lock contention. |
| 413 | `TOO_LARGE` | Reduce the request body. |
| 415 | `JSON_REQUIRED` | Specify the JSON content type. |
| 500 | `INTERNAL_ERROR` | Stop and investigate in the development org. |

After a timeout, first check the reference. The server may already have committed the operation.
