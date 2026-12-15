# Optional policy lookup

ClaimDesk can check a **fictional policy snapshot** from a separate HTTPS host. This read-only example cannot verify real insurance coverage. It has no effect on claim status, review history or eligibility. All twelve fixtures are public, static examples dated December 15, 2026.

## How it works

The Lightning component passes a Salesforce claim ID to `ClaimDeskController.verifyPolicy`. The Apex helper `ClaimDeskCoverage` checks record visibility and field permissions with a user-mode query. It accepts only references from `CD-DEMO-1001` through `CD-DEMO-1012` and derives a public fixture key from the four-digit suffix.

For the first record, Apex sends `GET callout:ClaimDesk_Policy/policies/DEMO-1001.json`. The request has no payload. No Salesforce record ID, member, provider, service, amount, note or access token is sent to the fixture host. The host receives the public key in the path and ordinary HTTP connection metadata.

| Example | HTTP response | Meaning |
| --- | --- | --- |
| `DEMO-1001` | 200, Active | Sample plan on file |
| `DEMO-1003` | 200, Expired | Sample plan is expired |
| `DEMO-1006` | 200, Not found | Explicit negative result with an empty plan |
| Unpublished file | 404 | Lookup unavailable. No policy status inferred. |

The service checks all four fields, the reference, date, plan and status. A timeout after five seconds, mismatched reference, invalid response or missing credential produces a retryable error. The browser preview reads the same JSON fixtures without using a Salesforce org.

## Choose a host

**Static HTTPS snapshots.** The [first public snapshot](https://kudala-bharani.github.io/claimdesk-salesforce/policies/DEMO-1001.json) uses the repository’s GitHub Pages site. For a fork, publish the twelve files in `public/policies/` under `policies/` at your site root.

**Standalone Node service.** The same snapshots are available through a dependency-free, read-only service. Run it locally with Node.js 22 or newer. From the repository root, use one terminal to start the service and another to check it.

```sh
node scripts/policy-service.mjs
```

```sh
curl -i http://127.0.0.1:8787/policies/DEMO-1001.json
curl -i http://127.0.0.1:8787/policies/DEMO-1006.json
curl -i http://127.0.0.1:8787/policies/DEMO-1013.json
```

The server loads the twelve files at startup. Restart it after changing fixtures. It accepts GET and HEAD on the listed paths and returns JSON errors for unknown paths (404) or unsupported methods (405). Use Ctrl+C to stop it.

For a hosted Node deployment, include `scripts/policy-service.mjs` and `public/policies/` with their directory structure intact. Use the same start command behind an HTTPS reverse proxy or managed TLS endpoint. Set `PORT` to your host’s assigned port and `HOST` to its required listen address, for example `0.0.0.0` in a managed container. The default binding is loopback. Salesforce needs a reachable HTTPS URL and cannot call the local development address.

## Configure the outbound connection

Set this up only in a disposable demo org. No credential metadata, keys or tokens are stored in the repository.

1. Choose either HTTPS host above. Verify that appending `/policies/DEMO-1001.json` to its base URL returns a JSON snapshot with status 200.
2. In **Setup → Named Credentials → External Credentials**, create an external credential named `ClaimDesk_Public`. Choose **No Authentication**. Add a principal named `DemoReader`, sequence 1, identity type **Named Principal**.
3. On the **Named Credentials** tab, create a modern named credential. Use **Name** `ClaimDesk_Policy` and set **URL** to `https://kudala-bharani.github.io/claimdesk-salesforce` or your own HTTPS base URL without a trailing slash. Select `ClaimDesk_Public`, enable callouts, and leave authorization header generation off. No custom authentication headers are needed.
4. Create a dedicated permission set for demo policy readers. In **External Credential Principal Access**, enable the `ClaimDesk_Public` principal `DemoReader`. Confirm the reviewer has **Read** access to **User External Credentials**. Assign the permission set alongside `ClaimDesk_Reviewer` to a test user with visibility into the seeded claims. No API intake permission is required for this lookup.
5. In the worklist, open the three sample claims above and run a policy check on each. Verify the result and date. Check that the claim and review history do not change. A non-demo reference must never trigger a callout.

Salesforce references cover [No Authentication credentials and principals](https://help.salesforce.com/s/articleView?id=xcloud.nc_create_edit_noauth_ext_cred.htm&language=en_US&type=5) and [User External Credentials permissions](https://help.salesforce.com/s/articleView?id=sf.nc_user_external_credentials_permissions.htm&language=en_US&type=5).

## Verification boundaries

Run `node --test tests/policy.test.cjs` to check the twelve fixtures, real HTTP GET and HEAD requests, missing references and rejected writes against the standalone service on a local ephemeral port. Run `ClaimDeskCoverageTest` in the development org to exercise the Apex boundary using `HttpCalloutMock`. Only the manual check above exercises the deployed named credential and public endpoint together.
