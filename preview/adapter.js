// Only the Lightning base component properties used by the worklist are emulated.
import { api, LightningElement } from 'lwc';
export default class FieldAdapter extends LightningElement {
    @api label;
    @api name;
    @api type;
    @api disabled;
    @api required;
    @api placeholder;
    @api maxLength;
    @api options = [];
    @api formatStyle;
    @api timeZone;
    @api month;
    @api day;
    @api year;
    @api hour;
    @api minute;

    current = '';
    selected = false;
    @api get value() { return this.current; }
    set value(input) { this.current = input ?? ''; }
    @api get checked() { return this.selected; }
    set checked(input) { this.selected = Boolean(input); }

    get isCheckbox() { return this.type === 'checkbox'; }
    get formattedAmount() {
        return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(this.current);
    }
    get formattedDate() {
        if (!this.current) return '';
        const { year, month, day, hour, minute, timeZone } = this;
        return new Intl.DateTimeFormat('en-US', { year, month, day, hour, minute, timeZone })
            .format(new Date(this.current));
    }
    renderedCallback() {
        const menu = this.template.querySelector('select, textarea');
        if (menu && menu.value !== this.current) menu.value = this.current;
    }
    changed(event) {
        this.current = event.target.value;
        if (this.isCheckbox) this.selected = event.target.checked;
        this.dispatchEvent(new CustomEvent('change', { detail: { value: this.current } }));
    }
}
