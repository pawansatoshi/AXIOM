// Walks through the app in Chromium the way its owner uses it, and stops at the first thing that does not work.
// node tests/preview.mjs <out dir> "$PWD/tests/tour.mjs"   (AXE=<axe.min.js> adds the accessibility rules)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const OWNER = { id: 'owner', name: 'owner', role: 'owner', repos: ['*'] };
export default async ({ page, google, O }) => {
  const out = process.argv[2], ctx = page.context(), did = [];
  const ok = (name) => { did.push(name); console.log('ok', name); };
  let ai = () => ({ text: 'Take the **small** pump.\n\n- It needs 40 W\n- It is quiet\n\n| Pump | Watt |\n|---|---|\n| Small | 40 |\n\n```js\nconst watt = 40;\n```\nMore: https://example.com/pump <img src=x onerror=alert(1)>', model: '@cf/openai/gpt-oss-20b', tokens_in: 300, tokens_out: 90 });
  google.quiet(); page.setDefaultTimeout(9000);
  /** Runs the scheduler as it will run later. The gateway signs with the real time, so the clock goes back afterwards. */
  const later = (ms) => {
    google.clock += ms; google.engine.tick('trigger', 300000); google.clock -= ms;
    const f = [...google.files.values()].find((x) => x.name === 'state.json'), s = JSON.parse(f.data); Object.values(s.providers).forEach((p) => { delete p.blocked; }); f.data = Buffer.from(JSON.stringify(s));
  };
  google.route('POST', /\/engine\/ai$/, () => ai());
  google.engine.call('project_save', { id: 'garden', name: 'Garden', repo: 'me/garden' }, OWNER);
  await page.getByRole('button', { name: 'Check connection' }).click();
  await page.getByText('What are you working on?').waitFor(); await page.locator('nav a').first().waitFor();
  const fits = async (name) => { const w = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]); assert.ok(w[0] <= w[1], name + ' is ' + w[0] + ' wide on ' + w[1]); };
  const shot = async (n) => { await page.waitForTimeout(120); await page.screenshot({ path: `${out}/${n}.png` }); };
  const go = async (hash, text) => { await page.evaluate((x) => { location.hash = x; }, hash); await page.getByText(text).first().waitFor({ timeout: 8000 }); };
  const say = async (text) => { await page.fill('#say', text); await page.getByRole('button', { name: 'Send', exact: true }).click(); };
  await page.setViewportSize({ width: 360, height: 740 }); await fits('first page'); await shot('10-new');

  await say('Which pump should I take?'); await page.locator('.md table').waitFor(); ok('a question is answered by the engine');
  assert.equal(await page.locator('.msg img').count(), 0); ok('markup from a model stays text');
  assert.equal(await page.locator('.md a').getAttribute('href'), 'https://example.com/pump');
  await page.getByText('Written by AI, please check important facts').waitFor(); await fits('chat'); await shot('11-answer');
  await say('show my tasks'); await page.getByText('From your workspace, without AI').waitFor(); ok('a workspace question needs no AI');
  const url = page.url(); await page.reload(); await page.getByText('Which pump should I take?').first().waitFor(); assert.equal(page.url(), url); ok('the chat is there after a reload');

  ai = () => [429, { error: 'quota_exhausted', message: 'used up', resume_at: new Date(google.clock + 36e5).toISOString() }];
  await say('And in winter?'); await page.getByText('The free AI quota is used up.').waitFor(); await shot('12-quota');
  ai = () => ({ text: 'In winter take it inside.', model: 'm', tokens_in: 1, tokens_out: 1 }); later(2 * 36e5);
  await page.reload(); await page.getByText('In winter take it inside.').waitFor(); ok('an answer that waited for quota arrives by itself');

  await ctx.setOffline(true); await ctx.route('**/api/**', (r) => r.abort('internetdisconnected'));
  await say('Are you there?'); await page.getByText('Not sent yet').waitFor(); await shot('13-offline');
  await ctx.unroute('**/api/**'); await ctx.setOffline(false); await page.getByText('In winter take it inside.').nth(1).waitFor({ timeout: 10000 }); ok('a message written offline is sent later');

  await page.getByRole('button', { name: 'New chat' }).click(); await page.getByText('Continue', { exact: true }).waitFor();
  await page.selectOption('#mode', 'research'); await say('Compare drip systems'); await page.getByText('Queued. It starts within five minutes').waitFor(); await shot('14-research');
  ai = () => ({ text: JSON.stringify({ done: true, summary: 'Drip system A is enough [source](https://example.org/a).' }), model: 'm', tokens_in: 1, tokens_out: 1 }); later(1000);
  await page.reload(); await page.getByText('Drip system A is enough').waitFor(); ok('research runs in the background and reports in the chat');
  await page.selectOption('#mode', 'code'); await say('Add a test'); await page.getByText('Coding needs a project with a repository').waitFor(); ok('coding says what is missing'); await page.selectOption('#mode', 'quick');

  await page.getByRole('button', { name: 'Chats' }).click(); await page.locator('dialog').getByText('Which pump should I take?').waitFor(); await shot('15-history');
  await page.fill('dialog input', 'drip'); assert.equal(await page.locator('dialog .past li').count(), 1); await page.locator('dialog').getByRole('button', { name: 'Close' }).click(); await page.locator('dialog').waitFor({ state: 'detached' }); ok('history can be searched and closed');
  await page.getByRole('button', { name: 'Chat options' }).click(); await page.fill('dialog input[type=text]', 'Watering'); await shot('16-options'); await page.locator('dialog').getByRole('button', { name: 'Save', exact: true }).click(); await page.locator('.bar h1', { hasText: 'Watering' }).waitFor(); ok('a chat can be renamed');
  await page.getByRole('button', { name: 'Chat options' }).click(); const del = page.locator('dialog').getByRole('button', { name: /Delete chat|Tap again/ }); await del.click(); await del.click(); await page.getByText('What are you working on?').waitFor(); ok('a chat can be deleted after a second tap');

  for (const [h, text] of [['work', 'Working now'], ['tasks', 'Status'], ['team', 'Chief Research Officer'], ['schedules', 'Recurring work'], ['approvals', 'Nothing is waiting for you.'], ['projects', 'Garden'], ['project/garden', 'What agents may do'], ['vault', 'Portable copy'], ['files', 'Google Drive'], ['memory', 'Nothing saved yet'], ['backups', 'Backups'], ['more', 'Appearance'], ['providers', 'Cloudflare Workers AI'], ['connect', 'Create an API key'], ['services', 'Telegram'], ['log', 'Activity log'], ['check', 'System test']]) {
    if (h === 'tasks') { await page.evaluate(() => { location.hash = 'tasks'; }); await page.locator('select[aria-label=Status]').waitFor(); } else await go(h, text);
    for (const w of [320, 360, 768, 1440]) { await page.setViewportSize({ width: w, height: w < 700 ? 740 : 900 }); await fits(h); if (w === 360 || (w === 1440 && ['work', 'vault'].includes(h))) await shot('2-' + h.replace('/', '-') + '-' + w); }
  }
  await go('chat', 'What are you working on?'); await shot('17-desktop'); await page.setViewportSize({ width: 360, height: 740 }); ok('every page fits from 320 to 1440 pixels');

  // A small GitHub: one file, branches, a pull request whose first test run fails.
  const files = { main: 'export const water = 1;\n' }; let pull = null, green = false;
  const { privateKey } = (await import('node:crypto')).default.generateKeyPairSync('rsa', { modulusLength: 2048 });
  google.engine.call('project_save', { id: 'garden', can_branch: true, can_pr: true }, OWNER);
  const gh = (m, re, fn) => google.route(m, new RegExp('^https://api\\.github\\.com' + re), fn), R = '/repos/me/garden', body = (r) => JSON.parse(r.payload || '{}');
  const shaOf = (x) => (x.length + '').padStart(40, '0'); let next = '';
  gh('GET', '/app$', () => ({ slug: 'ws' }));
  google.engine.call('connector_set', { name: 'github_app', value: { id: '1', slug: 'ws', pem: privateKey.export({ type: 'pkcs1', format: 'pem' }) } }, OWNER);
  gh('GET', R + '$', () => ({ default_branch: 'main' })); gh('GET', R + '/installation', () => ({ id: 5 })); gh('POST', '/app/installations/5/access_tokens', () => ({ token: 't' }));
  gh('GET', R + '/contents/', (u) => { const b = u.searchParams.get('ref') || 'main'; if (u.pathname.endsWith('/contents/')) return [{ path: 'water.js', type: 'file', size: 24 }]; return files[b] === undefined ? [404, { message: 'Not Found' }] : { path: 'water.js', sha: shaOf(files[b]), size: files[b].length, encoding: 'base64', content: Buffer.from(files[b]).toString('base64') }; });
  gh('GET', R + '/git/ref/heads/', (u) => { const b = decodeURIComponent(u.pathname.split('/heads/')[1]); return files[b] === undefined ? [404, {}] : { object: { sha: 'c'.repeat(40) } }; });
  gh('GET', R + '/git/commits/', () => ({ tree: { sha: 't'.repeat(40) } })); gh('POST', R + '/git/trees', (_u, r) => { next = body(r).tree[0].content; return { sha: 'n'.repeat(40) }; }); gh('POST', R + '/git/commits', () => ({ sha: 'abcdef1'.padEnd(40, '0') }));
  gh('POST', R + '/git/refs', (_u, r) => { files[body(r).ref.slice(11)] = next; return {}; }); gh('PATCH', R + '/git/refs/heads/', (u) => { files[decodeURIComponent(u.pathname.split('/heads/')[1])] = next; return {}; });
  gh('GET', R + '/pulls\\?', () => (pull ? [pull] : [])); gh('POST', R + '/pulls$', (_u, r) => { const b = body(r); return pull = { number: 7, title: b.title, body: b.body, state: 'open', head: { ref: b.head, sha: 'abcdef1'.padEnd(40, '0') }, base: { ref: 'main' }, html_url: 'https://github.com/me/garden/pull/7', user: { login: 'me' }, updated_at: new Date().toISOString(), merged: false }; });
  gh('GET', R + '/pulls/7$', () => pull); gh('GET', R + '/pulls/7/files', () => [{ filename: 'water.js', status: 'modified', additions: 1, deletions: 1, patch: '-export const water = 1;\n+export const water = 2;' }]);
  gh('GET', R + '/commits/\\w+/check-runs', () => ({ check_runs: [{ name: 'tests', status: 'completed', conclusion: green ? 'success' : 'failure' }] })); gh('GET', R + '/actions/runs\\?', () => ({ workflow_runs: [] }));
  await go('repo/me/garden/water.js', 'export const water = 1;'); await page.getByRole('button', { name: 'Edit', exact: true }).click(); await page.fill('textarea.code', 'export const water = 2;\n'); await fits('editor'); await shot('18-edit');
  await page.getByRole('button', { name: 'Save to the branch' }).click(); await page.getByRole('button', { name: 'Open a pull request' }).click(); await page.getByText('Tests failed.').waitFor(); assert.equal(files.main, 'export const water = 1;\n'); assert.ok(Object.entries(files).some(([b, x]) => b.startsWith('phone/') && x === 'export const water = 2;\n')); await fits('pull request'); await shot('19-pull');
  green = true; await page.reload(); await page.getByText('All tests passed.').waitFor(); await page.getByRole('button', { name: 'Merge' }).waitFor(); ok('a file is changed on the phone, on a branch, with its pull request and test result');

  await go('chat', 'What are you working on?'); const asked = google.requests.filter((r) => /engine\/ai/.test(r.url)).length;
  for (const [q, a] of [['What is 18% of 2,450?', '441'], ['convert 5 miles to km', '8.04672 km'], ['molar mass of H2SO4', '98.072 g/mol']]) { await say(q); await page.locator('.big', { hasText: a }).waitFor(); } await shot('20-calculated');
  google.route('GET', /en\.wikipedia\.org/, () => ({ query: { pages: [{ index: 1, title: 'Photosynthesis', extract: 'Photosynthesis is a system of biological processes.', canonicalurl: 'https://en.wikipedia.org/wiki/Photosynthesis' }] } }));
  await say('What is photosynthesis?'); await page.getByText('Reference text, not written by AI').waitFor(); await fits('reference'); await shot('21-reference');
  assert.equal(google.requests.filter((r) => /engine\/ai/.test(r.url)).length, asked); ok('calculations and definitions use no AI');

  await go('vault', 'Portable copy'); await page.fill('input[type=password]', 'a long test passphrase');
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download the copy' }).click()]); await file.saveAs(out + '/portable.json'); assert.equal(JSON.parse(readFileSync(out + '/portable.json')).format, 'axiom-portable-1'); ok('the portable copy is made on the phone');

  const small = await page.evaluate(() => [...document.querySelectorAll('button,nav a,select,summary,input:not([type=checkbox]):not([hidden])')].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 43.5).map((e) => e.outerHTML.slice(0, 80))); assert.deepEqual(small, []); ok('touch targets are at least 44 pixels high');
  if (process.env.AXE) for (const theme of ['dark', 'light']) for (const h of ['chat', 'work', 'projects', 'vault', 'more']) {
    await page.evaluate(([x, y]) => { document.documentElement.dataset.theme = y; location.hash = x; }, [h, theme]); await page.waitForTimeout(700);
    await page.evaluate(readFileSync(process.env.AXE, 'utf8')); const r = await page.evaluate(() => axe.run());
    assert.deepEqual(r.violations.map((v) => h + ' ' + theme + ' ' + v.id + ': ' + v.nodes.map((n) => n.target).slice(0, 3).join(' ')), []); if (theme === 'light') await shot('3-light-' + h);
  }
  if (process.env.AXE) ok('no accessibility violations in dark and light');
  console.log(did.length + ' checks passed');
};
