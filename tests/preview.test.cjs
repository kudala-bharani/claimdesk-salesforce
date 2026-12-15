// Checks the simulated preview service in isolation. Apex unit tests run separately in an org.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const service = import('../preview/mock.mjs');
const fixture = ref => JSON.parse(readFileSync(path.join(__dirname, '../public/policies', ref + '.json'), 'utf8'));
const clock = () => Date.parse('2026-12-15T11:00:00.000Z');
async function desk(options = {}) {
    const { createPreview } = await service;
    return createPreview({ clock, lookup: fixture, ...options });
}

test('preview paginates 211 claims, including tied due dates, with no repeats or truncation', async () => {
    const api = await desk({ size: 211 });
    const all = [];
    let cursor = null;
    do {
        const page = await api.listClaims({ cursor });
        assert.equal(page.counts.All, 211);
        assert.equal(page.records.length, page.nextCursor ? 6 : 1);
        all.push(...page.records);
        assert.ok(all.length <= 211);
        cursor = page.nextCursor;
    } while (cursor);
    assert.equal(cursor, null);
    assert.equal(new Set(all.map(r => r.Id)).size, 211);
    const keys = all.map(r => r.Review_Due__c + '/' + r.Id);
    assert.deepEqual(keys, [...keys].sort());
    assert.equal((await api.listClaims({ search: all[205].Reference__c })).records[0].Id, all[205].Id);
    await assert.rejects(api.listClaims({ cursor: 'broken!' }), e => e.body.message.startsWith('INVALID:'));
});

test('preview counts exclude status but include search and flag filters, while drafts span pages', async () => {
    const api = await desk();
    const page = await api.listClaims();
    assert.deepEqual(page.counts, { All: 12, New: 4, 'In Review': 4, 'Needs Information': 2, Resolved: 2 });
    const first = page.records[0];
    assert.equal(first.Reference__c, 'CD-DEMO-1001');
    const other = await api.listClaims({ cursor: page.nextCursor, draftIds: [first.Id, 'not-visible'] });
    assert.deepEqual(other.draftVersions, { [first.Id]: 0 });
    assert.ok(!other.records.some(row => row.Id === first.Id));
    const filtered = await api.listClaims({ status: 'New', search: '  TEST MEMBER ', highOnly: true, escalatedOnly: true });
    assert.equal(filtered.records.length, 1);
    assert.equal(filtered.counts.All, 2);
    assert.equal(filtered.counts['Needs Information'], 1);
    assert.equal(filtered.nextCursor, null);
    for (const term of ['Juniper', 'Consultation', 'clm-1001', 'cd-demo-1001']) {
        assert.ok((await api.listClaims({ search: term })).records.some(r => r.Id === first.Id));
    }
    first.Status__c = 'Resolved';
    assert.equal((await api.listClaims()).records[0].Status__c, 'New');
});

test('preview metrics exclude resolved escalations but history and filter retain the flag', async () => {
    const api = await desk();
    assert.deepEqual(await api.getStats(), { open: 10, overdue: 2, escalated: 2, resolved: 2 });
    const claimId = (await api.listClaims()).records[0].Id;
    const review = { claimId, expectedVersion: 0, nextStatus: 'In Review', note: '  Ready for review.  ' };
    await assert.rejects(api.transition({ ...review, nextStatus: 'Resolved' }));
    await assert.rejects(api.transition({ ...review, note: 'short' }));
    await assert.rejects(api.transition({ ...review, note: 'x'.repeat(501) }));
    assert.equal((await api.transition(review)).Version__c, 1);
    await api.transition({ ...review, expectedVersion: 1, nextStatus: 'Resolved', note: 'All materials checked.' });
    assert.deepEqual(await api.getStats(), { open: 9, overdue: 1, escalated: 1, resolved: 3 });
    const filtered = await api.listClaims({ escalatedOnly: true, status: 'Resolved' });
    assert.equal(filtered.records[0].Id, claimId);
    const history = await api.getHistory({ claimId });
    assert.deepEqual(history.map(h => h.Note__c), ['All materials checked.', 'Ready for review.']);
    await api.transition({ ...review, expectedVersion: 2 });
    assert.equal((await api.getStats()).escalated, 2);
});

test('a simulated concurrent reviewer wins and the stale write creates no extra history', async () => {
    let armed = true;
    const api = await desk({ conflict: () => { const result = armed; armed = false; return result; } });
    const claimId = (await api.listClaims()).records[0].Id;
    const stale = { claimId, nextStatus: 'In Review', expectedVersion: 0, note: 'Ready for review.' };
    await assert.rejects(api.transition(stale), e => e.body.message.startsWith('CONFLICT:'));
    await assert.rejects(api.transition(stale), e => e.body.message.startsWith('CONFLICT:'));
    assert.equal((await api.getHistory({ claimId })).length, 1);
    assert.equal((await api.listClaims({ draftIds: [claimId] })).draftVersions[claimId], 1);
});

test('all twelve synthetic lookups match the bundled fixtures and omit member data', async () => {
    const api = await desk();
    const first = await api.listClaims();
    const second = await api.listClaims({ cursor: first.nextCursor });
    const statuses = new Set();
    for (const row of [...first.records, ...second.records]) {
        const result = await api.verifyPolicy({ claimId: row.Id });
        assert.deepEqual(result, fixture(row.Reference__c.slice(3)));
        assert.deepEqual(Object.keys(result).sort(), ['asOf','plan','policyRef','status']);
        statuses.add(result.status);
    }
    assert.deepEqual([...statuses].sort(), ['Active', 'Expired', 'Not found']);
    await assert.rejects(api.verifyPolicy({ claimId: 'missing' }));
});

test('hosted lookup is anonymous, same-origin, and distinguishes service errors from Not found', async () => {
    const { hostedLookup } = await service;
    const data = fixture('DEMO-1006');
    const result = await hostedLookup(data.policyRef, async (url, options) => {
        assert.equal(url, './policies/DEMO-1006.json');
        assert.deepEqual(options, { mode: 'same-origin', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
        return { status: 200, json: () => data };
    });
    assert.equal(result.status, 'Not found');
    await assert.rejects(hostedLookup('DEMO-1006', async () => ({ status: 404 })),
        error => error.body.message.startsWith('UNAVAILABLE:'));
    await assert.rejects(hostedLookup('../other', async () => assert.fail('unexpected request')),
        error => error.body.message.startsWith('INVALID:'));
    const api = await desk({ lookup: () => data });
    const claimId = (await api.listClaims()).records[0].Id;
    await assert.rejects(api.verifyPolicy({ claimId }), e => e.body.message.startsWith('UNAVAILABLE:'));
});
