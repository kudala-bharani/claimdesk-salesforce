// Test the public fixture contract over loopback without a Salesforce or network dependency.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');

const folder = path.join(__dirname, '../public/policies');
const refs = Array.from({length: 12}, (_, i) => 'DEMO-' + (1001 + i));
function validate(policy, ref) {
    assert.deepEqual(Object.keys(policy).sort(), ['asOf', 'plan', 'policyRef', 'status']);
    assert.equal(policy.policyRef, ref);
    assert.ok(['Active', 'Expired', 'Not found'].includes(policy.status));
    assert.match(policy.asOf, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(new Date(policy.asOf).toISOString().slice(0, 10), policy.asOf);
    if (policy.status === 'Not found') assert.equal(policy.plan, '');
    else assert.match(policy.plan, /^[A-Za-z0-9][A-Za-z0-9 -]{0,59}$/);
}

test('public lookup exposes exactly 12 synthetic snapshots with three distinct outcomes', () => {
    assert.deepEqual(fs.readdirSync(folder).sort(), refs.map(ref => ref + '.json'));
    const counts = { Active: 0, Expired: 0, 'Not found': 0 };
    for (const ref of refs) {
        const raw = fs.readFileSync(path.join(folder, ref + '.json'));
        assert.ok(raw.length <= 2048);
        const policy = JSON.parse(raw);
        validate(policy, ref);
        counts[policy.status]++;
    }
    assert.deepEqual(counts, {Active: 8, Expired: 2, 'Not found': 2});
});

async function startService(t) {
    const { createPolicyService } = await import('../scripts/policy-service.mjs');
    const server = createPolicyService();
    t.after(() => new Promise(resolve => server.close(resolve)));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return 'http://127.0.0.1:' + server.address().port;
}

test('HTTP GET distinguishes a missing policy from an unpublished reference', async t => {
    const origin = await startService(t);
    for (const ref of refs) {
        const response = await fetch(origin + '/policies/' + ref + '.json');
        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-type'), /^application\/json/);
        const payload = await response.json();
        validate(payload, ref);
        assert.deepEqual(payload, JSON.parse(fs.readFileSync(path.join(folder, ref + '.json'))));
    }
    for (const route of ['/policies/DEMO-1013.json', '/policies/', '/README.md']) {
        const response = await fetch(origin + route);
        assert.equal(response.status, 404);
        assert.deepEqual(await response.json(), {error: 'NOT_FOUND'});
    }
});

test('the service rejects edits without modifying a public snapshot', async t => {
    const url = await startService(t) + '/policies/DEMO-1001.json';
    const before = await (await fetch(url)).text();
    for (const method of ['POST', 'PATCH', 'DELETE']) {
        const response = await fetch(url, {method, body: '{"status":"Expired"}'});
        assert.equal(response.status, 405);
        assert.equal(response.headers.get('allow'), 'GET, HEAD');
        assert.deepEqual(await response.json(), {error: 'METHOD_NOT_ALLOWED'});
    }
    assert.equal(await (await fetch(url)).text(), before);
});

test('HEAD returns the GET metadata without a response body', async t => {
    const url = await startService(t) + '/policies/DEMO-1006.json';
    const head = await fetch(url, {method: 'HEAD'});
    const get = await fetch(url);
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-type'), get.headers.get('content-type'));
    assert.equal(Number(head.headers.get('content-length')), (await get.arrayBuffer()).byteLength);
    assert.equal(await head.text(), '');
});
