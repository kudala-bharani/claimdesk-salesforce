import { LightningElement, api } from 'lwc';
import listClaims from '@salesforce/apex/ClaimDeskController.listClaims';
import getHistory from '@salesforce/apex/ClaimDeskController.getHistory';
import transition from '@salesforce/apex/ClaimDeskController.transition';

const PAGE_SIZE = 6;
const ALL = 'All';
// Present only useful choices. The trigger also enforces the workflow for API clients.
const NEXT = {
    New: ['In Review'],
    'In Review': ['Needs Information', 'Resolved'],
    'Needs Information': ['In Review'],
    Resolved: ['In Review']
};

function byDueDate(left, right) {
    const dateA = left.Review_Due__c || '9999-12-31';
    const dateB = right.Review_Due__c || '9999-12-31';
    return dateA.localeCompare(dateB) ||
        Number(right.Priority__c === 'High') - Number(left.Priority__c === 'High') ||
        left.Name.localeCompare(right.Name);
}

function changeError(error) {
    const message = error?.body?.message || '';
    if (message.startsWith('CONFLICT:')) {
        return { blocked: true, error: 'This claim changed. Refresh the queue and review the latest status before saving. Your note is kept.' };
    }
    if (/^(FORBIDDEN|NOT_FOUND):/.test(message)) {
        return { blocked: true, error: 'This claim is unavailable or you no longer have access. Refresh the queue.' };
    }
    if (message.startsWith('INVALID:')) {
        return { error: message.slice('INVALID:'.length).trim() };
    }
    return { error: 'Could not confirm the update. Your note is kept. Refresh to check the status or try again.' };
}

export default class ClaimDesk extends LightningElement {
    records = [];
    selectedId;
    drafts = {};
    history = [];
    historyRequest = 0;
    loadingHistory = false;
    historyError = '';
    loading = false;
    saving = false;
    listError = '';
    announcement = '';
    search = '';
    highOnly = false;
    status = ALL;
    page = 1;
    focusDetails = false;

    connectedCallback() {
        this.refresh();
    }

    renderedCallback() {
        if (this.focusDetails) {
            this.focusDetails = false;
            this.refs.detailTitle?.focus();
        }
    }

    get busy() {
        return this.loading || this.saving;
    }

    get selected() {
        return this.records.find(claim => claim.Id === this.selectedId);
    }

    get draft() {
        return this.drafts[this.selectedId] || { note: '', next: '' };
    }

    get choices() {
        return (NEXT[this.selected?.Status__c] || []).map(value => ({ label: value, value }));
    }

    get noteLength() {
        return this.draft.note.trim().length;
    }

    get cannotSave() {
        return this.busy || !this.selected || Boolean(this.draft.blocked) ||
            this.noteLength < 10 || this.noteLength > 500 ||
            !this.choices.some(option => option.value === this.draft.next);
    }

    get actionLabel() {
        return this.saving ? 'Saving…' : 'Save review';
    }

    get hasHistory() {
        return this.history.length > 0;
    }

    get matching() {
        const term = this.search.trim().toLowerCase();
        return this.records.filter(claim =>
            (!this.highOnly || claim.Priority__c === 'High') &&
            (!term || [claim.Name, claim.Reference__c, claim.Member__c, claim.Service__c, claim.Provider__c]
                .some(value => value?.toLowerCase().includes(term)))
        );
    }

    get filters() {
        const matches = this.matching;
        return [ALL, ...Object.keys(NEXT)].map(label => ({
            label,
            count: label === ALL ? matches.length : matches.filter(row => row.Status__c === label).length,
            active: String(this.status === label)
        }));
    }

    get filtered() {
        return this.matching.filter(claim => this.status === ALL || this.status === claim.Status__c);
    }

    get pageCount() {
        return Math.max(1, Math.ceil(this.filtered.length / PAGE_SIZE));
    }

    get firstPage() {
        return this.busy || this.page <= 1;
    }

    get lastPage() {
        return this.busy || this.page >= this.pageCount;
    }

    get rows() {
        const start = (this.page - 1) * PAGE_SIZE;
        return this.filtered.slice(start, start + PAGE_SIZE).map(row => ({
            ...row,
            active: String(row.Id === this.selectedId),
            high: row.Priority__c === 'High',
            hasDraft: Boolean(this.drafts[row.Id]?.note || this.drafts[row.Id]?.next)
        }));
    }

    get hasRows() {
        return this.rows.length > 0;
    }

    get emptyMessage() {
        if (this.loading) return 'Loading claims…';
        if (this.records.length) return 'No claims match these filters.';
        return this.listError ? 'Refresh to try again.' : 'No claims are available to you.';
    }

    @api
    async refresh() {
        if (this.busy) return;
        this.loading = true;
        this.listError = '';
        this.announcement = '';
        try {
            const incoming = await listClaims();
            // Only retain notes for claims still in the authorized result set.
            // A newer revision requires the reviewer to choose a status again.
            const drafts = {};
            for (const claim of incoming) {
                const old = this.drafts[claim.Id];
                if (!old) continue;
                const changed = old.version !== claim.Version__c || old.blocked;
                drafts[claim.Id] = {
                    note: old.note,
                    next: changed ? '' : old.next,
                    version: claim.Version__c,
                    error: changed ? 'Review the latest claim and choose a new status. Your note is kept.' : ''
                };
            }
            this.drafts = drafts;
            this.records = [...incoming].sort(byDueDate);
            this.ensureSelection(true);
        } catch {
            this.listError = this.records.length
                ? 'Refresh failed. Showing the previous results. Try again.'
                : 'Unable to load claims. Check your access and try again.';
        } finally {
            this.loading = false;
        }
    }

    ensureSelection(reloadHistory = false) {
        this.page = Math.min(this.page, this.pageCount);
        const visible = this.rows;
        if (!visible.some(row => row.Id === this.selectedId)) {
            this.selectedId = visible[0]?.Id;
            reloadHistory = true;
        }
        if (reloadHistory) this.loadHistory();
    }

    async loadHistory() {
        const request = ++this.historyRequest;
        const claimId = this.selectedId;
        this.history = [];
        this.historyError = '';
        this.loadingHistory = Boolean(claimId);
        if (!claimId) return;
        try {
            const entries = await getHistory({ claimId });
            if (request === this.historyRequest) this.history = entries;
        } catch {
            if (request === this.historyRequest) this.historyError = 'Could not load review history.';
        } finally {
            if (request === this.historyRequest) this.loadingHistory = false;
        }
    }

    filterChanged() {
        this.page = 1;
        this.announcement = '';
        this.ensureSelection();
    }

    handleSearch(event) {
        this.search = event.target.value || '';
        this.filterChanged();
    }

    handlePriority(event) {
        this.highOnly = event.target.checked;
        this.filterChanged();
    }

    handleFilter(event) {
        this.status = event.currentTarget.dataset.status;
        this.filterChanged();
    }

    handlePage(event) {
        const requested = this.page + Number(event.currentTarget.dataset.step);
        if (this.busy || requested < 1 || requested > this.pageCount) return;
        this.page = requested;
        this.announcement = '';
        this.ensureSelection();
    }

    handleSelection(event) {
        if (this.busy) return;
        const id = event.currentTarget.dataset.claim;
        this.focusDetails = true;
        if (id !== this.selectedId) {
            this.selectedId = id;
            this.announcement = '';
            this.loadHistory();
        } else {
            this.focusDetails = false;
            this.refs.detailTitle?.focus();
        }
    }

    setDraft(values) {
        this.drafts = {
            ...this.drafts,
            [this.selectedId]: { ...this.draft, version: this.selected.Version__c, ...values }
        };
    }

    handleStatus(event) {
        if (this.busy) return;
        this.announcement = '';
        this.setDraft({ next: event.detail.value, error: this.draft.blocked ? this.draft.error : '' });
    }

    handleNote(event) {
        if (this.busy) return;
        this.announcement = '';
        this.setDraft({ note: event.target.value || '' });
    }

    async save() {
        if (this.cannotSave) return;
        this.saving = true;
        this.announcement = '';
        const claimId = this.selectedId;
        const expectedVersion = this.draft.version;
        try {
            const updated = await transition({
                claimId,
                nextStatus: this.draft.next,
                note: this.draft.note.trim(),
                expectedVersion
            });
            this.records = this.records.map(claim => claim.Id === claimId ? updated : claim).sort(byDueDate);
            const remaining = { ...this.drafts };
            delete remaining[claimId];
            this.drafts = remaining;
            this.announcement = updated.Reference__c + ' moved to ' + updated.Status__c + '.';
            this.ensureSelection(true);
        } catch (error) {
            this.setDraft(changeError(error));
        } finally {
            this.saving = false;
        }
    }
}
