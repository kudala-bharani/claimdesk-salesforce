import { LightningElement, api } from 'lwc';
import listClaims from '@salesforce/apex/ClaimDeskController.listClaims';
import getHistory from '@salesforce/apex/ClaimDeskController.getHistory';
import transition from '@salesforce/apex/ClaimDeskController.transition';
import getStats from '@salesforce/apex/ClaimDeskController.getStats';
import verifyPolicy from '@salesforce/apex/ClaimDeskController.verifyPolicy';

const PAGE_SIZE = 6;
const ALL = 'All';
// Present only useful choices. The trigger also enforces the workflow for API clients.
const NEXT = {
    New: ['In Review'],
    'In Review': ['Needs Information', 'Resolved'],
    'Needs Information': ['In Review'],
    Resolved: ['In Review']
};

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
    escalatedOnly = false;
    counts = {};
    cursors = [null];
    nextCursor = null;
    listRequest = 0;
    searchTimer;
    statsRequest = 0;
    stats;
    statsError = false;
    policyRequest = 0;
    policy;
    policyLoading = false;
    policyError = '';
    focusDetails = false;

    connectedCallback() {
        this.refresh();
    }

    disconnectedCallback() {
        clearTimeout(this.searchTimer);
        ++this.listRequest;
        ++this.statsRequest;
        ++this.historyRequest;
        this.resetPolicy();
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

    get filters() {
        return [ALL, ...Object.keys(NEXT)].map(label => ({
            label,
            count: this.counts[label] ?? 0,
            active: String(this.status === label)
        }));
    }

    get metrics() {
        return ['Open', 'Overdue', 'Escalated', 'Resolved'].map(label => ({
            label,
            value: this.stats?.[label.toLowerCase()] ?? '—'
        }));
    }

    get page() {
        return this.cursors.length;
    }

    get pageCount() {
        return Math.max(this.page, Math.ceil((this.counts[this.status] || 0) / PAGE_SIZE));
    }

    get firstPage() {
        return this.busy || this.page <= 1;
    }

    get lastPage() {
        return this.busy || !this.nextCursor;
    }

    get rows() {
        return this.records.map(row => ({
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
        if (this.search || this.highOnly || this.escalatedOnly || this.status !== ALL) return 'No claims match these filters.';
        return this.listError ? 'Refresh to try again.' : 'No claims are available to you.';
    }

    @api
    async refresh() {
        if (this.saving) return;
        this.announcement = '';
        await Promise.all([this.loadPage(this.cursors), this.loadStats()]);
    }

    async loadStats() {
        const request = ++this.statsRequest;
        try {
            const result = await getStats();
            if (request === this.statsRequest) {
                this.stats = result;
                this.statsError = false;
            }
        } catch {
            if (request === this.statsRequest) {
                this.stats = undefined;
                this.statsError = true;
            }
        }
    }

    // The server checks access to every drafted claim independently of page and
    // filters. Only a confirmed loss of access or removal drops a pending note.
    reconcileDrafts(versions) {
        const retained = {};
        for (const [id, old] of Object.entries(this.drafts)) {
            const version = versions[id];
            if (version == null) continue;
            const changed = old.version !== version || old.blocked;
            retained[id] = changed ? {
                version,
                note: old.note,
                next: '',
                error: 'Review the latest claim and choose a new status. Your note is kept.'
            } : old;
        }
        this.drafts = retained;
    }

    async loadPage(cursors, changingFilters = false) {
        clearTimeout(this.searchTimer);
        const request = ++this.listRequest;
        this.loading = true;
        this.listError = '';
        try {
            const result = await listClaims({
                search: this.search.trim(),
                status: this.status,
                highOnly: this.highOnly,
                escalatedOnly: this.escalatedOnly,
                cursor: cursors[cursors.length - 1],
                draftIds: Object.keys(this.drafts)
            });
            if (request !== this.listRequest) return;
            if (!result.records.length && cursors.length > 1) {
                // A save or another review may have removed the last item.
                await this.loadPage([null], changingFilters);
                return;
            }
            this.reconcileDrafts(result.draftVersions);
            this.cursors = cursors;
            this.nextCursor = result.nextCursor;
            this.counts = result.counts;
            this.records = result.records;
            if (!this.selected) this.selectedId = this.records[0]?.Id;
            this.resetPolicy();
            this.loadHistory();
        } catch (error) {
            if (request !== this.listRequest) return;
            const denied = error?.body?.message?.startsWith('FORBIDDEN:');
            if (denied || changingFilters) {
                this.records = [];
                this.counts = {};
                this.cursors = [null];
                this.nextCursor = null;
                this.selectedId = undefined;
                this.resetPolicy();
                this.loadHistory();
                if (denied) this.drafts = {};
            }
            this.listError = this.records.length
                ? 'Refresh failed. Showing the previous results. Try again.'
                : 'Unable to load claims. Check your access and try again.';
        } finally {
            if (request === this.listRequest) this.loading = false;
        }
    }

    get policyLabel() {
        if (this.policyLoading) return 'Checking…';
        if (this.policyError) return 'Retry check';
        return this.policy ? 'Check again' : 'Verify policy';
    }

    get cannotVerify() {
        return this.busy || this.policyLoading;
    }

    resetPolicy() {
        ++this.policyRequest;
        this.policy = undefined;
        this.policyLoading = false;
        this.policyError = '';
    }

    async checkPolicy() {
        if (this.cannotVerify || !this.selectedId) return;
        const request = ++this.policyRequest;
        this.policyLoading = true;
        this.policy = undefined;
        this.policyError = '';
        try {
            const result = await verifyPolicy({ claimId: this.selectedId });
            if (request === this.policyRequest) this.policy = result;
        } catch (error) {
            if (request !== this.policyRequest) return;
            const message = error?.body?.message || '';
            if (message.startsWith('INVALID:')) {
                this.policyError = 'Policy verification is available only for the twelve demo claims.';
            } else if (/^(FORBIDDEN|NOT_FOUND):/.test(message)) {
                this.policyError = 'This claim is unavailable. Refresh the queue to check access.';
            } else {
                this.policyError = 'Unable to check this policy. Please try again.';
            }
        } finally {
            if (request === this.policyRequest) this.policyLoading = false;
        }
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

    filterChanged(debounce = false) {
        this.announcement = '';
        clearTimeout(this.searchTimer);
        // Invalidate an older response immediately, even during the debounce.
        ++this.listRequest;
        this.loading = true;
        this.cursors = [null];
        if (debounce) {
            this.searchTimer = setTimeout(() => this.loadPage([null], true), 250);
        } else {
            this.loadPage([null], true);
        }
    }

    handleSearch(event) {
        this.search = event.target.value || '';
        this.filterChanged(true);
    }

    handlePriority(event) {
        this.highOnly = event.target.checked;
        this.filterChanged();
    }

    handleEscalation(event) {
        this.escalatedOnly = event.target.checked;
        this.filterChanged();
    }

    handleFilter(event) {
        this.status = event.currentTarget.dataset.status;
        this.filterChanged();
    }

    handlePage(event) {
        const forward = event.currentTarget.dataset.step === '1';
        if (forward ? this.lastPage : this.firstPage) return;
        this.announcement = '';
        this.loadPage(forward ? [...this.cursors, this.nextCursor] : this.cursors.slice(0, -1));
    }

    handleSelection(event) {
        if (this.busy) return;
        const id = event.currentTarget.dataset.claim;
        this.focusDetails = true;
        if (id !== this.selectedId) {
            this.selectedId = id;
            this.resetPolicy();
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
            this.records = this.records.map(claim => claim.Id === claimId ? updated : claim);
            const remaining = { ...this.drafts };
            delete remaining[claimId];
            this.drafts = remaining;
            this.announcement = updated.Reference__c + ' moved to ' + updated.Status__c + '.';
            this.resetPolicy();
            await Promise.all([this.loadPage(this.cursors), this.loadStats()]);
        } catch (error) {
            this.setDraft(changeError(error));
        } finally {
            this.saving = false;
        }
    }
}
