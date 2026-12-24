  // Added by the portable host: what only makes sense when the engine runs on the owner's own computer.
  Object.assign(PROVIDERS.cloudflare, { label: 'Model on your computer', privacy: 'Runs on the address you chose when you started AXIOM. On this computer, nothing leaves it.', terms: 'https://github.com/pawansatoshi/AXIOM/blob/main/docs/PORTABLE.md', source: 'https://github.com/pawansatoshi/AXIOM/blob/main/docs/PORTABLE.md', requests: 100000, reset: 'no limit', free: 'Your own model. Its limit is the speed of this computer.' });
  /** Fills an empty workspace with a portable copy. It stays stopped, because the original may still be running. */
  function importCopy(copy) {
    if (copy.format !== 1) throw new AppError('invalid_arguments', 'Unknown format of the copy');
    if (Object.keys(Docs_.read('state/state', {}).tasks || {}).length || Object.keys(Docs_.read(CHAT_INDEX, {})).length) throw new AppError('conflict', 'This workspace already holds work. Import into a new folder.');
    const s = Object.assign(emptyState(), copy.state, { backups: [], estop: { at: iso(), by: 'import', reason: 'Copy of another AXIOM' } });
    Object.values(s.tasks).forEach((t) => { if (t.status === 'running') Object.assign(t, { status: 'queued', lease: null, after: now() }); });
    props().setProperty('estop', iso());
    withLock(() => {
      Object.keys(copy.memory).forEach((k) => { if (!/^[a-z0-9-]+$/.test(k)) throw new AppError('invalid_arguments', 'Unsafe name in the copy'); Docs_.write('memory/' + k, copy.memory[k]); });
      const ix = {};
      Object.keys(copy.chats).forEach((k) => { if (!/^[A-Za-z0-9_-]+$/.test(k)) throw new AppError('invalid_arguments', 'Unsafe name in the copy'); ix[k] = Object.assign(chatHead(copy.chats[k]), { file: Drive_.create('chats', k + '.json', JSON.stringify(copy.chats[k]), JSON_TYPE) }); });
      Docs_.write(CHAT_INDEX, ix);
      Docs_.write('state/state', s);
    });
    log('owner', 'copy_imported', copy.created);
    flushLog();
    return { tasks: Object.keys(s.tasks).length, memory: Object.keys(copy.memory).length, chats: Object.keys(copy.chats).length };
  }
