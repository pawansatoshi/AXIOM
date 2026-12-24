// Reading and changing a repository from the phone: file, branch, pull request and its test results.
const badgeOf = (r) => badge(r.conclusion === 'success' ? 'done' : r.conclusion === 'failure' ? 'failed' : r.status === 'completed' ? 'cancelled' : 'running');
const projectOf = async (repo) => (await tool('project_list')).projects.find((p) => p.repo && p.repo.toLowerCase() === repo.toLowerCase());
const workBranch = (repo) => saved.get('b:' + repo, '');

async function repoPath(repo, dir) {
  const branch = workBranch(repo);
  let r, from = branch;
  try { r = await tool('github_read', Object.assign({ repo, path: dir }, branch && { ref: branch })); } catch (e) {
    if (!branch) throw e;
    from = ''; r = await tool('github_read', { repo, path: dir }); // the branch was merged or does not have this file
  }
  const up = dir === '.' ? repo : repo + '/' + (dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '.');
  const top = [back('repo/' + up, up), h('h1', {}, dir === '.' ? repo : dir.split('/').pop()), from && h('p', { class: 'soft' }, t('Branch') + ': ' + from + ' ', act(t('Back to the main branch'), async () => { saved.drop('b:' + repo); refresh(); }, 'link'))];
  if (r.entries) return top.concat(h('ul', { class: 'list' }, r.entries.sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : a.path < b.path ? -1 : 1)).map((e) => h('li', {}, h('a', { href: '#repo/' + repo + '/' + e.path }, h('b', {}, e.path.split('/').pop() + (e.type === 'dir' ? '/' : '')), e.type === 'file' && h('span', { class: 'soft' }, e.size + ' B'))))));
  const p = await projectOf(repo), whole = r.size <= 190000 && !/[\u0000\ufffd]/.test(r.content);
  const draft = saved.get('f:' + repo + '/' + dir, null);
  const slot = h('div', {}, code(r.content));
  const edit = () => slot.replaceChildren(editor(repo, dir, r, p, draft && draft.sha === r.sha ? draft.text : r.content));
  if (draft && draft.sha === r.sha && whole) edit();
  return top.concat(h('div', { class: 'row' },
    whole && p && p.can_branch && h('button', { type: 'button', onclick: edit }, t('Edit')),
    h('a', { class: 'button quiet', href: '#ask/' + (p ? p.id : '-') + '/' + encodeURIComponent(t('Explain this file') + ': ' + dir + '\n```\n' + r.content.slice(0, 6000) + '\n```') }, t('Ask AI about this file'))),
  p && !p.can_branch && h('p', { class: 'soft' }, t('This repository is read-only.') + ' ', h('a', { href: '#project/' + p.id }, t('Change'))), !whole && h('p', { class: 'soft' }, t('This file is too large or not text, so it cannot be edited here.')), slot);
}
function editor(repo, path, r, p, text) {
  const area = h('textarea', { class: 'code', 'aria-label': path, spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off' }); area.value = text;
  area.addEventListener('input', () => saved.set('f:' + repo + '/' + path, { sha: r.sha, text: area.value }));
  const branch = input({ value: workBranch(repo) || 'phone/' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-'), maxlength: 200, autocapitalize: 'off' });
  const note = input({ value: t('Change') + ' ' + path.split('/').pop(), maxlength: 200 }), after = h('div', {});
  return h('div', {}, area, field(t('Branch'), branch), field(t('What did you change?'), note), act(t('Save to the branch'), async (b) => {
    if (area.value === r.content) throw new Error(t('Nothing was changed.'));
    const now_ = await tool('github_read', { repo, path, ref: branch.value.trim() }).catch(() => null);
    if (now_ && now_.sha !== r.sha) throw new Error(t('This file changed on the branch in the meantime. Copy your text, go back and open the file again.'));
    const done = await tool('github_commit', { repo, branch: branch.value.trim(), message: note.value.trim() || 'Change ' + path, files: [{ path, content: area.value }] });
    saved.set('b:' + repo, done.branch); saved.drop('f:' + repo + '/' + path);
    r = await tool('github_read', { repo, path, ref: done.branch });
    b.textContent = t('Saved');
    const open_ = (await tool('github_prs', { repo })).pull_requests.find((x) => x.head === done.branch);
    after.replaceChildren(card(h('h2', {}, t('Saved to the branch') + ' ' + done.branch), h('p', {}, h('a', { href: done.url, target: '_blank', rel: 'noopener' }, done.commit.slice(0, 7))),
      open_ ? h('a', { class: 'button', href: '#pr/' + repo + '/' + open_.number }, t('Show tests of the pull request'))
        : p.can_pr ? act(t('Open a pull request'), async () => { const n = await tool('github_pr_open', { repo, head: done.branch, title: note.value.trim() || 'Change ' + path, body: 'Changed on the phone with AXIOM.' }); location.hash = 'pr/' + repo + '/' + n.number; })
          : h('p', { class: 'soft' }, t('Pull requests are not allowed for this project yet.'))));
  }), ' ', careful(t('Discard'), async () => { saved.drop('f:' + repo + '/' + path); refresh(); }), after);
}
/** A pull request with its tests and changes. Merging is asked for here and still needs green checks. */
async function pullPage(owner, name, number) {
  const repo = owner + '/' + name, x = await tool('github_prs', { repo, number: Number(number) }), p = await projectOf(repo);
  const all = x.checks || [], bad = all.filter((c) => c.status === 'completed' && !['success', 'neutral', 'skipped'].includes(c.conclusion)), open_ = all.filter((c) => c.status !== 'completed');
  const say = x.merged ? 'Merged' : x.state === 'closed' ? 'Closed' : !all.length ? 'No tests have reported yet.' : open_.length ? 'Tests are running.' : bad.length ? 'Tests failed.' : 'All tests passed.';
  if (!x.merged && x.state !== 'closed' && (open_.length || !all.length)) { const here = location.hash; setTimeout(() => { if (location.hash === here && !document.hidden) refresh(); }, 30000); }
  const logs = h('div', {});
  return [back('repo/' + repo, repo), h('h1', {}, '#' + x.number + ' ' + x.title), h('p', { class: 'state ' + (bad.length ? 'warn' : ''), role: 'status' }, t(say)),
    card(h('h2', {}, t('Tests')), all.length ? h('ul', { class: 'list' }, all.map((c) => h('li', { class: 'item' }, h('b', {}, c.name), badgeOf(c)))) : empty(t('None')), bad.length > 0 && act(t('Show why'), async () => {
      const run = (await tool('github_runs', { repo })).runs.find((y) => y.branch === x.head && y.conclusion === 'failure');
      if (!run) throw new Error(t('No log was found.'));
      logs.replaceChildren(...(await tool('github_runs', { repo, run_id: run.id })).jobs.filter((j) => j.conclusion === 'failure').map((j) => h('div', {}, h('h2', {}, j.name + ': ' + j.failed_steps.join(', ')), code(typeof j.log_tail === 'string' ? j.log_tail : ''))));
    }, 'quiet'), logs),
    bad.length > 0 && p && h('a', { class: 'button', href: '#ask/' + p.id + '/' + encodeURIComponent('Pull request #' + x.number + ' (branch ' + x.head + ') has failing tests: ' + bad.map((c) => c.name).join(', ') + '. Find the cause, correct the code on the same branch and check the result. Do not change the tests.') }, t('Let the AI repair it')),
    card(h('h2', {}, t('Changes')), ...x.files.map((f) => h('details', {}, h('summary', {}, f.path + '  +' + f.additions + ' −' + f.deletions), code(f.patch)))),
    x.body && card(markdown(x.body)), h('div', { class: 'row' }, h('a', { class: 'button quiet', href: x.url, target: '_blank', rel: 'noopener' }, t('Open on GitHub')),
      x.state === 'open' && all.length > 0 && !bad.length && !open_.length && p && p.can_pr && careful(t('Merge'), async () => { await tool('github_merge', { repo, number: x.number, sha: x.head_sha }); refresh(); }))];
}

// ---- portable copy: AES-256-CBC with HMAC-SHA-256 over everything, so that Python and OpenSSL can open it anywhere ----
const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768)); return btoa(s); };
async function seal(text, pass) {
  const enc = new TextEncoder(), salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(16)), iterations = 600000;
  const base = await crypto.subtle.importKey('raw', enc.encode(pass.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const keys = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, 512));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, await crypto.subtle.importKey('raw', keys.subarray(0, 32), 'AES-CBC', false, ['encrypt']), enc.encode(text)));
  const head = { format: 'axiom-portable-1', created: new Date().toISOString(), kdf: 'PBKDF2-HMAC-SHA256', iterations, salt: b64(salt), cipher: 'AES-256-CBC', iv: b64(iv), mac: 'HMAC-SHA256' };
  const signed = enc.encode(['axiom-portable-1', iterations, head.salt, head.iv, ''].join('\n')), all = new Uint8Array(signed.length + data.length);
  all.set(signed); all.set(data, signed.length);
  const tag = new Uint8Array(await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', keys.subarray(32), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), all));
  return JSON.stringify(Object.assign(head, { tag: b64(tag), data: b64(data) }));
}
async function portable(pass, say) {
  say(t('Reading the workspace…'));
  const x = await tool('workspace_export'), chats = {};
  for (let i = 0; i < x.chat_ids.length; i += 15) { Object.assign(chats, (await tool('workspace_export', { chats: x.chat_ids.slice(i, i + 15) })).chats); say(t('Chats') + ': ' + Math.min(i + 15, x.chat_ids.length) + ' / ' + x.chat_ids.length); }
  say(t('Encrypting…'));
  download('axiom-portable-' + new Date().toISOString().slice(0, 10) + '.json', await seal(JSON.stringify({ format: 1, created: x.created, state: x.state, memory: x.memory, chats }), pass), 'application/json');
  say(Object.keys(x.state.tasks).length + ' ' + t('tasks') + ', ' + Object.keys(x.memory).length + ' ' + t('memory files') + ', ' + Object.keys(chats).length + ' ' + t('chats') + '. ' + t('Keep the file and its passphrase in different places.'));
}
