// Read-only synthetic policy provider. No org connection, credentials or dependencies.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

// Load only fixed, public fixtures. Never build a filesystem path from a request.
function loadSnapshots() {
    const snapshots = new Map();
    for (let i = 1001; i <= 1012; i++) {
        const ref = 'DEMO-' + i;
        const route = '/policies/' + ref + '.json';
        const raw = readFileSync(new URL('../public' + route, import.meta.url));
        const data = JSON.parse(raw);
        if (data.policyRef !== ref || raw.length > 2048 ||
            Object.keys(data).sort().join(',') !== 'asOf,plan,policyRef,status') {
            throw new Error('Invalid public snapshot for ' + ref);
        }
        snapshots.set(route, raw);
    }
    return snapshots;
}

export function createPolicyService() {
    const snapshots = loadSnapshots();
    return createServer((request, response) => {
        const route = request.url.split('?', 1)[0];
        const snapshot = snapshots.get(route);
        const readable = request.method === 'GET' || request.method === 'HEAD';
        let status = 200;
        let body = snapshot;
        if (!snapshot) {
            status = 404;
            body = Buffer.from('{"error":"NOT_FOUND"}');
        } else if (!readable) {
            status = 405;
            response.setHeader('Allow', 'GET, HEAD');
            body = Buffer.from('{"error":"METHOD_NOT_ALLOWED"}');
        }
        response.writeHead(status, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': body.length,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': status === 200 ? 'public, max-age=300' : 'no-store'
        });
        response.end(request.method === 'HEAD' ? undefined : body);
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const host = process.env.HOST || '127.0.0.1';
    const port = Number(process.env.PORT || '8787');
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('PORT must be an integer from 1 through 65535.');
    }
    const server = createPolicyService();
    server.listen(port, host, () => {
        console.log('ClaimDesk demo policies at http://' + host + ':' + port + '/policies/DEMO-1001.json');
    });
}
