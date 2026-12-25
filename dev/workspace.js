'use strict';
// Isolated mobile-first AXIOM Dev Workspace (Chat, Search, Brain, System).
// Uses safe DOM nodes only (no innerHTML), zero external dependencies, 44px+ touch targets,
// and never asks the owner to recreate their existing production Apps Script project.
(async function () {
  var root = document.getElementById('app');
  if (!root) return;

  var authRes = await fetch('/api/auth/state', { credentials: 'same-origin' });
  if (!authRes.ok) return;
  var auth = await authRes.json();
  if (!auth.signed_in || !auth.csrf) return;

  var ovRes = await fetch('/api/owner/overview', { credentials: 'same-origin' });
  if (!ovRes.ok) return;
  var ov = await ovRes.json();
  if (ov.engine) return;

  var mcpRes = await fetch('/__dev/mcp/status', { credentials: 'same-origin' });
  var mcp = mcpRes.ok ? await mcpRes.json() : { mode: 'standalone-local', endpoint: null, allowed_tool_count: 0 };

  await new Promise(function (r) { setTimeout(r, 80); });
  var rawAppsScriptNodes = Array.from(root.childNodes);

  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k.startsWith('on')) el.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] === true) el.setAttribute(k, '');
      else if (attrs[k] !== false && attrs[k] != null) el.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) {
      if (c != null && c !== false) el.append(c);
    });
    return el;
  }

  function fact(label, value) {
    return h('div', { class: 'fact' }, [
      h('span', { class: 'soft' }, [label]),
      h('b', {}, [String(value)]),
    ]);
  }

  async function api(path, body) {
    var opts = body === undefined
      ? { credentials: 'same-origin' }
      : {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', 'x-csrf': auth.csrf },
          body: JSON.stringify(body),
        };
    var r = await fetch(path, opts);
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok) throw new Error(j.message || j.error || ('HTTP ' + r.status));
    return j;
  }

  var activeTab = 'chat';
  var activeChatId = null;
  var chats = [];
  var activeMessages = [];
  var contentHost = h('div', {});

  function setTab(tab) {
    activeTab = tab;
    Array.from(nav.querySelectorAll('a')).forEach(function (a) {
      if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    renderTab();
  }

  function makeNavItem(tab, label, svgPath) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    var p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', svgPath);
    svg.append(p);
    var a = h('a', {
      href: '#dev-' + tab,
      'data-tab': tab,
      onclick: function (ev) {
        ev.preventDefault();
        setTab(tab);
      },
    }, [svg, h('span', {}, [label])]);
    if (tab === activeTab) a.setAttribute('aria-current', 'page');
    return a;
  }

  var nav = h('nav', { 'aria-label': 'Workspace navigation' }, [
    makeNavItem('chat', 'Chat', 'M4 5h16v11H7l-3 3V5z'),
    makeNavItem('search', 'Search', 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm5 12l4 4'),
    makeNavItem('brain', 'Brain', 'M12 4a4 4 0 0 0-4 4v8a4 4 0 0 0 8 0V8a4 4 0 0 0-4-4zm-6 8h12'),
    makeNavItem('system', 'System', 'M12 3v3m0 12v3M4.9 4.9l2.1 2.1m10 10l2.1 2.1M3 12h3m12 0h3'),
  ]);

  var signOutBtn = h('button', {
    type: 'button',
    class: 'quiet',
    onclick: async function () {
      signOutBtn.disabled = true;
      await api('/api/auth/logout', {});
      location.replace('/');
    },
  }, ['Sign out']);

  // ---- Chat Tab ----
  async function ensureChat() {
    var list = await api('/__dev/chats');
    chats = list.conversations || [];
    if (!chats.length) {
      var created = await api('/__dev/chats', { title: 'Main workspace chat' });
      chats = [created];
    }
    if (!activeChatId || !chats.some(function (c) { return c.id === activeChatId; })) {
      activeChatId = chats[0].id;
    }
    var full = await api('/__dev/chats/' + activeChatId);
    activeMessages = full.messages || [];
  }

  async function renderChat() {
    await ensureChat();
    var chatSelect = h('select', {
      'aria-label': 'Select conversation',
      onchange: async function () {
        activeChatId = chatSelect.value;
        var full = await api('/__dev/chats/' + activeChatId);
        activeMessages = full.messages || [];
        renderChatMessages(msgBox);
      },
    }, chats.map(function (c) {
      return h('option', { value: c.id, selected: c.id === activeChatId }, [c.title]);
    }));

    var msgBox = h('div', { class: 'conversation', role: 'log', 'aria-live': 'polite' });
    renderChatMessages(msgBox);

    var input = h('textarea', {
      rows: 2,
      id: 'dev-chat-input',
      placeholder: 'Ask offline: (12+8)*3^2, solve: 1x^2-5x+6=0, molar mass: H2O, 400 ka 25%, cron: 23 */3 * * *',
    });
    var sendErr = h('p', { class: 'err', role: 'alert' });
    var sendBtn = h('button', { type: 'submit' }, ['Send']);

    async function submitText(text) {
      var clean = String(text || '').trim();
      if (!clean) return;
      sendErr.textContent = '';
      sendBtn.disabled = true;
      try {
        var r = await api('/__dev/chats/' + activeChatId + '/messages', { content: clean });
        activeMessages.push(r.user, r.assistant);
        input.value = '';
        renderChatMessages(msgBox);
      } catch (e) {
        sendErr.textContent = e.message;
      }
      sendBtn.disabled = false;
    }

    var quickChips = [
      'solve: 1x^2 - 5x + 6 = 0',
      'molar mass: H2O',
      'stats: 2, 4, 4, 4, 5, 5, 7, 9',
      'ohm: V=12 R=4',
      '400 ka 25%',
      'cron: 23 */3 * * *',
    ];

    var form = h('form', {
      class: 'composer compact-composer',
      onsubmit: function (ev) {
        ev.preventDefault();
        submitText(input.value);
      },
    }, [
      h('label', { class: 'field', for: 'dev-chat-input' }, [
        h('span', { class: 'soft' }, ['Message (saved durably in local D1)']),
        input,
      ]),
      sendErr,
      h('div', { class: 'row' }, [
        sendBtn,
        h('button', {
          type: 'button',
          class: 'quiet',
          onclick: async function () {
            var c = await api('/__dev/chats', { title: 'Chat ' + new Date().toLocaleTimeString() });
            chats.unshift(c);
            activeChatId = c.id;
            activeMessages = [];
            renderChat();
          },
        }, ['+ New chat']),
        h('button', {
          type: 'button',
          class: 'quiet',
          onclick: async function () {
            if (!activeChatId) return;
            await api('/__dev/chats/' + activeChatId + '/delete', {});
            activeChatId = null;
            renderChat();
          },
        }, ['Delete chat']),
      ]),
    ]);

    contentHost.replaceChildren(
      h('section', { class: 'card' }, [
        h('h2', {}, ['Conversations']),
        chatSelect,
        h('div', { class: 'row' }, quickChips.map(function (q) {
          return h('button', {
            type: 'button',
            class: 'quiet',
            onclick: function () { input.value = q; submitText(q); },
          }, [q]);
        })),
      ]),
      h('section', { class: 'card' }, [
        msgBox,
        form,
      ]),
    );
  }

  function renderChatMessages(box) {
    if (!activeMessages.length) {
      box.replaceChildren(
        h('p', { class: 'soft' }, [
          'Offline-ready chat backed by local Miniflare D1 and FTS5 search. Pick a sample prompt above or type any math, science, unit, cron, or text query.',
        ]),
      );
      return;
    }
    box.replaceChildren.apply(box, activeMessages.map(function (m) {
      return h('div', {
        class: m.role === 'user' ? 'chat-bubble' : 'card',
      }, [
        h('p', { class: 'fine' }, [m.role === 'user' ? 'You' : ('AXIOM · ' + m.source)]),
        h('pre', { class: 'text' }, [m.content]),
      ]);
    }));
  }

  // ---- Search Tab ----
  function renderSearch() {
    var qIn = h('input', { type: 'search', id: 'dev-search-q', placeholder: 'Search across all chats (exact phrase with "quotes")' });
    var fromIn = h('input', { type: 'text', id: 'dev-search-from', placeholder: 'From UTC date (YYYY-MM-DD, optional)' });
    var out = h('div', {});
    var form = h('form', {
      onsubmit: async function (ev) {
        ev.preventDefault();
        var params = new URLSearchParams({ q: qIn.value });
        if (fromIn.value.trim()) params.set('from', fromIn.value.trim());
        try {
          var r = await api('/__dev/search?' + params.toString());
          var cov = r.coverage || {};
          var header = h('p', { class: 'soft' }, [
            'Coverage: ' + (cov.total_conversations || 0) + ' chats, ' + (cov.total_messages || 0) +
            ' messages indexed · ' + (cov.returned || 0) + ' matches (' + (cov.exhaustive ? 'exhaustive' : 'top results') + ').',
          ]);
          if (!r.results || !r.results.length) {
            out.replaceChildren(header, h('p', { class: 'soft' }, ['No matching messages found.']));
            return;
          }
          out.replaceChildren(header, h('ul', { class: 'list' }, r.results.map(function (item) {
            return h('li', {}, [
              h('a', {
                href: item.deep_link,
                onclick: function (ev2) {
                  ev2.preventDefault();
                  activeChatId = item.conversation_id;
                  setTab('chat');
                },
              }, [
                h('b', {}, [item.title]),
                h('span', { class: 'soft' }, [item.excerpt]),
                h('span', { class: 'badge' }, [new Date(item.created_at).toLocaleDateString()]),
              ]),
            ]);
          })));
        } catch (e) {
          out.replaceChildren(h('p', { class: 'err' }, [e.message]));
        }
      },
    }, [
      h('label', { class: 'field', for: 'dev-search-q' }, [h('span', {}, ['Global full-text search (FTS5, no LLM required)']), qIn]),
      h('label', { class: 'field', for: 'dev-search-from' }, [h('span', {}, ['From date (optional)']), fromIn]),
      h('button', { type: 'submit' }, ['Search all chats']),
    ]);

    contentHost.replaceChildren(
      h('section', { class: 'card' }, [
        h('h2', {}, ['Global conversation search']),
        form,
        out,
      ]),
    );
  }

  // ---- Brain Tab (Memory, Lessons, Provider Router) ----
  async function renderBrain() {
    var memData = await api('/__dev/memories');
    var lsnData = await api('/__dev/lessons');
    var provData = await api('/__dev/providers');

    var keyIn = h('input', { type: 'text', placeholder: 'e.g. device_target' });
    var valIn = h('input', { type: 'text', placeholder: 'e.g. POCO C51 mobile-first' });
    var memErr = h('p', { class: 'err', role: 'alert' });
    var memList = h('ul', { class: 'list' });

    function drawMemories(rows) {
      if (!rows.length) {
        memList.replaceChildren(h('li', {}, [h('p', { class: 'soft' }, ['No saved memory entries yet. Secrets and tokens are automatically blocked.'])]));
        return;
      }
      memList.replaceChildren.apply(memList, rows.map(function (m) {
        return h('li', { class: 'item' }, [
          h('div', {}, [h('b', {}, [m.key + ' (v' + m.version + ')']), h('p', { class: 'soft' }, [m.value])]),
          h('button', {
            type: 'button',
            class: 'quiet',
            onclick: async function () {
              await api('/__dev/memories/delete', { key: m.key });
              drawMemories((await api('/__dev/memories')).memories || []);
            },
          }, ['Forget']),
        ]);
      }));
    }
    drawMemories(memData.memories || []);

    var memForm = h('form', {
      onsubmit: async function (ev) {
        ev.preventDefault();
        memErr.textContent = '';
        try {
          await api('/__dev/memories', { key: keyIn.value, value: valIn.value });
          keyIn.value = '';
          valIn.value = '';
          drawMemories((await api('/__dev/memories')).memories || []);
        } catch (e) {
          memErr.textContent = e.message;
        }
      },
    }, [
      h('label', { class: 'field' }, [h('span', {}, ['Memory key']), keyIn]),
      h('label', { class: 'field' }, [h('span', {}, ['Value']), valIn]),
      memErr,
      h('button', { type: 'submit' }, ['Remember']),
    ]);

    var routeOut = h('pre', { class: 'code' }, ['Press a button to test zero-cost failover routing.']);
    var provRows = (provData.providers || []).map(function (p) {
      return fact(p.label, (p.available ? 'Ready' : 'Offline/Unset') + ' · ' + p.privacy + ' · free');
    });

    var lsnTitle = h('input', { type: 'text', placeholder: 'Defect summary' });
    var lsnCause = h('input', { type: 'text', placeholder: 'Root cause' });
    var lsnFix = h('input', { type: 'text', placeholder: 'Verified fix' });
    var lsnList = h('ul', { class: 'list' });
    function drawLessons(rows) {
      if (!rows.length) {
        lsnList.replaceChildren(h('li', {}, [h('p', { class: 'soft' }, ['No mistake-journal lessons logged yet.'])]));
        return;
      }
      lsnList.replaceChildren.apply(lsnList, rows.map(function (l) {
        return h('li', { class: 'item' }, [
          h('div', {}, [h('b', {}, [l.title]), h('p', { class: 'soft' }, ['Cause: ' + l.root_cause + ' — Fix: ' + l.fix])]),
        ]);
      }));
    }
    drawLessons(lsnData.lessons || []);

    var lsnForm = h('form', {
      onsubmit: async function (ev) {
        ev.preventDefault();
        try {
          await api('/__dev/lessons', { title: lsnTitle.value, root_cause: lsnCause.value, fix: lsnFix.value, verified: true });
          lsnTitle.value = '';
          lsnCause.value = '';
          lsnFix.value = '';
          drawLessons((await api('/__dev/lessons')).lessons || []);
        } catch (e) {
          routeOut.textContent = e.message;
        }
      },
    }, [
      h('label', { class: 'field' }, [h('span', {}, ['Lesson title']), lsnTitle]),
      h('label', { class: 'field' }, [h('span', {}, ['Root cause']), lsnCause]),
      h('label', { class: 'field' }, [h('span', {}, ['Verified fix']), lsnFix]),
      h('button', { type: 'submit' }, ['Log lesson']),
    ]);

    contentHost.replaceChildren(
      h('section', { class: 'card' }, [
        h('h2', {}, ['Explicit memory (secret-filtered)']),
        memForm,
        memList,
      ]),
      h('section', { class: 'card' }, [
        h('h2', {}, ['Zero-cost provider router']),
        h('div', {}, provRows),
        h('div', { class: 'row' }, [
          h('button', {
            type: 'button',
            class: 'quiet',
            onclick: async function () {
              routeOut.textContent = JSON.stringify(await api('/__dev/providers/route', { task_kind: 'deterministic', privacy: 'confidential' }), null, 2);
            },
          }, ['Route math (confidential)']),
          h('button', {
            type: 'button',
            class: 'quiet',
            onclick: async function () {
              routeOut.textContent = JSON.stringify(await api('/__dev/providers/route', { task_kind: 'chat', privacy: 'confidential' }), null, 2);
            },
          }, ['Route AI chat (confidential)']),
        ]),
        routeOut,
      ]),
      h('section', { class: 'card' }, [
        h('h2', {}, ['Mistake journal / verified lessons']),
        lsnForm,
        lsnList,
      ]),
    );
  }

  // ---- System Tab ----
  function renderSystem() {
    var benchOut = h('pre', { class: 'code' }, ['Run the fixed local holdout suite to measure real deterministic accuracy.']);
    var mcpOut = h('pre', { class: 'code' }, [
      mcp.configured
        ? 'Connected in read-only mode via scoped environment credential.'
        : 'Standalone local mode. Existing production Apps Script, Drive, and MCP stay completely untouched.',
    ]);
    var toolSelect = h('select', { 'aria-label': 'Read-only production MCP tool' }, [
      'status', 'capabilities', 'project_list', 'task_list', 'schedule_list', 'provider_list', 'connection_status', 'backup_list',
    ].map(function (t) { return h('option', { value: t }, [t]); }));

    var mcpControls = mcp.configured
      ? h('div', { class: 'row' }, [
          h('button', {
            type: 'button',
            onclick: async function () {
              try {
                var j = await api('/__dev/mcp/tools');
                mcpOut.textContent = JSON.stringify(j, null, 2).slice(0, 4000);
              } catch (e) { mcpOut.textContent = e.message; }
            },
          }, ['List read-only tools']),
          toolSelect,
          h('button', {
            type: 'button',
            class: 'quiet',
            onclick: async function () {
              try {
                var j = await api('/__dev/mcp/call', { name: toolSelect.value, arguments: {} });
                mcpOut.textContent = JSON.stringify(j.result, null, 2).slice(0, 4000);
              } catch (e) { mcpOut.textContent = e.message; }
            },
          }, ['Run read-only check']),
        ])
      : h('p', { class: 'soft' }, ['Optional: set AXIOM_PROD_MCP_TOKEN in the server environment with a scoped read-only API key to inspect your existing production MCP.']);

    var rawDetails = h('details', { class: 'card' }, [
      h('summary', {}, ['Original standalone Apps Script setup (not needed for existing production)']),
      h('div', {}, rawAppsScriptNodes),
    ]);

    contentHost.replaceChildren(
      h('section', { class: 'card' }, [
        h('h2', {}, ['Self-check holdout benchmark (real measured score)']),
        h('div', { class: 'row' }, [
          h('button', {
            type: 'button',
            onclick: async function () {
              var b = await api('/__dev/benchmark', {});
              benchOut.textContent = 'Suite: ' + b.suite + '\nPassed: ' + b.passed + '/' + b.total +
                ' (' + Math.round(b.accuracy * 100) + '%)\nDuration: ' + b.duration_ms + ' ms\nFailed: ' + b.failed;
            },
          }, ['Run holdout benchmark']),
        ]),
        benchOut,
      ]),
      h('section', { class: 'card' }, [
        h('h2', {}, ['Production MCP adapter (read-only)']),
        fact('Mode', mcp.mode),
        fact('Endpoint', mcp.endpoint || 'invalid'),
        fact('Production writes', 'Blocked'),
        fact('Allowlisted read tools', mcp.allowed_tool_count),
        mcpControls,
        mcpOut,
      ]),
      h('section', { class: 'card' }, [
        h('h2', {}, ['Gateway environment']),
        fact('Version', ov.version || '1.0.0'),
        fact('Local MCP URL', ov.mcp_url || ''),
        fact('OpenAPI URL', ov.openapi_url || ''),
        fact('Client identities', Array.isArray(ov.identities) ? ov.identities.length : 0),
      ]),
      rawDetails,
    );
  }

  function renderTab() {
    if (activeTab === 'chat') return renderChat();
    if (activeTab === 'search') return renderSearch();
    if (activeTab === 'brain') return renderBrain();
    return renderSystem();
  }

  root.replaceChildren(
    nav,
    h('div', { class: 'chat-header' }, [
      h('b', {}, ['AXIOM Dev Workspace']),
      signOutBtn,
    ]),
    h('p', { class: 'soft' }, [
      'Isolated Miniflare + D1 + FTS5 preview · Zero cost · Production untouched',
    ]),
    contentHost,
  );

  renderTab();
})();
