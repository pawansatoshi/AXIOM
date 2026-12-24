// ---- Telegram commands. The gateway has already checked Telegram's webhook secret. ----
function telegramUpdate(u) {
  const c = credential('telegram');
  const cb = u.callback_query;
  const m = cb ? cb.message : u.message;
  const from = cb ? cb.from : m && m.from;
  if (!m || !from || !m.chat || m.chat.type !== 'private') return { ignored: true };
  const text = (cb ? cb.data : m.text || '').trim();
  const say = (t) => telegram('sendMessage', { chat_id: m.chat.id, text: clip(redact(t), 3800), disable_web_page_preview: true });
  if (!c.chat) {
    const code = /^\/start ([\w-]{20,64})$/.exec(text);
    if (!code || !c.pair || !sameText(code[1], c.pair)) return { ignored: true };
    props().setProperty('cred:telegram', JSON.stringify({ token: c.token, chat: m.chat.id }));
    log('owner', 'telegram_paired', '', 'ok');
    say('Connected. This chat now receives workspace updates. Send /help for commands.');
    return { paired: true };
  }
  if (from.id !== c.chat || m.chat.id !== c.chat) { log('telegram', 'stranger_ignored', String(from.id), 'denied'); return { ignored: true }; }
  const owner = { id: 'owner', name: 'owner (Telegram)', role: 'owner', repos: ['*'] };
  const run = (name, args) => call(name, args || {}, owner);
  const [cmd, ...rest] = text.split(/[\s:]+/);
  const arg = rest.join(' ');
  try {
    switch (cmd) {
      case 'ok': case '/approve': decide(arg, true, 'Telegram'); say('Approved. It runs within a few minutes.'); break;
      case 'no': case '/deny': decide(arg, false, 'Telegram'); say('Denied.'); break;
      case '/status': { const s = run('status'); say((s.emergency_stop ? '🛑 Stopped' : '🟢 Running') + '\nLast scheduled run: ' + (s.scheduler.last_trigger_run || 'never') + '\nTasks: ' + (Object.keys(s.tasks).map((k) => k + ' ' + s.tasks[k]).join(', ') || 'none') + '\nWaiting for approval: ' + s.approvals_waiting + '\nLast backup: ' + (s.last_backup || 'none')); break; }
      case '/tasks': say(run('task_list', { limit: 10 }).tasks.map((t) => t.status + ': ' + t.title + '\n' + t.id).join('\n\n') || 'No tasks yet.'); break;
      case '/usage': say(run('provider_list').providers.filter((p) => p.enabled).map((p) => p.label + ': ' + p.used_today.requests + ' of ' + p.daily_requests + ' requests today').join('\n') || 'No provider is on.'); break;
      case '/approvals': { const l = run('approval_list').approvals; if (!l.length) say('Nothing is waiting.'); l.slice(0, 5).forEach((a) => tell('🔐 ' + a.by + ': ' + a.tool + '\n' + clip(a.args, 900), null, [{ text: '✅ Approve', callback_data: 'ok:' + a.id }, { text: '⛔ Deny', callback_data: 'no:' + a.id }])); break; }
      case '/run': if (!arg) { say('Write the goal after /run.'); break; } say('Queued: ' + run('task_create', { kind: 'ai_agent', title: clip(arg, 80), input: { prompt: text.slice(5) } }).id); break;
      case '/stop': run('emergency_stop', { reason: arg || 'from Telegram' }); break;
      case '/resume': run('emergency_resume'); break;
      default:
        if (text && !text.startsWith('/')) {
          const m = run('chat_send', { chat: 'chat_telegram_' + today().slice(0, 7), key: 'tg_' + u.update_id, text }).messages[1];
          say(m.state === 'waiting' ? 'The free quota is used up. The answer comes here by itself after ' + m.until + '.' : m.text + (m.links || []).map((l) => '\n' + l.title + (l.url ? '\n' + l.url : '')).join('') + (m.source && m.source.kind === 'reference' ? '\n(' + m.source.name + ', ' + m.source.license + ')' : ''));
          break;
        }
        say('Write a question, or use a command:\n/status  /tasks  /approvals  /usage\n/run <goal>  start an AI task\n/stop  emergency stop\n/resume  continue');
    }
  } catch (e) { say('Not done: ' + e.message); }
  if (cb) attempt(() => telegram('answerCallbackQuery', { callback_query_id: cb.id }));
  return { ok: true };
}

// ---- first run: folders, default schedules, the time trigger and pairing with the gateway ----
function setup(config, url) {
  const p = props();
  p.setProperty('gateway', config.gateway);
  FOLDERS.forEach((f) => Drive_.folder(f));
  if (config.cloudProject && !p.getProperty('cloud_projects')) p.setProperty('cloud_projects', config.cloudProject);
  tx(ensureSchedules);
  ensureTrigger();
  if (url) {
    const key = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    const r = http('POST', config.gateway + '/engine/pair', { json: { code: config.pairingCode, key, url, version: VERSION } });
    if (r.status !== 200) throw new AppError('pairing_failed', 'The gateway answered: ' + clip((r.json && r.json.message) || r.text, 200));
    p.setProperty('key', key);
    log('engine', 'paired', config.gateway);
  }
  flushLog();
}
function ensureTrigger() {
  const mine = ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === 'onSchedule');
  mine.slice(1).forEach((t) => ScriptApp.deleteTrigger(t));
  if (!mine.length) ScriptApp.newTrigger('onSchedule').timeBased().everyMinutes(5).create();
  return mine.length > 0;
}

/** Signed request from the gateway: { ts, nonce, sig, body } where body is a JSON string. With rk it comes from the second way in, signed with a recovery key. */
function handle(raw) {
  const reply = (o) => JSON.stringify(o);
  let m;
  try { m = JSON.parse(raw); } catch (e) { return reply({ ok: false, error: 'bad_request', message: 'Not JSON' }); }
  const rec = m.rk === undefined ? null : recoveryKey(m.rk);
  const key = m.rk === undefined ? props().getProperty('key') : rec && rec.key;
  if (!key || typeof m.body !== 'string' || !sameText(String(m.sig), hmac([m.rk === undefined ? 'gateway' : 'recovery', m.ts, m.nonce, m.body].join('\n'), key)) || Math.abs(now() - Number(m.ts)) > 300000)
    return reply({ ok: false, error: 'unauthorized', message: 'Unsigned or expired request' });
  const cache = CacheService.getScriptCache();
  const seen = withLock(() => { if (cache.get('n:' + m.nonce)) return true; cache.put('n:' + m.nonce, '1', 900); return false; });
  if (seen) return reply({ ok: false, error: 'replayed', message: 'This request was already used' });
  try {
    const b = JSON.parse(m.body);
    let result;
    if (rec) result = recoveryCall(m.rk, rec, b);
    else if (b.op === 'recovery') result = recoveryAdmin(b);
    else if (b.op === 'call') result = call(b.tool, b.args || {}, b.who);
    else if (b.op === 'telegram') result = telegramUpdate(b.update);
    else if (b.op === 'health') result = { version: VERSION, sha: props().getProperty('engine:sha'), trigger_existed: ensureTrigger(), trigger_at: Number(props().getProperty('trigger_at') || 0), stopped: !!props().getProperty('estop') };
    else if (b.op === 'update') { withLock(() => install_(b.code, b.sha)); log('gateway', 'engine_updated', b.sha); result = { installed: b.sha }; }
    else if (b.op === 'tick') result = tick('gateway', 60000);
    else throw new AppError('not_found', 'Unknown operation');
    return reply({ ok: true, result });
  } catch (e) {
    if (!(e instanceof AppError)) log('engine', 'exception', '', 'error', e.stack || String(e));
    return reply({ ok: false, error: e.code || 'internal', message: e instanceof AppError ? e.message : 'Internal engine error, see the log', data: e.data });
  } finally { attempt(flushLog); }
}
