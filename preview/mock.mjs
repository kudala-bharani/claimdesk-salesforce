// Only the offline preview resolves Apex imports here. No network or browser storage.
const claims = [];
const history = new Map();
const providers = ['Juniper Demo Clinic', 'Atlas Sample Imaging', 'Fable Test Services', 'Pine Demo Center'];
const services = ['Consultation', 'Imaging', 'Therapy visit', 'Laboratory panel'];
const allowed = {
    New: ['In Review'],
    'In Review': ['Needs Information', 'Resolved'],
    'Needs Information': ['In Review'],
    Resolved: ['In Review']
};
function record(row, next, note, author, time) {
    row.Version__c++;
    history.get(row.Id).unshift({
        Id: row.Id + '-' + row.Version__c, Note__c: note,
        From_Status__c: row.Status__c, To_Status__c: next,
        CreatedBy: { Name: author }, CreatedDate: new Date(time).toISOString()
    });
    row.Status__c = next;
}
for (let i = 1; i <= 12; i++) {
    const high = i % 5 < 2;
    const stage = (i - 1) % 6;
    const row = {
        Id: 'sample-' + i, Name: 'CLM-' + (1000 + i), Reference__c: 'CD-DEMO-' + (1000 + i),
        Member__c: 'Test member ' + (100 + i), Provider__c: providers[(i - 1) % 4],
        Service__c: services[(i - 1) % 4], Amount__c: 52.50 + 33.25 * i,
        Priority__c: high ? 'High' : 'Standard', Status__c: 'New', Version__c: 0,
        Review_Due__c: new Date(Date.now() + (high ? 1 : 3) * 86400000).toISOString().slice(0, 10)
    };
    history.set(row.Id, []);
    if (stage >= 2) record(row, 'In Review', 'Checked the submitted service details.', 'Demo reviewer', Date.now() - 3600000);
    if (stage === 4) record(row, 'Needs Information', 'Requested the missing attachment.', 'Demo reviewer', Date.now() - 1800000);
    if (stage === 5) record(row, 'Resolved', 'Confirmed receipt of the complete file.', 'Demo reviewer', Date.now() - 1800000);
    claims.push(row);
}
export async function listClaims() { return structuredClone(claims); }
export async function getHistory({ claimId }) { return structuredClone(history.get(claimId)); }
export async function transition({ claimId, nextStatus, note, expectedVersion }) {
    const row = claims.find(item => item.Id === claimId);
    if (document.querySelector('#conflict').checked) {
        document.querySelector('#conflict').checked = false;
        record(row, allowed[row.Status__c][0], 'Recorded in a second review session.', 'Another reviewer', Date.now());
    }
    if (row.Version__c !== expectedVersion) throw { body: { message: 'CONFLICT: Reload this record.' } };
    if (!allowed[row.Status__c].includes(nextStatus) || note.trim().length < 10 || note.trim().length > 500) {
        throw { body: { message: 'INVALID: Check the selected status and review note.' } };
    }
    record(row, nextStatus, note.trim(), 'You', Date.now());
    return structuredClone(row);
}
