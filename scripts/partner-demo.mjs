// Synthetic partner client. Use a disposable Salesforce org and a short-lived token.
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export async function submitExample({ instance, token, fetchImpl = fetch }) {
    if (!/^https:\/\/(?:[a-z0-9-]+\.)+my\.salesforce\.com\/?$/i.test(instance || '')) {
        throw new Error('Set SF_INSTANCE_URL to your Salesforce My Domain HTTPS origin.');
    }
    if (!token || /\s/.test(token)) {
        throw new Error('Set SF_ACCESS_TOKEN to a valid short-lived OAuth access token.');
    }
    const collection = new URL('/services/apexrest/claimdesk/v1/claims', instance).href;
    const reference = 'DEMO-' + randomUUID();
    const item = collection + '/' + reference;

    async function request(method, body) {
        const response = await fetchImpl(method === 'POST' ? collection : item, {
            method,
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: body && JSON.stringify(body),
            redirect: 'error',
            signal: AbortSignal.timeout(15000)
        });
        if (response.status !== (method === 'POST' ? 201 : 200)) {
            throw new Error(method + ' ' + reference + ' returned HTTP ' + response.status);
        }
        const result = await response.json();
        if (result.reference !== reference || !Number.isInteger(result.version)) {
            throw new Error('Unexpected reference or version for ' + reference);
        }
        return result;
    }

    const initial = await request('POST', {
        reference,
        member: 'Sample Member',
        provider: 'Example Clinic',
        service: 'Demo visit',
        amount: 125.45,
        priority: 'High'
    });
    if (initial.status !== 'New' || initial.version !== 0) {
        throw new Error('Unexpected initial state for ' + reference);
    }
    const updated = await request('PATCH', {
        nextStatus: 'In Review',
        note: 'Synthetic intake received for review.',
        expectedVersion: initial.version
    });
    const observed = await request('GET');
    if (updated.version !== 1 || observed.version !== updated.version ||
        updated.status !== 'In Review' || observed.status !== updated.status) {
        throw new Error('Review readback mismatch for ' + reference);
    }
    // Do not print arbitrary fields returned by the org.
    return { reference, status: observed.status, version: observed.version };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    if (process.argv[2] !== '--write-demo') {
        console.error('Run with --write-demo to create one synthetic claim and review in a disposable org.');
        process.exitCode = 2;
    } else {
        try {
            const result = await submitExample({
                instance: process.env.SF_INSTANCE_URL, token: process.env.SF_ACCESS_TOKEN
            });
            console.log(JSON.stringify(result));
        } catch (error) {
            // Never echo fetch diagnostics or response text with possible credentials or customer data.
            const safe = /^(?:Set SF_|(?:GET|POST|PATCH) DEMO-|Unexpected |Review readback)/;
            console.error(safe.test(error.message) ? error.message : 'Partner request failed. Check org connectivity.');
            process.exitCode = 1;
        }
    }
}
