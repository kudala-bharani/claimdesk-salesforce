import { createElement } from 'lwc';
import ClaimDesk from 'c/claimDesk';
import listClaims from '@salesforce/apex/ClaimDeskController.listClaims';
import getHistory from '@salesforce/apex/ClaimDeskController.getHistory';
import getStats from '@salesforce/apex/ClaimDeskController.getStats';
import verifyPolicy from '@salesforce/apex/ClaimDeskController.verifyPolicy';
import transition from '@salesforce/apex/ClaimDeskController.transition';

jest.mock('@salesforce/apex/ClaimDeskController.listClaims', () => ({ default: jest.fn() }), { virtual: true });
jest.mock('@salesforce/apex/ClaimDeskController.getHistory', () => ({ default: jest.fn() }), { virtual: true });
jest.mock('@salesforce/apex/ClaimDeskController.transition', () => ({ default: jest.fn() }), { virtual: true });

jest.mock('@salesforce/apex/ClaimDeskController.getStats', () => ({ default: jest.fn() }), { virtual: true });
jest.mock('@salesforce/apex/ClaimDeskController.verifyPolicy', () => ({ default: jest.fn() }), { virtual: true });

const first = {
    Id: 'a001', Name: 'CL-001', Reference__c: 'TEST-01',
    Member__c: 'Example One', Provider__c: 'Demo Health', Service__c: 'Consultation',
    Priority__c: 'High', Amount__c: 240.50, Status__c: 'New',
    Review_Due__c: '2026-10-10', Version__c: 0
};
const second = {
    ...first, Id: 'a002', Name: 'CL-002', Reference__c: 'TEST-02',
    Member__c: 'Example Two', Provider__c: 'Fiction Clinic', Service__c: 'Optical',
    Priority__c: 'Standard', Review_Due__c: '2026-10-12', Status__c: 'In Review', Version__c: 3
};
const entry = {
    Id: 'r001', CreatedBy: { Name: 'Demo reviewer' }, CreatedDate: '2026-10-08T12:45:00Z',
    From_Status__c: 'New', To_Status__c: 'In Review', Note__c: 'Ready for review.'
};
const changed = { ...first, Status__c: 'In Review', Version__c: 1 };
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

let element;
const find = selector => element.shadowRoot.querySelector(selector);
const rows = () => [...element.shadowRoot.querySelectorAll('[data-claim]')];
const statuses = () => find('lightning-combobox').options.map(option => option.value);
const save = () => find('[data-action="save"]');
const refresh = () => find('[data-action="refresh"]');
const title = () => find('h2')?.textContent;
const history = () => find('.history').textContent;

// Model a separate server: only the current six records cross the Apex boundary.
let accessible;
function pageFor({ search = '', highOnly, escalatedOnly, status = 'All', cursor, draftIds = [] } = {}) {
    const matching = accessible.filter(row =>
        (!highOnly || row.Priority__c === 'High') && (!escalatedOnly || row.Escalated__c) &&
        [row.Name, row.Service__c, row.Member__c, row.Provider__c, row.Reference__c]
            .some(value => value.toLowerCase().includes(search.trim().toLowerCase()))
    );
    const counts = { All: matching.length };
    matching.forEach(row => { counts[row.Status__c] = (counts[row.Status__c] || 0) + 1; });
    const filtered = matching.filter(row => status === 'All' || row.Status__c === status)
        .sort((a, b) => a.Review_Due__c.localeCompare(b.Review_Due__c));
    const index = cursor ? Number(cursor.slice(5)) : 0;
    return {
        counts,
        records: filtered.slice(index, index + 6),
        nextCursor: index + 6 < filtered.length ? 'page:' + (index + 6) : null,
        draftVersions: Object.fromEntries(accessible.filter(row => draftIds.includes(row.Id))
            .map(row => [row.Id, row.Version__c]))
    };
}

async function mount(records = [second, first]) {
    accessible = records;
    listClaims.mockImplementation(params => Promise.resolve(pageFor(params)));
    element = createElement('c-claim-desk', { is: ClaimDesk });
    document.body.appendChild(element);
    await flush();
}

async function input(selector, value, property = 'value') {
    const control = find(selector);
    control[property] = value;
    control.dispatchEvent(new CustomEvent('change', { detail: { value } }));
    if (control.type === 'search') await new Promise(resolve => setTimeout(resolve, 265));
    await flush();
}

async function edit(status = 'In Review', note = 'Ready for review.') {
    await input('lightning-combobox', status);
    await input('lightning-textarea', note);
}

beforeEach(() => {
    getHistory.mockResolvedValue([]);
    getStats.mockResolvedValue({ open: 21, overdue: 8, escalated: 4, resolved: 17 });
});

afterEach(() => {
    while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
    jest.resetAllMocks();
});

it('orders by due date, displays claim fields and loads the selected history', async () => {
    getHistory.mockResolvedValue([entry]);
    await mount();
    expect(rows().map(row => row.dataset.claim)).toEqual(['a001', 'a002']);
    expect(title()).toBe('TEST-01');
    expect(find('.detail').textContent).toContain('Demo Health');
    expect(find('.detail lightning-formatted-number').value).toBe(240.50);
    expect(find('.detail lightning-formatted-date-time').timeZone).toBe('UTC');
    expect(getHistory).toHaveBeenCalledWith({ claimId: 'a001' });
    expect(history()).toContain('Demo reviewer');
    expect(history()).toContain('Ready for review.');
});

it('combines search, status and priority filters and clears hidden details', async () => {
    await mount();
    await input('lightning-input', ' OPTICAL ');
    expect(title()).toBe('TEST-02');
    await input('[data-filter="priority"]', true, 'checked');
    expect(find('.empty').textContent).toMatch(/No claims match/);
    expect(find('.editor')).toBeNull();
    await input('lightning-input', '');
    expect(title()).toBe('TEST-01');
    find('[data-status="In Review"]').click();
    await flush();
    expect(rows()).toHaveLength(0);
    await input('[data-filter="priority"]', false, 'checked');
    expect(title()).toBe('TEST-02');
});

it('pages through results and resets to the first page on search', async () => {
    await mount(Array.from({ length: 8 }, (_, index) => ({
        ...first, Id: 'id' + index, Name: 'CL-' + index, Reference__c: 'CLAIM-' + index
    })));
    expect(rows()).toHaveLength(6);
    find('[data-step="1"]').click();
    await flush();
    expect(title()).toBe('CLAIM-6');
    expect(find('[data-step="1"]').disabled).toBe(true);
    await input('lightning-input', 'CLAIM-4');
    expect(title()).toBe('CLAIM-4');
    expect(find('[data-step="-1"]').disabled).toBe(true);
});

it.each([
    ['New', ['In Review']],
    ['In Review', ['Needs Information', 'Resolved']],
    ['Needs Information', ['In Review']],
    ['Resolved', ['In Review']]
])('offers only legal transitions for %s', async (status, expected) => {
    await mount([{ ...first, Status__c: status }]);
    expect(statuses()).toEqual(expected);
});

it('blocks whitespace, overlong notes and illegal choices before calling Apex', async () => {
    await mount();
    await edit('In Review', '    123456789   ');
    expect(save().disabled).toBe(true);
    await input('lightning-textarea', 'x'.repeat(501));
    expect(save().disabled).toBe(true);
    await input('lightning-textarea', 'x'.repeat(500));
    expect(save().disabled).toBe(false);
    await input('lightning-combobox', 'Resolved');
    expect(save().disabled).toBe(true);
    expect(transition).not.toHaveBeenCalled();
});

it('keeps a separate unsaved note for each record when switching reviews', async () => {
    await mount();
    await edit();
    rows()[1].click();
    await flush();
    expect(find('lightning-textarea').value).toBe('');
    await edit('Resolved', 'Checked supporting documents.');
    rows()[0].click();
    await flush();
    expect(find('lightning-textarea').value).toBe('Ready for review.');
    expect(find('lightning-combobox').value).toBe('In Review');
});

it('submits a trimmed note and version once, then reloads history and clears the draft', async () => {
    let finish;
    transition.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await mount();
    getHistory.mockResolvedValue([entry]);
    await edit('In Review', '  Ready for review.   ');
    save().click();
    save().click();
    await flush();
    expect(transition).toHaveBeenCalledTimes(1);
    expect(transition).toHaveBeenCalledWith({
        claimId: first.Id, nextStatus: 'In Review', note: 'Ready for review.', expectedVersion: 0
    });
    expect(refresh().disabled).toBe(true);
    expect(rows()[1].disabled).toBe(true);
    accessible = [changed, second];
    finish(changed);
    await flush();
    expect(find('.success').textContent).toContain('TEST-01 moved to In Review');
    expect(find('lightning-textarea').value).toBe('');
    expect(save().disabled).toBe(true);
    expect(history()).toContain(entry.Note__c);
});

it('removes a saved claim when its new status no longer matches the filter', async () => {
    transition.mockResolvedValue(changed);
    await mount();
    find('[data-status="New"]').click();
    await flush();
    await edit();
    accessible = [changed, second];
    save().click();
    await flush();
    expect(rows()).toHaveLength(0);
    expect(find('.detail h2')).toBeNull();
    expect(find('.success')).not.toBeNull();
});

it('retains a failed draft and allows a successful retry without exposing error internals', async () => {
    transition.mockRejectedValueOnce(new Error('internal details')).mockResolvedValueOnce(changed);
    await mount();
    await edit();
    save().click();
    await flush();
    expect(find('.error').textContent).not.toContain('internal details');
    expect(find('lightning-textarea').value).toBe('Ready for review.');
    save().click();
    await flush();
    expect(find('.error')).toBeNull();
    expect(transition).toHaveBeenCalledTimes(2);
});

it('requires a fresh choice after a version conflict and keeps the note', async () => {
    transition.mockRejectedValueOnce({ body: { message: 'CONFLICT: This claim changed.' } });
    await mount();
    await edit();
    save().click();
    await flush();
    expect(find('.error').textContent).toMatch(/Refresh/);
    expect(save().disabled).toBe(true);
    accessible = [changed];
    await element.refresh();
    await flush();
    expect(find('lightning-textarea').value).toBe('Ready for review.');
    expect(find('lightning-combobox').value).toBe('');
    expect(save().disabled).toBe(true);
    await input('lightning-combobox', 'Needs Information');
    transition.mockResolvedValue({ ...changed, Status__c: 'Needs Information', Version__c: 2 });
    save().click();
    await flush();
    expect(transition).toHaveBeenLastCalledWith(expect.objectContaining({ expectedVersion: 1 }));
});

it('drops drafts for records that disappear from the accessible queue', async () => {
    await mount();
    await edit();
    listClaims.mockResolvedValueOnce({ records: [], counts: { All: 0 }, draftVersions: {}, nextCursor: null });
    await element.refresh();
    await flush();
    expect(find('.editor')).toBeNull();
    await element.refresh();
    await flush();
    expect(find('lightning-textarea').value).toBe('');
});

it('discards stale history responses after switching to another record', async () => {
    let finish;
    getHistory.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await mount();
    rows()[1].click();
    await flush();
    finish([entry]);
    await flush();
    expect(title()).toBe('TEST-02');
    expect(history()).not.toContain(entry.Note__c);
});

it('keeps queue refresh, history failure and retry states separate', async () => {
    getHistory.mockRejectedValueOnce(new Error('offline'));
    await mount();
    expect(history()).toContain('Could not load');
    find('[data-action="retry"]').click();
    await flush();
    expect(history()).toContain('No reviews recorded');
    listClaims.mockRejectedValueOnce(new Error('offline'));
    refresh().click();
    await flush();
    expect(title()).toBe('TEST-01');
    expect(find('.error').textContent).toContain('previous results');
    expect(refresh().disabled).toBe(false);
});

it('uses the full server queue of 201 claims for due order, counts and reference search', async () => {
    const others = Array.from({ length: 200 }, (_, i) => ({
        ...second, Id: 'other' + i, Reference__c: 'Later-' + i
    }));
    await mount([...others, first]);
    expect(title()).toBe(first.Reference__c);
    expect(rows()).toHaveLength(6);
    expect(find('[data-status="All"]').textContent).toContain('201');
    expect(find('.pager').textContent).toContain('Page 1 of 34');
    await input('lightning-input', 'Later-199');
    expect(listClaims).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'Later-199', cursor: null }));
    expect(title()).toBe('Later-199');
});

it('round-trips opaque cursors, preserves off-page notes and invalidates only stale choices', async () => {
    await mount([first, ...Array.from({ length: 7 }, (_, i) => ({ ...second, Id: 's' + i }))]);
    await edit();
    find('[data-step="1"]').click();
    await flush();
    expect(listClaims).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'page:6', draftIds: [first.Id] }));
    await element.refresh();
    find('[data-step="-1"]').click();
    await flush();
    expect(find('lightning-textarea').value).toBe('Ready for review.');
    expect(find('lightning-combobox').value).toBe('In Review');
    find('[data-status="In Review"]').click();
    await flush();
    accessible[0] = changed;
    await element.refresh();
    find('[data-status="All"]').click();
    await flush();
    rows()[0].click();
    await flush();
    expect(find('lightning-textarea').value).toBe('Ready for review.');
    expect(find('lightning-combobox').value).toBe('');
    expect(save().disabled).toBe(true);
});

it('ignores slow responses for earlier search text even during a newer debounce', async () => {
    await mount();
    let finish;
    listClaims.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await input('lightning-input', 'Optical');
    const control = find('lightning-input');
    control.value = 'Consultation';
    control.dispatchEvent(new CustomEvent('change'));
    finish(pageFor({ search: 'Optical' }));
    await flush();
    expect(title()).toBe('TEST-01');
    await new Promise(resolve => setTimeout(resolve, 265));
    expect(title()).toBe('TEST-01');
    expect(rows()).toHaveLength(1);
    expect(refresh().disabled).toBe(false);
});

it('displays escalations, filters them on the server and keeps overall metrics independent', async () => {
    await mount([first, { ...second, Escalated__c: true }]);
    expect(find('[data-metric="Overdue"] strong').textContent).toBe('8');
    await input('[data-filter="escalated"]', true, 'checked');
    expect(title()).toBe('TEST-02');
    expect(find('.ticket .escalation').textContent).toBe('Escalated');
    expect(find('.detail .escalation')).not.toBeNull();
    expect(find('[data-status="All"]').textContent).toContain('1');
    expect(find('[data-metric="Escalated"] strong').textContent).toBe('4');
    expect(getStats).toHaveBeenCalledTimes(1);
});

it('recovers from a stats failure without blocking the worklist', async () => {
    getStats.mockRejectedValueOnce(new Error('offline'));
    await mount();
    expect(find('.error').textContent).toMatch(/Totals unavailable/);
    expect(rows()).toHaveLength(2);
    await element.refresh();
    await flush();
    expect(find('[data-metric="Open"] strong').textContent).toBe('21');
    expect(find('.error')).toBeNull();
});

it.each(['Active','Expired','Not found'])('displays the %s policy result without saving the claim', async status => {
    verifyPolicy.mockResolvedValue({ status, plan: 'Sample plan', policyRef: 'EX-001', asOf: '2026-10-07' });
    await mount();
    find('[data-action="verify"]').click();
    await flush();
    expect(verifyPolicy).toHaveBeenCalledWith({ claimId: first.Id });
    expect(find('.result').textContent).toContain(status);
    expect(find('.result').textContent).toContain('EX-001');
    expect(transition).not.toHaveBeenCalled();
    rows()[1].click();
    await flush();
    expect(find('.result')).toBeNull();
});

it('does not leak a delayed policy result into another claim and allows retries after errors', async () => {
    let finish;
    verifyPolicy.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
        .mockRejectedValueOnce(new Error('private failure details'))
        .mockResolvedValueOnce({ status: 'Not found' });
    await mount();
    find('[data-action="verify"]').click();
    await flush();
    expect(find('[data-action="verify"]').disabled).toBe(true);
    rows()[1].click();
    await flush();
    find('[data-action="verify"]').click();
    await flush();
    finish({ status: 'Active', plan: 'First plan' });
    await flush();
    expect(find('.result')).toBeNull();
    expect(find('.policy .error').textContent).not.toContain('private failure details');
    find('[data-action="verify"]').click();
    await flush();
    expect(find('.result').textContent).toContain('Not found');
    expect(find('.policy .error')).toBeNull();
    verifyPolicy.mockRejectedValueOnce({ body: { message: 'INVALID: Synthetic claims only.' } });
    find('[data-action="verify"]').click();
    await flush();
    expect(find('.result')).toBeNull();
    expect(find('.policy .error').textContent).toContain('twelve demo claims');
});
