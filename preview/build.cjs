// Compile the actual worklist with LWC OSS. The adapters below are never deployed to Salesforce.
const { transformSync } = require('@lwc/compiler');
const { rollup } = require('rollup');
const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');
const { resolve, dirname, join, basename } = require('node:path');
const root = resolve(__dirname, '..');
const worklist = join(root, 'force-app/main/default/lwc/claimDesk');
const read = file => readFileSync(file, 'utf8');
const engine = require.resolve('@lwc/engine-dom');
const apiVersion = Number(JSON.parse(read(join(root, 'sfdx-project.json'))).sourceApiVersion);
const controls = new Set(['input', 'textarea', 'combobox', 'formattedNumber', 'formattedDateTime']);
const apex = '@salesforce/apex/ClaimDeskController.';

const previewModules = {
    name: 'preview-worklist',
    resolveId(id) {
        if (id === 'lwc') return engine;
        if (id === 'c/claimDesk') return join(worklist, 'claimDesk.js');
        if (id.startsWith('lightning/') && controls.has(id.slice(10))) return id;
        if (id.startsWith(apex)) return id;
        if (id.startsWith('./') && /\.(css|html)(\?.*)?$/.test(id)) return id;
        if (id === 'preview-data') return join(__dirname, 'service.mjs');
        return null;
    },
    load(id) {
        if (id === engine) {
            return read(engine).replaceAll('process.env.NODE_ENV', '"production"')
                .replaceAll(/process\.env\.[A-Z_]+/g, 'undefined');
        }
        if (id.startsWith(apex)) {
            return `export { ${id.slice(apex.length)} as default } from 'preview-data';`;
        }
        if (id.endsWith('?scoped=true')) return 'export default undefined;';
        if (id.startsWith('lightning/') || id.startsWith('./') || id.startsWith(worklist)) {
            const file = id.startsWith('lightning/') ? id.slice(10) + '.js' : basename(id);
            const name = file.split('.')[0];
            const real = name === 'claimDesk';
            let source;
            if (real) {
                source = read(join(worklist, file));
                // Match the basic browser style resets provided by Lightning Experience.
                if (file.endsWith('.css')) source = '*{box-sizing:border-box} h1,h2,h3,p{margin:0}\n' + source;
            } else if (controls.has(name)) {
                const type = file.split('.').pop();
                source = read(join(__dirname, type === 'html' ? file : 'adapter.' + type));
            } else {
                throw Error('Unknown component ' + id);
            }
            return transformSync(source, file, { namespace: real ? 'c' : 'lightning', name, apiVersion }).code;
        }
        return null;
    }
};

async function build() {
    const bundle = await rollup({
        input: join(__dirname, 'main.mjs'), plugins: [previewModules],
        onwarn(warning, warn) {
            if (warning.code === 'UNRESOLVED_IMPORT') throw new Error(warning.message);
            warn(warning);
        }
    });
    const { output } = await bundle.generate({ format: 'iife' });
    await bundle.close();
    const code = output[0].code.replace(/<\/script/gi, '<\\/script');
    const license = read(join(dirname(engine), '../LICENSE.md')).replaceAll('-->', '-- >');
    const template = read(join(__dirname, 'index.html'));
    const fixtures = {};
    for (let n = 1001; n <= 1012; n++) {
        const key = 'DEMO-' + n;
        fixtures[key] = JSON.parse(read(join(root, 'public/policies', key + '.json')));
        if (fixtures[key].policyRef !== key) throw Error('Wrong policy reference for ' + key);
    }
    mkdirSync(join(root, 'dist'), { recursive: true });
    for (const offline of [true, false]) {
        const fixtureData = JSON.stringify(fixtures).replaceAll('<', '\\u003c');
        const fixtureTag = offline ? `<script type="application/json" id="policy-fixtures">${fixtureData}</script>` : '';
        const page = template
            .replaceAll('{{mode}}', offline ? 'Offline preview' : 'Interactive preview')
            .replace('{{connection}}', offline ? "'none'" : "'self'")
            .replace('<!-- bundle -->', () => `${fixtureTag}\n<!--\n${license}\n-->\n<script>${code}</script>`);
        const file = offline ? 'ClaimDesk_Preview.html' : 'index.html';
        writeFileSync(join(root, 'dist', file), page);
        console.log('Built dist/' + file);
    }
}
build().catch(error => { console.error(error); process.exitCode = 1; });
