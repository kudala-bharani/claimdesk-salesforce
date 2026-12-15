// Copy only the hosted demo and its twelve public JSON responses to the publish directory.
import { readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
const out = 'dist/site';
const page = await readFile('dist/index.html','utf8');
if (!page.includes("connect-src 'self'") || page.includes('id="policy-fixtures"')) {
    throw Error('Expected the hosted Lightning preview.');
}
await rm(out, { recursive:true, force:true });
await mkdir(join(out,'policies'), { recursive:true });
await writeFile(join(out,'index.html'),page);
for (let id = 1001; id <= 1012; id++) {
    const key = 'DEMO-' + id;
    const file = join('policies',key + '.json');
    const raw = await readFile(join('public',file));
    if (JSON.parse(raw).policyRef !== key) throw Error('Unexpected fixture in ' + file);
    await writeFile(join(out,file),raw);
}
