// These are source checks. They do not execute Apex or emulate Salesforce permissions.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { XMLParser, XMLValidator } = require('fast-xml-parser');
const { ApexParserFactory, ApexErrorListener } = require('@apexdevtools/apex-parser');

const root = path.join(__dirname, '../force-app/main/default');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const files = fs.readdirSync(root, { recursive: true }).filter(f => !f.includes('__tests__'));
const xml = file => new XMLParser({ ignoreAttributes: false, parseTagValue: false }).parse(read(file));
const many = val => [].concat(val || []);
const object = name => xml(`objects/${name}/${name}.object-meta.xml`).CustomObject;
const field = (name, key) => xml(`objects/${name}/fields/${key}.field-meta.xml`).CustomField;
const permissions = name => xml(`permissionsets/ClaimDesk_${name}.permissionset-meta.xml`).PermissionSet;

test('metadata XML is well formed and targets the project API version', () => {
    const version = require('../sfdx-project.json').sourceApiVersion;
    for (const file of files.filter(f => f.endsWith('.xml'))) {
        assert.equal(XMLValidator.validate(read(file)), true, file);
        const data = Object.values(xml(file)).find(entry => entry['@_xmlns']);
        assert.equal(data['@_xmlns'], 'http://soap.sforce.com/2006/04/metadata', file);
        if (data.apiVersion) assert.equal(data.apiVersion, version, file);
    }
});

test('parse every class, trigger, inline SOQL query and anonymous seed script', () => {
    const errors = [];
    for (const file of [...files.filter(f => /\.(trigger|cls)$/.test(f)), ...fs.readdirSync(path.join(root, '../../../scripts/apex')).filter(f => f.endsWith('.apex')).map(f => '../../../scripts/apex/' + f)]) {
        class Report extends ApexErrorListener {
            apexSyntaxError(line, column, message) {
                errors.push(`${file}:${line}:${column}: ${message}`);
            }
        }
        const { parser } = ApexParserFactory.createLexerAndParser(read(file), new Report());
        if (file.endsWith('.trigger')) parser.triggerUnit();
        else if (file.endsWith('.cls')) parser.compilationUnit();
        else parser.anonymousUnit();
        if (!file.endsWith('.apex')) assert.ok(files.includes(file + '-meta.xml'), file);
    }
    assert.deepEqual(errors, []);
});

test('the worklist is available as a tab, app component and Experience Builder component', () => {
    const bundle = xml('lwc/claimDesk/claimDesk.js-meta.xml').LightningComponentBundle;
    assert.equal(bundle.isExposed, 'true');
    const targets = many(bundle.targets.target);
    for (const target of ['lightning__Tab','lightning__AppPage','lightningCommunity__Page']) {
        assert.ok(targets.includes(target), target);
    }
    const app = xml('applications/ClaimDesk.app-meta.xml').CustomApplication;
    assert.ok(many(app.tabs).includes('ClaimDesk_Worklist'));
    assert.equal(xml('tabs/ClaimDesk_Worklist.tab-meta.xml').CustomTab.lwcComponent, 'claimDesk');
    assert.match(read('aura/ClaimDeskHost/ClaimDeskHost.cmp'), /<c:claimDesk\b/);
    assert.match(read('lwc/claimDesk/claimDesk.js'), /@api\s+(async\s+)?refresh\(/);
});

test('the LWC calls only exposed controller methods, and both layers know every status', () => {
    const client = read('lwc/claimDesk/claimDesk.js');
    const controller = read('classes/ClaimDeskController.cls');
    const methods = Array.from(client.matchAll(/@salesforce\/apex\/ClaimDeskController\.(\w+)/g), m => m[1]);
    assert.deepEqual(methods.sort(), ['getHistory', 'getStats', 'listClaims', 'transition', 'verifyPolicy']);
    for (const name of methods) {
        assert.match(controller, new RegExp('@AuraEnabled[^{};]*public static [^{};]*\\b' + name + '\\('));
    }
    const statuses = field('Claim__c','Status__c').valueSet.valueSetDefinition.value;
    assert.deepEqual(statuses.filter(v => v.default === 'true').map(v => v.fullName), ['New']);
    for (const status of statuses) {
        assert.ok(client.includes(status.fullName), status.fullName);
        assert.ok(read('classes/ClaimDeskPolicy.cls').includes(status.fullName), status.fullName);
    }
});

test('reviewers may update only status and note, never write the history directly', () => {
    const role = permissions('Reviewer');
    const grants = many(role.objectPermissions);
    const history = grants.find(g => g.object === 'Claim_Review__c');
    assert.equal(history.allowRead, 'true');
    for (const k of ['allowEdit','allowCreate','allowDelete']) assert.equal(history[k], 'false');
    for (const g of grants) {
        assert.equal(g.modifyAllRecords, 'false');
        assert.equal(g.viewAllRecords, 'false');
    }
    assert.deepEqual(role.fieldPermissions.filter(p => p.editable === 'true').map(p => p.field).sort(),
        ['Claim__c.Review_Note__c','Claim__c.Status__c']);
    assert.deepEqual(many(role.classAccesses).map(c => c.apexClass), ['ClaimDeskController']);
    const integration = permissions('Integration');
    assert.ok(many(integration.classAccesses).some(c => c.apexClass === 'ClaimDeskRest'));
    assert.ok(many(integration.objectPermissions).some(g => g.object === 'Claim__c' && g.allowCreate === 'true'));
    for (const profile of [role, integration]) {
        for (const f of profile.fieldPermissions) assert.ok(field(...f.field.split('.')), f.field);
    }
});

test('private claims, inherited review visibility and limited high priority sharing', () => {
    assert.equal(object('Claim__c').sharingModel, 'Private');
    assert.equal(object('Claim_Review__c').sharingModel, 'ControlledByParent');
    assert.equal(field('Claim_Review__c','Claim__c').type, 'MasterDetail');
    const rules = xml('sharingRules/Claim__c.sharingRules-meta.xml').SharingRules;
    const rule = rules.sharingCriteriaRules;
    assert.equal(rule.sharedTo.group, 'ClaimDesk_Escalations');
    assert.deepEqual(rule.criteriaItems, {field: 'Priority__c',operation:'equals',value:'High'});
    assert.ok(!xml('groups/ClaimDesk_Escalations.group-meta.xml').Group.groupMembers);
});

test('reference uniqueness protects intake retries, and deadlines are assigned on creation only', () => {
    const ref = field('Claim__c','Reference__c');
    assert.equal(ref.unique, 'true');
    assert.equal(ref.externalId, 'true');
    const flow = xml('flows/ClaimDesk_Set_Review_Due.flow-meta.xml').Flow;
    assert.equal(flow.status, 'Active');
    assert.equal(flow.start.object,'Claim__c');
    assert.equal(flow.start.recordTriggerType,'Create');
    assert.equal(flow.start.triggerType,'RecordBeforeSave');
    assert.equal(flow.start.connector.targetReference, flow.assignments.name);
    assert.equal(flow.assignments.assignmentItems.assignToReference,'$Record.Review_Due__c');
    assert.equal(flow.assignments.assignmentItems.value.elementReference, flow.formulas.name);
});

test('the org validator only dry-runs a development org and includes every Apex suite', async () => {
    const { validationCommand } = await import('../scripts/validate-org.mjs');
    assert.throws(() => validationCommand({IsSandbox:false, OrganizationType:'Enterprise Edition'},'dev'));
    assert.throws(() => validationCommand(null,'dev'));
    const suites = files.filter(s => s.endsWith('Test.cls')).map(s => path.basename(s,'.cls')).sort();
    for (const org of [{IsSandbox:true}, {IsSandbox:false, OrganizationType:'Developer Edition'}]) {
        const args = validationCommand(org,'dev');
        assert.ok(args.includes('--dry-run'));
        assert.equal(args[args.indexOf('--target-org') + 1], 'dev');
        assert.deepEqual(args.filter((_,i) => args[i-1] === '--tests').sort(), suites);
        const workflow = read('../../../.github/workflows/sandbox.yml');
        for (const suite of suites) assert.ok(workflow.includes('--tests ' + suite));
    }
});
