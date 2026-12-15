const { test } = require('node:test');
const assert = require('node:assert/strict');
const client = import('../scripts/partner-demo.mjs');
const options = { instance: 'https://example.scratch.my.salesforce.com', token: 'mock' };

test('partner submits synthetic data, reviews version 0, and checks the persisted status', async () => {
    const { submitExample } = await client;
    const base = options.instance + '/services/apexrest/claimdesk/v1/claims';
    const verbs = [];
    let reference;
    const output = await submitExample({
        ...options,
        async fetchImpl(url, details) {
            const { method, headers, body } = details;
            verbs.push(method);
            assert.equal(headers.Authorization, 'Bearer mock');
            assert.equal(headers['Content-Type'], 'application/json');
            assert.equal(details.redirect, 'error');
            if (method === 'POST') {
                assert.equal(url, base);
                const request = JSON.parse(body);
                reference = request.reference;
                assert.match(reference, /^DEMO-[0-9a-f-]{36}$/);
                assert.deepEqual(request, {
                    reference, member: 'Sample Member', provider: 'Example Clinic',
                    service: 'Demo visit', amount: 125.45, priority: 'High'
                });
                return Response.json({ reference, status: 'New', version: 0 }, { status: 201 });
            }
            assert.equal(url, base + '/' + reference);
            if (method === 'PATCH') {
                const review = JSON.parse(body);
                assert.equal(review.expectedVersion, 0);
                assert.equal(review.nextStatus, 'In Review');
                assert.ok(review.note.length >= 10);
            } else {
                assert.equal(body, undefined);
            }
            return Response.json({ reference, status: 'In Review', version: 1, extra: 'must not print' });
        }
    });
    assert.deepEqual(verbs, ['POST', 'PATCH', 'GET']);
    assert.deepEqual(output, { reference, status: 'In Review', version: 1 });
});

test('a conflict stops the workflow with no automatic retry and no response text in the error', async () => {
    const { submitExample } = await client;
    let calls = 0;
    await assert.rejects(submitExample({
        ...options,
        async fetchImpl() {
            calls++;
            return new Response('private diagnostics', { status: 409 });
        }
    }), /^Error: POST DEMO-[0-9a-f-]+ returned HTTP 409$/);
    assert.equal(calls, 1);
});

test('requires an HTTPS org origin and token before making requests', async () => {
    const { submitExample } = await client;
    const fetchImpl = () => assert.fail('unexpected request');
    await assert.rejects(submitExample({ ...options, instance: 'https://example.com', fetchImpl }), /SF_INSTANCE_URL/);
    await assert.rejects(submitExample({ ...options, token: '', fetchImpl }), /SF_ACCESS_TOKEN/);
});

test('detects a stale snapshot after an apparently successful update', async () => {
    const { submitExample } = await client;
    let reference;
    await assert.rejects(submitExample({
        ...options,
        async fetchImpl(url, { method, body }) {
            if (method === 'POST') {
                reference = JSON.parse(body).reference;
                return Response.json({ reference, status: 'New', version: 0 }, { status: 201 });
            }
            if (method === 'PATCH') {
                return Response.json({ reference, status: 'In Review', version: 1 });
            }
            return Response.json({ reference, status: 'New', version: 0 });
        }
    }), /Review readback mismatch/);
});
