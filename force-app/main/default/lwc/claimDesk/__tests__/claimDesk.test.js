import { createElement } from 'lwc';
import ClaimDesk from 'c/claimDesk';
import listClaims from '@salesforce/apex/ClaimDeskController.listClaims';
import getHistory from '@salesforce/apex/ClaimDeskController.getHistory';
import transition from '@salesforce/apex/ClaimDeskController.transition';

jest.mock('@salesforce/apex/ClaimDeskController.listClaims', () => ({ default: jest.fn() }), { virtual: true });
jest.mock('@salesforce/apex/ClaimDeskController.getHistory', () => ({ default: jest.fn() }), { virtual: true });
jest.mock('@salesforce/apex/ClaimDeskController.transition', () => ({ default: jest.fn() }), { virtual: true });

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

async function mount(records = [second, first]) {
    listClaims.mockResolvedValue(records);
    element = createElement('c-claim-desk', { is: ClaimDesk });
    document.body.appendChild(element);
    await flush();
}

async function input(selector, value, property = 'value') {
    const control = find(selector);
    control[property] = value;
    control.dispatchEvent(new CustomEvent('change', { detail: { value } }));
    await flush();
}

async function edit(status = 'In Review', note = 'Ready for review.') {
    await input('lightning-combobox', status);
    await input('lightning-textarea', note);
}

beforeEach(() => {
    getHistory.mockResolvedValue([]);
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
    await input('.tools lightning-input:last-child', true, 'checked');
    expect(find('.empty').textContent).toMatch(/No claims match/);
    expect(find('.editor')).toBeNull();
    await input('lightning-input', '');
    expect(title()).toBe('TEST-01');
    find('[data-status="In Review"]').click();
    await flush();
    expect(rows()).toHaveLength(0);
    await input('.tools lightning-input:last-child', false, 'checked');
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
    listClaims.mockResolvedValue([changed]);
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
    listClaims.mockResolvedValueOnce([]);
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
