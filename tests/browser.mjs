// Exercise the compiled LWC in both deployment modes, with no Salesforce login.
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const base = '/claimdesk-salesforce/';
const server = createServer(async (req, res) => {
    const name = req.url.slice(base.length) || 'index.html';
    if (!req.url.startsWith(base) || !/^(index\.html|policies\/DEMO-10\d\d\.json)$/.test(name)) {
        res.writeHead(404).end();
        return;
    }
    try {
        const file = await readFile('dist/site/' + name);
        const mime = name.endsWith('json') ? 'application/json' : 'text/html';
        res.writeHead(200, {'Content-Type': mime + '; charset=utf-8'}).end(file);
    } catch { res.writeHead(404).end(); }
});

async function walkthrough(browser, address, hosted) {
    const page = await browser.newPage({ viewport: {width: 1280, height: 1024} });
    const problems = [];
    const calls = [];
    page.on('pageerror', e => problems.push(e.message));
    page.on('request', req => {
        if (req.resourceType() === 'fetch') calls.push(req.url());
    });
    page.setDefaultTimeout(5000);
    const el = selector => page.locator(selector);
    const action = name => el('[data-action="' + name + '"]');
    const metric = name => el('[data-metric="' + name + '"] strong').innerText();
    const rows = el('[data-claim]');
    const note = el('textarea');
    const status = el('select');
    const search = el('input[type="search"]');
    await page.goto(address);
    await rows.first().waitFor();
    assert.equal(await el('h2').innerText(), 'CD-DEMO-1001');
    assert.equal(await rows.count(), 6);
    assert.equal(await metric('Open'), '10');
    assert.equal(await metric('Overdue'), '2');
    assert.equal(await metric('Escalated'), '2');
    assert.equal(await metric('Resolved'), '2');
    if (hosted) {
        await page.route('**/policies/DEMO-1001.json', route => route.fulfill({status:503}), {times:1});
        await action('verify').click();
        await el('.policy .error').waitFor();
    }
    await action('verify').click();
    await el('[data-policy="Active"]').waitFor();
    assert.match(await el('.result').innerText(), /Summit Standard/);
    if (hosted && process.env.DEMO_SCREENSHOT) {
        await page.screenshot({path:process.env.DEMO_SCREENSHOT, fullPage:true});
    }

    await el('[data-filter="escalated"] input').check();
    assert.equal(await rows.count(),2);
    assert.equal(await metric('Open'),'10');
    await el('[data-filter="escalated"] input').uncheck();
    assert.equal(await action('save').isDisabled(),true);
    await status.selectOption('In Review');
    const draft = 'Checking the original submission.';
    await note.fill(draft);
    await el('[data-step="1"]').click();
    await action('refresh').click();
    await el('[data-step="-1"]').click();
    assert.equal(await note.inputValue(),draft);
    await action('save').click();
    await el('.success').waitFor();
    assert.equal(await note.inputValue(),'');
    assert.match(await el('.history').innerText(), /original submission/);

    await status.selectOption('Resolved');
    await note.fill('Reviewed the complete attachment.');
    await el('#conflict').check();
    await action('save').click();
    await el('.editor .error').waitFor();
    await action('refresh').click();
    assert.equal(await note.inputValue(),'Reviewed the complete attachment.');
    assert.equal(await action('save').isDisabled(),true);
    await status.selectOption('In Review');
    await action('save').click();
    await el('.success').waitFor();
    await status.selectOption('Resolved');
    await note.fill('Confirmed the correction after rechecking.');
    await action('save').click();
    await el('.success').waitFor();
    assert.equal(await metric('Resolved'), '3');
    assert.equal(await metric('Overdue'), '1');
    assert.equal(await metric('Escalated'), '1');

    for (const [ref, result] of [['1003','Expired'],['1012','Not found']]) {
        await search.fill('CD-DEMO-' + ref);
        await page.locator('h2').filter({hasText:'CD-DEMO-' + ref}).waitFor();
        assert.equal(await rows.count(), 1);
        await action('verify').click();
        await el('[data-policy="' + result + '"]').waitFor();
    }
    await el('#reset').click();
    await el('h2').filter({hasText:'CD-DEMO-1001'}).waitFor();
    assert.equal(await metric('Resolved'), '2');
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await rows.nth(1).click();
    await action('verify').click();
    await el('[data-policy]').waitFor();
    assert.deepEqual(problems,[]);
    if (hosted) {
        assert.ok(calls.length >= 4);
        assert.ok(calls.every(url => url.startsWith(address + 'policies/DEMO-') && url.endsWith('.json')));
    } else assert.deepEqual(calls,[]);
    await page.close();
    console.log((hosted ? 'Hosted' : 'Offline') + ' walkthrough passed on desktop and mobile.');
}

const browser = await chromium.launch(process.env.CHROME_PATH ?
    {executablePath:process.env.CHROME_PATH} : {channel:'chrome'});
try {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    await walkthrough(browser,'http://127.0.0.1:' + server.address().port + base,true);
    await walkthrough(browser,pathToFileURL('dist/ClaimDesk_Preview.html').href,false);
} finally {
    await browser.close();
    server.close();
}
