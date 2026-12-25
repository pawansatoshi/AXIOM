import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

async function loadModules() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'axiom-gi-'));
  const rOut = path.join(tmpDir, 'research.mjs');
  const wOut = path.join(tmpDir, 'workspace.mjs');
  await build({
    entryPoints: ['gateway/src/research.ts'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: rOut,
  });
  await build({
    entryPoints: ['gateway/src/workspace.ts'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: wOut,
  });
  const research = await import(pathToFileURL(rOut).href);
  const workspace = await import(pathToFileURL(wOut).href);
  return { research, workspace, cleanup: () => fs.rm(tmpDir, { recursive: true, force: true }) };
}

function makeFakeDb({ lessons = [], memories = [], history = [], activity = [] } = {}) {
  const cache = new Map();
  const conversations = new Map();
  const messages = [];
  return {
    activity,
    conversations,
    messages,
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...a) { args = a; return stmt; },
        async first(col) {
          if (sql.includes('FROM ws_research_cache')) {
            return cache.get(args[0]) || null;
          }
          if (sql.includes('FROM ws_conversations WHERE id=?')) {
            return conversations.get(args[0]) || null;
          }
          if (sql.includes('COALESCE(MAX(seq),0)')) {
            const max = messages.filter((m) => m.conversation_id === args[0]).reduce((acc, m) => Math.max(acc, m.seq), 0);
            return col === 'm' ? max : { m: max };
          }
          return null;
        },
        async all() {
          if (sql.includes('FROM ws_messages')) return { results: history };
          if (sql.includes('FROM ws_memories')) return { results: memories };
          if (sql.includes('FROM ws_lessons')) return { results: lessons };
          if (sql.includes('FROM ws_activity_log')) return { results: [...activity].reverse() };
          return { results: [] };
        },
        async run() {
          if (sql.includes('INSERT OR REPLACE INTO ws_research_cache')) {
            cache.set(args[0], { payload: args[1], fetched_at: args[2], expires_at: args[3] });
          } else if (sql.includes('INSERT INTO ws_activity_log')) {
            activity.push({ id: args[0], owner_id: args[1], event: args[2], stage: args[3], provider: args[4], detail: args[5], created_at: args[6] });
          } else if (sql.includes('INSERT INTO ws_messages ')) {
            messages.push({ id: args[0], conversation_id: args[1], owner_id: args[2], seq: args[3], role: args[4], content: args[5], kind: args[6], source: args[7], idempotency_key: args[8], created_at: args[9] });
          }
          return { meta: { changes: 1 } };
        },
      };
      return stmt;
    },
    async batch(stmts) {
      return Promise.all(stmts.map((s) => s.run()));
    },
  };
}

test('Architecture audit: no benchmark-specific branches or hardcoded Q&A tables', async () => {
  const researchSrc = await fs.readFile('gateway/src/research.ts', 'utf8');
  const workspaceSrc = await fs.readFile('gateway/src/workspace.ts', 'utf8');
  const uiSrc = await fs.readFile('ui/app.js', 'utf8');
  assert.ok(!/\bisCapital\b/.test(researchSrc), 'research.ts must not contain isCapital branch');
  assert.ok(!/888\s*×\s*999/.test(workspaceSrc), 'workspace.ts must not echo benchmark math prompt');
  assert.ok(!/888\s*×\s*999/.test(uiSrc), 'ui/app.js starter chips must not echo benchmark prompt');
  assert.ok(!/फ्रांस की राजधानी/.test(uiSrc), 'ui/app.js starter chips must not echo benchmark prompt');
  assert.ok(!/mode-bar/.test(uiSrc), 'ui/app.js must not render manual mode-bar buttons');
  assert.ok(!/'AXIOM · ' \+ m\.source/.test(uiSrc), 'ui/app.js must not render technical diagnostic headers above replies');
});

test('Automatic capability planner selects modes, roles, web/vision flags without manual buttons', async () => {
  const { research, cleanup } = await loadModules();
  try {
    const letter = research.inferCapabilityPlan('Write a polite leave application letter to my manager for two days');
    assert.equal(letter.mode, 'writing');
    assert.equal(letter.needsLiveWeb, false);
    assert.ok(letter.roles.length >= 1);

    const tr = research.inferCapabilityPlan('Translate this sentence into Hindi: Good morning friend');
    assert.equal(tr.mode, 'translate');
    assert.equal(tr.needsLiveWeb, false);

    const dict = research.inferCapabilityPlan('Define serendipity with an example');
    assert.equal(dict.mode, 'dictionary');

    const code = research.inferCapabilityPlan('Write a TypeScript function to debounce API requests');
    assert.equal(code.mode, 'coding');
    assert.ok(code.roles.some((r) => /engineer|architect|code/i.test(r)));

    const plan = research.inferCapabilityPlan('Create a 4-week project roadmap and milestone schedule for launching a podcast');
    assert.equal(plan.mode, 'team');
    assert.ok(plan.roles.length >= 2);

    const edu = research.inferCapabilityPlan('Teach me Newton laws step by step with simple examples');
    assert.equal(edu.mode, 'education');

    const vis = research.inferCapabilityPlan('What does this diagram show?', { hasAttachments: true, hasImages: true });
    assert.equal(vis.needsVision, true);
    assert.equal(vis.needsDocs, true);

    const hi = research.inferCapabilityPlan('Hello, how are you?');
    assert.equal(hi.needsLiveWeb, false);
  } finally {
    await cleanup();
  }
});

test('Multilingual query analysis, dynamic source planning, and noise rejection', async () => {
  const { research, cleanup } = await loadModules();
  try {
    const cases = [
      ['Comment fonctionne la photosynthèse ?', 'fr', 'latin'],
      ['¿Qué es la entropía en termodinámica?', 'es', 'latin'],
      ['Wie funktioniert ein Transformator?', 'de', 'latin'],
      ['सूर्य और पृथ्वी के बीच की दूरी', 'hi', 'devanagari'],
      ['বাংলাদেশের নদীর ইতিহাস', 'bn', 'bengali'],
      ['ஒளிச்சேர்க்கை என்றால் என்ன', 'ta', 'tamil'],
      ['光合成の仕組み', 'ja', 'japanese'],
      ['Как работает квантовый компьютер?', 'ru', 'cyrillic'],
      ['ما هي الجاذبية', 'ar', 'arabic'],
      ['Compare TCP and UDP latency characteristics', 'en', 'latin'],
    ];
    for (const [q, expectedLang, expectedScript] of cases) {
      const a = research.analyzeQuery(q, 'quick');
      assert.equal(a.lang, expectedLang, `Lang mismatch for "${q}": got ${a.lang}`);
      assert.equal(a.script, expectedScript, `Script mismatch for "${q}": got ${a.script}`);
      assert.ok(a.terms.length >= 1, `Expected extracted terms for "${q}"`);
      const sources = research.planSources(a, 'quick');
      assert.ok(sources.includes('wikipedia'), `Expected wikipedia in sources for "${q}"`);
      assert.ok(sources.includes('wikidata'), `Expected wikidata in sources for "${q}"`);
    }

    const acad = research.analyzeQuery('peer-reviewed study on perovskite solar cells', 'research');
    const acadSources = research.planSources(acad, 'research');
    assert.ok(acadSources.includes('openalex'));

    const temp = research.analyzeQuery('major climate policy updates 2026', 'quick');
    assert.equal(temp.isTemporal, true);
    assert.ok(research.planSources(temp, 'quick').includes('news'));

    const tech = research.analyzeQuery('open-source vector database library benchmarks', 'coding');
    assert.ok(research.planSources(tech, 'coding').includes('github'));

    const wx = research.analyzeQuery('weather forecast in Kyoto', 'quick');
    assert.equal(wx.isWeatherLike, true);
    assert.equal(wx.locationHint, 'Kyoto');
    assert.ok(research.planSources(wx, 'quick').includes('weather'));

    const codeOnly = research.analyzeQuery('Write a function to reverse a linked list in TypeScript', 'coding');
    assert.equal(codeOnly.isCodeTransform, true);
    assert.deepEqual(research.planSources(codeOnly, 'coding'), []);

    const qTherm = research.analyzeQuery('superconductivity transition temperature', 'quick');
    const noiseScore = research.scoreEvidence({
      source_id: 'wikipedia',
      source_name: 'EN Wikipedia',
      title: 'Renaissance Painting Techniques',
      snippet: 'Oil pigments and fresco plaster used in fifteenth century Florence.',
      url: 'https://en.wikipedia.org/wiki/Renaissance',
      lang: 'en',
    }, qTherm);
    assert.equal(noiseScore, 0);

    const hitScore = research.scoreEvidence({
      source_id: 'wikipedia',
      source_name: 'EN Wikipedia',
      title: 'Superconductivity',
      snippet: 'Superconductivity is a phenomenon occurring below a critical transition temperature.',
      url: 'https://en.wikipedia.org/wiki/Superconductivity',
      lang: 'en',
    }, qTherm);
    assert.ok(hitScore >= 0.7, `Expected high score, got ${hitScore}`);
  } finally {
    await cleanup();
  }
});

test('RAG grounding + automatic Gemini 429 -> Groq failover + activity log + clean fallback + SSE stream', async () => {
  const { workspace, cleanup } = await loadModules();
  const origFetch = globalThis.fetch;
  try {
    const db = makeFakeDb({
      lessons: [
        { title: 'Superconductivity citation check', root_cause: 'Missing critical temperature unit', fix: 'Always report Kelvin units explicitly' },
      ],
      memories: [
        { key: 'style_preference', value: 'concise technical explanations' },
      ],
    });
    const env = {
      DB: db,
      MASTER_KEY: 'test_master_key_for_unit_test_only',
      GEMINI_API_KEY: 'AIzaTestFakeGeminiKey000111222',
      GROQ_API_KEY: 'gsk_TestFakeGroqKey000111222333',
    };

    const calls = [];
    let groqPayload = null;
    globalThis.fetch = async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url;
      calls.push(url);
      if (url.includes('en.wikipedia.org/w/api.php')) {
        return new Response(JSON.stringify({
          query: { search: [{ title: 'Superconductivity', snippet: 'Zero electrical resistance below critical temperature' }] },
        }), { status: 200 });
      }
      if (url.includes('en.wikipedia.org/api/rest_v1/page/summary/')) {
        return new Response(JSON.stringify({
          title: 'Superconductivity',
          extract: 'Superconductivity is a set of physical properties observed in certain materials where electrical resistance vanishes below a critical temperature in Kelvin.',
          content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Superconductivity' } },
        }), { status: 200 });
      }
      if (url.includes('www.wikidata.org/w/api.php')) {
        return new Response(JSON.stringify({
          search: [{ id: 'Q124131', label: 'Superconductivity', description: 'quantum phenomenon of zero electrical resistance', concepturi: 'https://www.wikidata.org/entity/Q124131' }],
        }), { status: 200 });
      }
      if (url.includes('api.openalex.org/works')) {
        return new Response(JSON.stringify({
          results: [{
            display_name: 'Room-temperature superconductivity review',
            publication_year: 2024,
            doi: 'https://doi.org/10.1000/example-sc',
            primary_location: { source: { display_name: 'Physics Reports' } },
            abstract_inverted_index: { Superconductivity: [0], below: [1], critical: [2], temperature: [3] },
          }],
        }), { status: 200 });
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '30' } });
      }
      if (url.includes('api.groq.com/openai/v1/chat/completions')) {
        groqPayload = JSON.parse(init.body);
        return new Response(JSON.stringify({
          choices: [{ message: { content: 'Superconductivity eliminates electrical resistance below a critical temperature measured in Kelvin.' } }],
          usage: { prompt_tokens: 120, completion_tokens: 20 },
        }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    const turn = await workspace.orchestrateWorkspaceTurn(env, db, 'owner', {
      chatId: 'chat_testorchestrate01',
      text: 'Summarize peer-reviewed research on superconductivity transition temperature',
      mode: 'auto',
      privacy: 'auto',
      engineeringScope: false,
      preferProvider: '',
      attInfo: { manifest: [], contextText: '' },
    });

    assert.equal(turn.pipeline.stage, 'rag_ai_reply');
    assert.equal(turn.pipeline.grounding_used, true);
    assert.equal(turn.pipeline.lessons_used, 1);
    assert.ok(turn.pipeline.roles_active.length >= 1, 'Expected automatic specialist roles');
    assert.ok(turn.source.includes('groq'), `Expected failover to groq, got ${turn.source}`);
    assert.ok(turn.skippedProviders.some((s) => s.id === 'gemini'), 'Expected gemini to be recorded as skipped');
    assert.ok(db.activity.some((a) => a.event === 'failover' && a.detail.includes('gemini')), 'Expected failover recorded in ws_activity_log');
    assert.ok(turn.citations.some((c) => c.url === 'https://en.wikipedia.org/wiki/Superconductivity'));
    assert.ok(turn.citations.some((c) => c.url === 'https://doi.org/10.1000/example-sc'));
    assert.ok(turn.citations.length <= 3, 'Citations must be capped to the top 3 directly relevant sources');
    const sysMsg = groqPayload.messages[0].content;
    assert.ok(sysMsg.includes('Superconductivity is a set of physical properties'), 'Expected live Wikipedia extract in LLM system prompt');
    assert.ok(sysMsg.includes('Always report Kelvin units explicitly'), 'Expected verified lesson in LLM system prompt');
    assert.ok(sysMsg.includes('concise technical explanations'), 'Expected user preference in LLM system prompt');

    // Privacy fail-closed: secret prompt triggers ZERO outbound fetch calls
    calls.length = 0;
    const secretTurn = await workspace.orchestrateWorkspaceTurn(env, db, 'owner', {
      chatId: 'chat_testorchestrate01',
      text: 'Check my key sk-1234567890abcdefghijklmnop',
      mode: 'auto',
      privacy: 'auto',
      engineeringScope: false,
      preferProvider: '',
      attInfo: { manifest: [], contextText: '' },
    });
    assert.equal(calls.length, 0, 'Secret prompt must make ZERO outbound fetch calls');
    assert.equal(secretTurn.pipeline.grounding_used, false);
    assert.equal(secretTurn.pipeline.stage, 'router_notice');

    // Deterministic tool error returns immediately with ZERO outbound fetch calls
    calls.length = 0;
    const divZero = await workspace.orchestrateWorkspaceTurn(env, db, 'owner', {
      chatId: 'chat_testorchestrate01',
      text: '10 / 0',
      mode: 'auto',
      privacy: 'auto',
      engineeringScope: false,
      preferProvider: '',
      attInfo: { manifest: [], contextText: '' },
    });
    assert.equal(calls.length, 0, 'Deterministic math error must not query web');
    assert.equal(divZero.pipeline.stage, 'deterministic_tool');
    assert.match(divZero.content, /zero/i);

    // Low-confidence noise rejection: unrelated results must NOT produce a fabricated answer or command manual
    const noKeyEnv = { DB: db, MASTER_KEY: 'test_master_key_for_unit_test_only' };
    globalThis.fetch = async () => new Response(JSON.stringify({
      query: { search: [{ title: 'Medieval Cooking', snippet: 'Bread and cheese stew' }] },
      search: [],
    }), { status: 200 });
    const noisyTurn = await workspace.orchestrateWorkspaceTurn(noKeyEnv, db, 'owner', {
      chatId: 'chat_testorchestrate01',
      text: 'zqxjkpvnmrtblw unseen synthetic token',
      mode: 'research',
      privacy: 'auto',
      engineeringScope: false,
      preferProvider: '',
      attInfo: { manifest: [], contextText: '' },
    });
    assert.equal(noisyTurn.pipeline.stage, 'router_notice');
    assert.equal(noisyTurn.citations.length, 0);
    assert.match(noisyTurn.content, /high-confidence/i);
    assert.ok(!/Supported commands|Try: `math|AXIOM ·/i.test(noisyTurn.content), 'Fallback must not dump command manuals or diagnostics');

    // Zero-key multilingual extractive fallback (Tamil query hits ta.wikipedia.org)
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('ta.wikipedia.org/w/api.php')) {
        return new Response(JSON.stringify({
          query: { search: [{ title: 'ஒளிச்சேர்க்கை', snippet: 'தாவரங்கள் ஒளியின் மூலம் உணவு தயாரிக்கும் செயல்முறை' }] },
        }), { status: 200 });
      }
      if (url.includes('ta.wikipedia.org/api/rest_v1/page/summary/')) {
        return new Response(JSON.stringify({
          title: 'ஒளிச்சேர்க்கை',
          extract: 'ஒளிச்சேர்க்கை என்பது தாவரங்கள் சூரிய ஒளியைப் பயன்படுத்தி கார்பன் டை ஆக்சைடு மற்றும் நீரிலிருந்து உணவு தயாரிக்கும் உயிரியல் செயல்முறையாகும்.',
          content_urls: { desktop: { page: 'https://ta.wikipedia.org/wiki/%E0%AE%92%E0%AE%B3%E0%AE%BF%E0%AE%9A%E0%AF%8D%E0%AE%9A%E0%AF%87%E0%AE%B0%E0%AF%8D%E0%AE%95%E0%AF%8D%E0%AE%95%E0%AF%88' } },
        }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    };
    const taTurn = await workspace.orchestrateWorkspaceTurn(noKeyEnv, db, 'owner', {
      chatId: 'chat_testorchestrate01',
      text: 'ஒளிச்சேர்க்கை என்றால் என்ன',
      mode: 'auto',
      privacy: 'auto',
      engineeringScope: false,
      preferProvider: '',
      attInfo: { manifest: [], contextText: '' },
    });
    assert.equal(taTurn.pipeline.stage, 'live_evidence');
    assert.equal(taTurn.pipeline.language, 'ta');
    assert.ok(taTurn.citations.length >= 1);
    assert.ok(taTurn.citations[0].url.startsWith('https://ta.wikipedia.org/'));

    // Streaming endpoint returns valid SSE events and persists turn
    db.conversations.set('chat_streamtest0001', { id: 'chat_streamtest0001', title: 'New chat' });
    const streamUrl = new URL('http://localhost/api/workspace/chats/chat_streamtest0001/messages/stream');
    const streamReq = new Request(streamUrl.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '12 * 12' }),
    });
    const streamRes = await workspace.workspaceRoutes(streamReq, noKeyEnv, streamUrl.pathname, streamUrl, 'owner');
    assert.equal(streamRes.status, 200);
    assert.match(streamRes.headers.get('content-type') || '', /text\/event-stream/);
    const sseText = await streamRes.text();
    assert.ok(sseText.includes('event: delta'), 'Expected SSE delta events');
    assert.ok(sseText.includes('event: done'), 'Expected SSE done event');
    assert.ok(sseText.includes('144'), 'Expected computed answer in stream');
  } finally {
    globalThis.fetch = origFetch;
    await cleanup();
  }
});

test('P7.4 failover order, all 6 fault simulations, live AXIOM engine MCP bridge, and owner-only GitHub routing', async () => {
  const { workspace, cleanup } = await loadModules();
  const origFetch = globalThis.fetch;
  const db = makeFakeDb();
  const fullEnv = {
    DB: db,
    MASTER_KEY: 'test_master_key_for_unit_test_only',
    GEMINI_API_KEY: 'bad-short-key-17c',
    GROQ_API_KEY: 'gsk_test_groq_key_placeholder',
    OPENROUTER_API_KEY: 'sk-or-test-openrouter-placeholder',
    AXIOM_PROD_MCP_URL: 'https://uaiw.pawansatoshi.workers.dev/mcp',
    AXIOM_PROD_MCP_TOKEN: 'mcp_secret_token_must_never_leak_999',
  };

  try {
    // 0. Exact failover catalog order: local -> gemini -> groq -> openrouter -> cloudflare -> axiom-engine
    const ids = workspace.PROVIDER_CATALOG.map((p) => p.id);
    assert.deepEqual(ids, ['local-deterministic', 'gemini', 'groq', 'openrouter', 'cloudflare', 'axiom-engine']);

    // 1. Fault: Gemini unavailable (503 retry -> fail) => Groq succeeds invisibly
    workspace.resetProviderHealth();
    let gemCalls = 0;
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('generativelanguage.googleapis.com')) {
        gemCalls++;
        return new Response('unavailable', { status: 503 });
      }
      if (url.includes('api.groq.com')) {
        return new Response(JSON.stringify({
          choices: [{ message: { content: 'Dear daughter, I am proud of you.' } }],
          usage: { prompt_tokens: 10, completion_tokens: 8 },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error('Unexpected URL: ' + url);
    };
    const r1 = await workspace.callFreeAiRouter(fullEnv, 'owner', { prompt: 'Write a letter to my daughter', mode: 'writing' });
    assert.equal(r1.live, true);
    assert.equal(r1.provider, 'groq');
    assert.ok(gemCalls >= 2, 'Expected bounded retry on transient 503');
    assert.ok(r1.skipped.some((s) => s.id === 'gemini'));

    // 2. Fault: Gemini & Groq unavailable => OpenRouter succeeds
    workspace.resetProviderHealth();
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('generativelanguage.googleapis.com')) return new Response('down', { status: 502 });
      if (url.includes('api.groq.com')) return new Response('down', { status: 503 });
      if (url.includes('openrouter.ai')) {
        return new Response(JSON.stringify({
          choices: [{ message: { content: 'Photosynthesis converts light energy into chemical energy.' } }],
          usage: { prompt_tokens: 12, completion_tokens: 10 },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error('Unexpected URL: ' + url);
    };
    const r2 = await workspace.callFreeAiRouter(fullEnv, 'owner', { prompt: 'Explain photosynthesis', mode: 'education' });
    assert.equal(r2.live, true);
    assert.equal(r2.provider, 'openrouter');
    assert.deepEqual(r2.skipped.map((s) => s.id), ['gemini', 'groq']);

    // 3. Fault: Provider quota exhausted (429 + Retry-After) => cooldown skips Gemini on next request
    workspace.resetProviderHealth();
    let gemQuotaHits = 0;
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('generativelanguage.googleapis.com')) {
        gemQuotaHits++;
        return new Response(JSON.stringify({ error: { message: 'RESOURCE_EXHAUSTED' } }), { status: 429, headers: { 'retry-after': '120' } });
      }
      if (url.includes('api.groq.com')) {
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Groq answered after quota.' } }] }), { status: 200 });
      }
      return new Response('{}', { status: 500 });
    };
    await workspace.callFreeAiRouter(fullEnv, 'owner', { prompt: 'Write a professional email', mode: 'writing' });
    const hitsAfterFirst = gemQuotaHits;
    const r3b = await workspace.callFreeAiRouter(fullEnv, 'owner', { prompt: 'Write another professional email', mode: 'writing' });
    assert.equal(r3b.live, true);
    assert.equal(r3b.provider, 'groq');
    assert.equal(gemQuotaHits, hitsAfterFirst, 'Cooldown must skip exhausted Gemini without calling it again');
    assert.ok(r3b.skipped.some((s) => s.id === 'gemini' && s.reason.startsWith('cooldown_until_')));

    // 4. Fault: Provider timeout (TimeoutError) => next provider succeeds
    workspace.resetProviderHealth();
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('generativelanguage.googleapis.com')) {
        const err = new Error('The operation timed out');
        err.name = 'TimeoutError';
        throw err;
      }
      if (url.includes('api.groq.com')) {
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Recovered after timeout.' } }] }), { status: 200 });
      }
      return new Response('{}', { status: 500 });
    };
    const r4 = await workspace.callFreeAiRouter(fullEnv, 'owner', { prompt: 'Explain gravity simply' });
    assert.equal(r4.live, true);
    assert.equal(r4.provider, 'groq');
    const h4 = workspace.getProviderHealthSnapshot();
    assert.ok(h4.gemini && h4.gemini.fail_count >= 1);
    assert.ok(h4.groq && h4.groq.ok_count === 1);

    // 5. Fault: Invalid provider response (malformed JSON & empty text) => OpenRouter succeeds
    workspace.resetProviderHealth();
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('generativelanguage.googleapis.com')) return new Response('<<<not-json>>>', { status: 200 });
      if (url.includes('api.groq.com')) return new Response(JSON.stringify({ choices: [{ message: { content: '' } }] }), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ choices: [{ message: { content: 'Valid response from OpenRouter.' } }] }), { status: 200 });
      return new Response('{}', { status: 500 });
    };
    const r5 = await workspace.callFreeAiRouter(fullEnv, 'owner', { prompt: 'Summarize quantum computing basics' });
    assert.equal(r5.live, true);
    assert.equal(r5.provider, 'openrouter');

    // 6. Fault: ALL direct providers unavailable/invalid (API_KEY_INVALID) => live AXIOM Engine MCP ai_ask succeeds
    workspace.resetProviderHealth();
    let mcpAuthOk = false;
    let mcpProto = '';
    let mcpName = '';
    let mcpPromptSeen = '';
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response(JSON.stringify({ error: { message: 'API_KEY_INVALID' } }), { status: 400 });
      }
      if (url.includes('api.groq.com') || url.includes('openrouter.ai')) {
        return new Response('unauthorized', { status: 401 });
      }
      if (url === 'https://uaiw.pawansatoshi.workers.dev/mcp') {
        const hdrs = new Headers(init?.headers || {});
        mcpAuthOk = hdrs.get('authorization') === 'Bearer mcp_secret_token_must_never_leak_999';
        mcpProto = hdrs.get('mcp-protocol-version') || '';
        mcpName = hdrs.get('mcp-name') || '';
        const body = JSON.parse(String(init?.body || '{}'));
        mcpPromptSeen = body?.params?.arguments?.prompt || '';
        assert.equal(body?.params?.arguments?.privacy, 'public');
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: {
            structuredContent: {
              text: 'Live AXIOM engine answered cleanly.',
              provider: 'groq',
              model: 'llama-3.3-70b-versatile',
              tokens: 42,
            },
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{}', { status: 500 });
    };
    const r6 = await workspace.callFreeAiRouter(fullEnv, 'owner', {
      prompt: 'Generate and explain Python binary search',
      mode: 'coding',
      history: [{ role: 'user', content: 'We are studying algorithms.' }],
      attachmentContext: 'def helper(): pass',
    });
    assert.equal(r6.live, true);
    assert.equal(r6.provider, 'axiom-engine:groq');
    assert.equal(mcpAuthOk, true);
    assert.equal(mcpProto, '2026-07-28');
    assert.equal(mcpName, 'ai_ask');
    assert.ok(mcpPromptSeen.includes('We are studying algorithms.'), 'History must survive failover');
    assert.ok(mcpPromptSeen.includes('def helper(): pass'), 'Attachment context must survive failover');
    assert.ok(!r6.text.includes('mcp_secret_token_must_never_leak_999'));

    // 7. Fault: ALL external providers including axiom-engine unavailable => clean concise fallback (no raw errors/secrets)
    workspace.resetProviderHealth();
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://uaiw.pawansatoshi.workers.dev/mcp') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'down mcp_secret_token_must_never_leak_999' } }), { status: 502 });
      }
      return new Response('down', { status: 503 });
    };
    const r7 = await workspace.callFreeAiRouter(fullEnv, 'owner', { prompt: 'Tell me a story' });
    assert.equal(r7.live, false);
    assert.ok(!/503|502|API_KEY_INVALID|mcp_secret_token_must_never_leak_999/i.test(r7.text), 'Never leak raw errors or tokens in chat replies');

    // 8. Owner-only tenant isolation: Public Edition member NEVER reaches axiom-engine or owner keys
    workspace.resetProviderHealth();
    let memberOutbound = 0;
    globalThis.fetch = async () => { memberOutbound++; return new Response('{}', { status: 500 }); };
    const rMember = await workspace.callFreeAiRouter(fullEnv, 'member_public_user_01', { prompt: 'Hello world' });
    assert.equal(memberOutbound, 0, 'Non-owner member must never use owner keys or owner MCP bridge');
    assert.equal(rMember.live, false);
    const blockedMcp = await workspace.callProdMcpTool(fullEnv, 'member_public_user_01', 'github_repos', {});
    assert.equal(blockedMcp.ok, false);
    assert.equal(blockedMcp.status, 403);

    // 9. Owner-only read-only GitHub MCP routing through orchestrateWorkspaceTurn
    workspace.resetProviderHealth();
    let ghToolCalled = '';
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://uaiw.pawansatoshi.workers.dev/mcp') {
        const body = JSON.parse(String(init?.body || '{}'));
        ghToolCalled = body?.params?.name || '';
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: {
            structuredContent: {
              repositories: [{ full_name: 'pawansatoshi/AXIOM', private: false, description: 'AXIOM Platform', html_url: 'https://github.com/pawansatoshi/AXIOM' }],
            },
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{}', { status: 500 });
    };
    const ghTurn = await workspace.orchestrateWorkspaceTurn(fullEnv, db, 'owner', {
      chatId: 'chat_gh_01',
      text: 'List my GitHub repos',
      mode: 'auto',
      privacy: 'auto',
      engineeringScope: false,
      preferProvider: '',
      attInfo: { manifest: [], contextText: '' },
    });
    assert.equal(ghToolCalled, 'github_repos');
    assert.equal(ghTurn.kind, 'github_mcp');
    assert.match(ghTurn.content, /pawansatoshi\/AXIOM/);

    // 10. GET /api/workspace/providers reports auto_failover, axiom-engine, and optional live upstream list
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://uaiw.pawansatoshi.workers.dev/mcp') {
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: { structuredContent: { providers: [{ id: 'gemini', available: true }, { id: 'groq', available: true }] } },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{}', { status: 500 });
    };
    const pUrl = new URL('http://localhost/api/workspace/providers?live=1');
    const pRes = await workspace.workspaceRoutes(new Request(pUrl.toString()), fullEnv, pUrl.pathname, pUrl, 'owner');
    assert.equal(pRes.status, 200);
    const pJson = await pRes.json();
    assert.equal(pJson.auto_failover, true);
    assert.equal(pJson.live_engine_connected, true);
    assert.equal(pJson.live_engine?.ok, true);
    assert.ok(pJson.providers.some((p) => p.id === 'axiom-engine' && p.configured === true));
  } finally {
    workspace.resetProviderHealth();
    globalThis.fetch = origFetch;
    await cleanup();
  }
});

test('P7.5 intent-first routing prevents unnecessary web research and unrelated citations (romantic letter regression)', async () => {
  const { research, workspace, cleanup } = await loadModules();
  const origFetch = globalThis.fetch;
  try {
    // 1. Creative writing, letters, emails, poetry, translations, and ordinary chat MUST NEVER trigger live web search
    const noWebPrompts = [
      'Write a romantic letter to my wife',
      'romantic letter for my girlfriend',
      'Create a love letter for my partner',
      'Give me a heartfelt apology message to my friend',
      'ek pyar bhara romantic letter likho',
      'meri girlfriend ke liye ek romantic khat likh do',
      'मेरी पत्नी के लिए एक रोमांटिक पत्र लिखो',
      'प्यार भरा संदेश लिखिए',
      'Draft a professional email requesting a meeting tomorrow',
      'Write a short poem about rain and memories',
      'Translate this into Hindi: I miss you every day',
      'Hello, how are you doing today?',
      'I feel lonely tonight, cheer me up',
      'Give me weekend date ideas',
      'Write a TypeScript function to sort an array of objects',
    ];
    for (const prompt of noWebPrompts) {
      const plan = research.inferCapabilityPlan(prompt);
      assert.equal(plan.needsLiveWeb, false, `Must NOT search web for: "${prompt}" (got mode=${plan.mode})`);
    }

    // 2. Real research, current affairs, weather, and explicit factual lookups SHOULD allow live retrieval
    const webPrompts = [
      'Latest AI news 2026',
      'weather forecast in Mumbai',
      'Summarize peer-reviewed research on CRISPR gene editing',
      'Who is the president of France?',
      'What is the capital of Japan?',
      'आज की ताज़ा खबर क्या है',
    ];
    for (const prompt of webPrompts) {
      const plan = research.inferCapabilityPlan(prompt);
      assert.equal(plan.needsLiveWeb, true, `Expected live web lookup for: "${prompt}" (got mode=${plan.mode})`);
    }

    // 3. Strict anti-noise gate rejects unrelated tragic Wikipedia articles even if a stray word appears
    const romanticAnalysis = research.analyzeQuery('romantic letter for my girlfriend in delhi', 'quick');
    const badWikiScore = research.scoreEvidence({
      source_id: 'wikipedia',
      source_name: 'EN Wikipedia',
      title: '2012 Delhi gang rape and murder',
      snippet: 'The 2012 Delhi gang rape and murder involved a woman and her friend traveling home by bus in South Delhi.',
      url: 'https://en.wikipedia.org/wiki/2012_Delhi_gang_rape_and_murder',
      lang: 'en',
    }, romanticAnalysis);
    assert.equal(badWikiScore, 0, `Unrelated tragic article must score 0, got ${badWikiScore}`);

    // Short Latin term boundary check ("love" must not match "beloved")
    const shortAnalysis = research.analyzeQuery('love story film', 'quick');
    const partialScore = research.scoreEvidence({
      source_id: 'wikipedia',
      source_name: 'EN Wikipedia',
      title: 'Historical Chronicle',
      snippet: 'A beloved king ruled the kingdom for many decades.',
      url: 'https://en.wikipedia.org/wiki/Historical_Chronicle',
      lang: 'en',
    }, shortAnalysis);
    assert.equal(partialScore, 0);

    // 4. End-to-end orchestrateWorkspaceTurn: romantic letter with failover (Gemini 429 -> Groq)
    //    MUST make ZERO web research calls, MUST NOT inject empty-title lessons, MUST produce ZERO citations,
    //    and MUST instruct direct copy-ready writing without unnecessary clarifying questions.
    workspace.resetProviderHealth();
    const db = makeFakeDb({
      lessons: [
        { title: '', root_cause: 'Unrelated bug', fix: 'Should NEVER leak into creative writing' },
        { title: 'API retry bug', root_cause: 'Missing jitter', fix: 'Add jitter on retries' },
      ],
      history: [{ role: 'user', content: 'Previous message in SAME chat only' }],
    });
    const env = {
      DB: db,
      MASTER_KEY: 'test_master_key_for_unit_test_only',
      GEMINI_API_KEY: 'AIzaTestFakeGeminiKey000111222',
      GROQ_API_KEY: 'gsk_TestFakeGroqKey000111222333',
    };
    const outboundUrls = [];
    let groqSysPrompt = '';
    globalThis.fetch = async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url;
      outboundUrls.push(url);
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response('quota exceeded', { status: 429, headers: { 'retry-after': '60' } });
      }
      if (url.includes('api.groq.com/openai/v1/chat/completions')) {
        const body = JSON.parse(String(init.body || '{}'));
        groqSysPrompt = body?.messages?.[0]?.content || '';
        return new Response(JSON.stringify({
          choices: [{ message: { content: 'My dearest love,\n\nEvery day beside you feels like coming home.' } }],
          usage: { prompt_tokens: 40, completion_tokens: 18 },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error(`Unexpected web research call for romantic letter: ${url}`);
    };

    const letterTurn = await workspace.orchestrateWorkspaceTurn(env, db, 'owner', {
      chatId: 'chat_romantic_01',
      text: 'Write a romantic letter to my wife',
      mode: 'auto',
      privacy: 'auto',
      engineeringScope: false,
      preferProvider: '',
      attInfo: { manifest: [], contextText: '' },
    });
    assert.equal(letterTurn.pipeline.mode_selected, 'writing');
    assert.equal(letterTurn.pipeline.grounding_used, false);
    assert.equal(letterTurn.pipeline.lessons_used, 0);
    assert.deepEqual(letterTurn.citations, [], 'Romantic letter must have ZERO citations');
    assert.ok(letterTurn.source.includes('groq'), 'Failover to Groq must still work');
    assert.ok(!outboundUrls.some((u) => /wikipedia|wikidata|openalex|crossref|news\.google|open-meteo/i.test(u)), 'ZERO internet research calls allowed');
    assert.ok(/never ask clarifying questions|without asking unnecessary/i.test(groqSysPrompt), 'Writing prompt must request direct copy-ready output');
    assert.ok(!groqSysPrompt.includes('Should NEVER leak'), 'Empty-title lessons must never leak');
    assert.ok(!/2012 Delhi|gang rape|Sources:/i.test(letterTurn.content));

    // 5. General knowledge & math verification in same pipeline
    outboundUrls.length = 0;
    const mathTurn = await workspace.orchestrateWorkspaceTurn(env, db, 'owner', {
      chatId: 'chat_math_01',
      text: '25 * 16 + 40',
      mode: 'auto',
      privacy: 'auto',
      engineeringScope: false,
      preferProvider: '',
      attInfo: { manifest: [], contextText: '' },
    });
    assert.equal(mathTurn.pipeline.stage, 'deterministic_tool');
    assert.equal(mathTurn.citations.length, 0);
    assert.equal(outboundUrls.length, 0);
    assert.match(mathTurn.content, /440/);

    // 6. Coding request triggers NO unnecessary web research and succeeds via provider
    outboundUrls.length = 0;
    const codeTurn = await workspace.orchestrateWorkspaceTurn(env, db, 'owner', {
      chatId: 'chat_code_01',
      text: 'Write a Python function to check if a string is a palindrome',
      mode: 'auto',
      privacy: 'auto',
      engineeringScope: false,
      preferProvider: '',
      attInfo: { manifest: [], contextText: '' },
    });
    assert.equal(codeTurn.pipeline.mode_selected, 'coding');
    assert.equal(codeTurn.citations.length, 0);
    assert.ok(!outboundUrls.some((u) => /wikipedia|wikidata|openalex|crossref|news\.google/i.test(u)));

    // 7. Cross-chat isolation: messages endpoint queries ONLY the requested chatId
    const queriedChatIds = [];
    const isoDb = {
      prepare(sql) {
        let args = [];
        const stmt = {
          bind(...a) { args = a; return stmt; },
          async first() { return null; },
          async all() {
            if (sql.includes('FROM ws_messages WHERE conversation_id=?')) {
              queriedChatIds.push(args[0]);
              return { results: args[0] === 'chat_B' ? [] : [{ role: 'assistant', content: 'Sources: 2012 Delhi...' }] };
            }
            return { results: [] };
          },
          async run() { return { meta: { changes: 1 } }; },
        };
        return stmt;
      },
    };
    let groqSeenMessages = [];
    globalThis.fetch = async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('api.groq.com')) {
        groqSeenMessages = JSON.parse(String(init.body || '{}')).messages || [];
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Clean romantic letter.' } }] }), { status: 200 });
      }
      return new Response('{}', { status: 500 });
    };
    const bTurn = await workspace.orchestrateWorkspaceTurn({ ...env, DB: isoDb, GEMINI_API_KEY: '' }, isoDb, 'owner', {
      chatId: 'chat_B',
      text: 'ek romantic letter likho',
      mode: 'auto',
      privacy: 'auto',
      engineeringScope: false,
      preferProvider: '',
      attInfo: { manifest: [], contextText: '' },
    });
    assert.deepEqual(queriedChatIds, ['chat_B']);
    assert.ok(!JSON.stringify(groqSeenMessages).includes('2012 Delhi'), 'Other conversation must never contaminate chat_B');
    assert.deepEqual(bTurn.citations, []);

    // 8. Cache key bumped to v3 so poisoned v2 entries are ignored
    const researchSrc = await fs.readFile('gateway/src/research.ts', 'utf8');
    assert.ok(researchSrc.includes('`v3:${mode}:'), 'Expected v3 research cache key to invalidate stale v2 entries');
  } finally {
    workspace.resetProviderHealth();
    globalThis.fetch = origFetch;
    await cleanup();
  }
});


