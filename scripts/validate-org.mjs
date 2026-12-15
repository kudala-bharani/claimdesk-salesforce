// Dry run only. Credentials remain in the local Salesforce CLI credential store.
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const testClasses = [
    'ClaimDeskControllerTest', 'ClaimDeskRestTest', 'ClaimDeskCoverageTest', 'ClaimDeskEscalationTest'
];

export function validationCommand(org, alias) {
    if (!org || !(org.IsSandbox === true || org.OrganizationType === 'Developer Edition')) {
        throw Error('Validation requires a sandbox or Developer Edition org.');
    }
    return ['project','deploy','start','--dry-run','--source-dir','force-app','--target-org',alias,
        '--test-level','RunSpecifiedTests',...testClasses.flatMap(name => ['--tests',name]),
        '--wait','20','--coverage-formatters','text-summary','--junit','--results-dir','coverage/salesforce'];
}

function sf(args, capture = false) {
    const run = spawnSync('sf', args, {encoding:'utf8', stdio:capture ? 'pipe' : 'inherit'});
    if (run.error) throw Error('Install Salesforce CLI and make sure sf is on PATH.');
    if (run.status !== 0) {
        throw Error(capture ? 'Check your development org connection or run npm run validate:org -- --login.'
            : 'The Salesforce CLI command did not finish successfully. Review its output.');
    }
    return run.stdout;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const alias = 'claimdesk-dev';
        if (process.argv.includes('--login')) sf(['org','login','web','--alias',alias]);
        const query = sf(['data','query','--target-org',alias,'--query',
            'SELECT IsSandbox, OrganizationType FROM Organization','--json'],true);
        const orgs = JSON.parse(query).result?.records;
        if (orgs?.length !== 1) throw Error('Unable to verify this Salesforce org.');
        sf(validationCommand(orgs[0],alias));
    } catch (err) {
        console.error(err instanceof SyntaxError ? 'Could not read the org type.' : err.message);
        process.exitCode = 1;
    }
}
