import { createPreview, hostedLookup } from './mock.mjs';

const bundled = document.getElementById('policy-fixtures');
const fixtures = bundled && JSON.parse(bundled.textContent);
const simulate = document.getElementById('conflict');

export const { listClaims, getStats, getHistory, transition, verifyPolicy } = createPreview({
    lookup: bundled ? reference => fixtures[reference] : hostedLookup,
    conflict() {
        const armed = simulate.checked;
        simulate.checked = false;
        return armed;
    }
});
