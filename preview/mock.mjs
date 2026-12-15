// A preview-only service. Salesforce receives neither this module nor its synthetic records.
const providers = ['Juniper Demo Clinic', 'Atlas Sample Imaging', 'Fable Test Services', 'Pine Demo Center'];
const services = ['Consultation', 'Imaging', 'Therapy visit', 'Laboratory panel'];
const allowed = {
    New: ['In Review'],
    'In Review': ['Needs Information', 'Resolved'],
    'Needs Information': ['In Review'],
    Resolved: ['In Review']
};
const pageSize = 6;
const dateOnly = time => new Date(time).toISOString().slice(0, 10);
const fail = message => { throw { body: { message } }; };
const syntheticPolicy = /^DEMO-10(0[1-9]|1[0-2])$/;

export async function hostedLookup(reference, request = fetch) {
    if (!syntheticPolicy.test(reference)) return fail('INVALID: Unknown demo policy.');
    // No form inputs, claim details, cookies, credentials or referrer go to the host.
    const response = await request('./policies/' + reference + '.json', {
        mode: 'same-origin', redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer'
    });
    if (response.status !== 200) return fail('UNAVAILABLE: Could not read the policy fixture.');
    return response.json();
}

export function createPreview({ size = 12, clock = Date.now, lookup, conflict = () => false }) {
    const claims = [];
    const history = new Map();

    function record(row, next, note, author, time) {
        row.Version__c++;
        history.get(row.Id).unshift({
            Id: row.Id + '-' + row.Version__c, Note__c: note, Version__c: row.Version__c,
            From_Status__c: row.Status__c, To_Status__c: next,
            CreatedBy: { Name: author }, CreatedDate: new Date(time).toISOString()
        });
        row.Status__c = next;
    }

    const now = clock();
    for (let i = 1; i <= size; i++) {
        const stage = (i - 1) % 6;
        const days = i === 1 ? -2 : i === 5 ? -1 : i % 5 < 2 ? 1 : 3;
        const escalated = days < 0 && stage !== 5;
        const row = {
            Id: 'sample-' + (1000 + i), Name: 'CLM-' + (1000 + i), Reference__c: 'CD-DEMO-' + (1000 + i),
            Member__c: 'Test member ' + (100 + i), Provider__c: providers[(i - 1) % 4],
            Service__c: services[(i - 1) % 4], Amount__c: 52.50 + 33.25 * i,
            Priority__c: escalated || days === 1 ? 'High' : 'Standard',
            Status__c: 'New', Version__c: 0, Escalated__c: escalated,
            Review_Due__c: dateOnly(now + days * 86400000)
        };
        history.set(row.Id, []);
        if (stage >= 2) record(row, 'In Review', 'Checked the submitted service details.', 'Demo reviewer', now - 3600000);
        if (stage === 4) record(row, 'Needs Information', 'Requested the missing attachment.', 'Demo reviewer', now - 1800000);
        if (stage === 5) record(row, 'Resolved', 'Confirmed receipt of the complete file.', 'Demo reviewer', now - 1800000);
        claims.push(row);
    }
    const byId = new Map(claims.map(row => [row.Id, row]));
    const requireRow = id => byId.get(id) || fail('NOT_FOUND: Claim unavailable.');
    const key = row => row.Review_Due__c + '/' + row.Id;
    claims.sort((a, b) => key(a).localeCompare(key(b)));

    async function listClaims({search, status, highOnly, escalatedOnly, cursor, draftIds} = {}) {
        const term = (search || '').trim().toLowerCase();
        const counts = { All: 0, New: 0, 'In Review': 0, 'Needs Information': 0, Resolved: 0 };
        let after = '';
        if (cursor) {
            try { after = atob(cursor); } catch { fail('INVALID: Invalid page cursor.'); }
            if (!claims.some(row => key(row) === after)) fail('INVALID: Invalid page cursor.');
        }
        const records = [];
        let hasMore = false;
        for (const row of claims) {
            if (highOnly && row.Priority__c !== 'High') continue;
            if (escalatedOnly && !row.Escalated__c) continue;
            if (term && ![row.Name, row.Reference__c, row.Member__c, row.Service__c, row.Provider__c]
                .some(value => value.toLowerCase().includes(term))) continue;
            counts.All++;
            counts[row.Status__c]++;
            if (status && status !== 'All' && status !== row.Status__c) continue;
            if (key(row) <= after) continue;
            if (records.length < pageSize) records.push(row);
            else hasMore = true;
        }
        const draftVersions = {};
        for (const id of draftIds || []) {
            if (byId.has(id)) draftVersions[id] = byId.get(id).Version__c;
        }
        return { records: structuredClone(records), nextCursor: hasMore ? btoa(key(records.at(-1))) : null,
            counts, draftVersions };
    }

    async function getStats() {
        const today = dateOnly(clock());
        const open = claims.filter(row => row.Status__c !== 'Resolved');
        return {
            open: open.length, resolved: claims.length - open.length,
            overdue: open.filter(row => row.Review_Due__c < today).length,
            escalated: open.filter(row => row.Escalated__c).length
        };
    }

    async function getHistory({ claimId }) {
        return structuredClone(history.get(requireRow(claimId).Id));
    }

    async function transition({ claimId, nextStatus, note, expectedVersion }) {
        const row = requireRow(claimId);
        if (conflict()) {
            record(row, allowed[row.Status__c][0], 'Recorded in a second review session.', 'Another reviewer', clock());
        }
        if (row.Version__c !== expectedVersion) fail('CONFLICT: Reload this record.');
        if (!allowed[row.Status__c].includes(nextStatus) || typeof note !== 'string' ||
            note.trim().length < 10 || note.trim().length > 500) {
            fail('INVALID: Check the selected status and review note.');
        }
        record(row, nextStatus, note.trim(), 'You', clock());
        return structuredClone(row);
    }

    async function verifyPolicy({ claimId }) {
        const ref = requireRow(claimId).Reference__c.slice(3);
        if (!syntheticPolicy.test(ref)) fail('INVALID: Unknown demo policy.');
        const data = await lookup(ref);
        if (!data || data.policyRef !== ref || !['Active', 'Expired', 'Not found'].includes(data.status) ||
            typeof data.plan !== 'string' || typeof data.asOf !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.asOf)) {
            fail('UNAVAILABLE: Invalid policy response.');
        }
        return { policyRef: ref, status: data.status, plan: data.plan, asOf: data.asOf };
    }
    return { listClaims, getStats, getHistory, transition, verifyPolicy };
}
