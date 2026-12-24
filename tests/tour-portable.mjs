// Walks through the portable program in a real browser: node tests/tour-portable.mjs <folder for pictures> <model address>
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPortable } from '../scripts/build.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2], dir = mkdtempSync(join(tmpdir(), 'axiom-')), file = join(dir, 'axiom.mjs'); mkdirSync(out, { recursive: true });
writeFileSync(file, await buildPortable());
const p = spawn(process.execPath, [file, '--data', join(dir, 'data'), '--port', '0', '--model', 'test', '--model-url', process.argv[3]], { env: { PATH: process.env.PATH } }); let said = '';
p.stderr.on('data', (d) => process.stderr.write(d)); await new Promise((yes) => p.stdout.on('data', (d) => { said += d; if (/setup#[\w-]+/.test(said)) yes(); }));
const url = /http:\/\/localhost:\d+/.exec(said)[0], browser = await chromium.launch(), page = await (await browser.newContext({ viewport: { width: 360, height: 740 } })).newPage(), errors = [];
page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
try {
  await page.goto(url + '/setup' + /#[\w-]+/.exec(said)[0]); for (const f of await page.locator('input[type=password]').all()) await f.fill('only for this browser test');
  await page.locator('form button').last().click(); await page.getByText('What are you working on?').waitFor();
  const ask = async (t) => { await page.getByPlaceholder('Message AXIOM').fill(t); await page.keyboard.press('Enter'); if (await page.getByPlaceholder('Message AXIOM').inputValue()) await page.getByRole('button', { name: 'Send' }).click(); };
  await ask('What is 18% of 2,450?'); await page.locator('.big', { hasText: '441' }).waitFor(); await ask('Tell me the capital of France'); await page.getByText('Paris is the capital.').waitFor(); await page.screenshot({ path: join(out, 'portable-chat.png') });
  for (const at of ['work', 'projects', 'vault', 'more', 'schedules', 'providers', 'memory', 'backups', 'team', 'services', 'log']) {
    await page.goto(url + '/#' + at); await page.locator('h1').first().waitFor(); await page.waitForTimeout(400); await page.screenshot({ path: join(out, 'portable-' + at + '.png') });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), at); assert.equal((await page.locator('[role=alert]').allInnerTexts()).join(''), '', at);
  }
  assert.equal(await page.locator('a[href^="/connect"]').count(), 0);
  await page.goto(url + '/#services'); const id = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'pkcs1', format: 'pem' } });
  await page.getByLabel('App ID').fill('1'); await page.getByLabel('Name in the address').fill('none'); await page.getByLabel('Private key file').setInputFiles({ name: 'k.pem', mimeType: 'text/plain', buffer: Buffer.from(id.privateKey) });
  await page.getByRole('button', { name: 'Connect', exact: true }).click(); await page.locator('[role=alert]', { hasText: /\w/ }).first().waitFor(); console.log('A key GitHub does not know is refused:', await page.locator('[role=alert]').allInnerTexts());
  assert.deepEqual(errors.filter((e) => !/status of 4|status of 5/.test(e)), []); console.log('The portable program passed the browser walk');
} finally { await browser.close(); p.kill(); }
