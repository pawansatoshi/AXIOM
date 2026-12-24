// The second way in. When the Cloudflare gateway is down, the owner or an agent reaches this engine through any copy of
// the relay in fallback/. A recovery key is separate from the gateway's key, has a role and an end date, can be removed,
// and is checked here, so the relay stores nothing and needs no trust beyond passing the request on.
const RECOVERY_LIMIT = 10;
// An owner key can run and stop work and decide approvals, but cannot change credentials, permissions or backups.
const RECOVERY_ADMIN = ['approval_decide', 'emergency_resume'];
const recoveryKeys = () => JSON.parse(props().getProperty('recovery') || '{}');
const saveRecovery = (all) => props().setProperty('recovery', JSON.stringify(all));
function recoveryKey(id) {
  const all = recoveryKeys();
  const k = typeof id === 'string' && Object.prototype.hasOwnProperty.call(all, id) ? all[id] : null;
  return k && k.expires > now() ? k : null;
}
function recoveryCall(id, k, b) {
  if (b.op !== 'call') throw new AppError('forbidden', 'A recovery key can only call tools');
  const t = Object.prototype.hasOwnProperty.call(TOOL_INDEX, b.tool) ? TOOL_INDEX[b.tool] : null;
  if (t && (t.owner || t.scope === 'admin') && !RECOVERY_ADMIN.includes(b.tool)) throw new AppError('forbidden', 'A recovery key may not use ' + b.tool);
  if (!(k.used > now() - 36e5)) {
    withLock(() => { const all = recoveryKeys(); if (all[id]) { all[id].used = now(); saveRecovery(all); } });
    log('recovery', 'recovery_key_used', k.name, 'ok');
    attempt(() => tell('🛟 The recovery key "' + k.name + '" was used. If that was not you, remove it under Emergency access.', 'recovery:' + id));
  }
  return call(b.tool, b.args || {}, { id: 'recovery:' + id, name: k.name + ' (recovery)', role: k.role, repos: ['*'] });
}
/** Only the paired gateway reaches this, and it asks for the owner's sign-in first. */
function recoveryAdmin(b) {
  const view = (id, k) => ({ id, name: k.name, role: k.role, created: iso(k.created), expires: iso(k.expires), used: k.used ? iso(k.used) : null });
  return withLock(() => {
    const all = recoveryKeys();
    Object.keys(all).forEach((id) => { if (all[id].expires <= now()) delete all[id]; });
    if (b.action === 'create') {
      if (!['owner', 'agent', 'reader'].includes(b.role) || typeof b.name !== 'string' || !b.name.trim()) throw new AppError('invalid_arguments', 'name and role are needed');
      if (Object.keys(all).length >= RECOVERY_LIMIT) throw new AppError('conflict', 'Remove an old recovery key first');
      const id = Utilities.getUuid().replace(/-/g, '').slice(0, 16), key = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
      all[id] = { key, name: clip(b.name.trim(), 60), role: b.role, created: now(), expires: now() + Math.min(365, Math.max(1, Math.round(b.days) || 180)) * 864e5 };
      saveRecovery(all);
      log('owner', 'recovery_key_created', all[id].name, 'ok', b.role);
      return Object.assign(view(id, all[id]), { key });
    }
    if (b.action === 'remove') { const gone = !!all[b.id]; delete all[b.id]; log('owner', 'recovery_key_removed', String(b.id), 'ok'); saveRecovery(all); return { removed: gone }; }
    saveRecovery(all);
    return { keys: Object.keys(all).map((id) => view(id, all[id])) };
  });
}
