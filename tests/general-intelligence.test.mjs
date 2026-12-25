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

function makeFakeDb({ lessons = [], memories = [], history = [] } = {}) {
  const cache = new Map();
  return {
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...a) { args = a; return stmt; },
        async first() {
          if (sql.includes('FROM ws_research_cache')) {
            return cache.get(args[0]) || null;
          }
          return null;
        },
        async all() {
          if (sql.includes('FROM ws_messages')) return { results: history };
          if (sql.includes('FROM ws_memories')) return { results: memories };
          if (sql.includes('FROM ws_lessons')) return { results: lessons };
          return { results: [] };
        },
        async run() {
          if (sql.includes('INSERT OR REPLACE INTO ws_research_cache')) {
            cache.set(args[0], { payload: args[1], fetched_at: args[2], expires_at: args[3] });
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
});

test('Multilingual query analysis, dynamic source planning, and noise rejection', async () => {
  const { research, cleanup } = await loadModules();
  try {
    // Diverse unseen prompts across scripts and Latin languages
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

    // Structural planning adjusts sources by signal & mode without blocking unseen questions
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

    // Noise rejection: unrelated document must score 0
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

test('RAG grounding + automatic Gemini 429 -> Groq failover + lesson injection + privacy fail-closed', async () => {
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
      mode: 'research',
      privacy: 'auto',
      engineeringScope: false,
      preferProvider: '',
      attInfo: { manifest: [], contextText: '' },
    });

    assert.equal(turn.pipeline.stage, 'rag_ai_reply');
    assert.equal(turn.pipeline.grounding_used, true);
    assert.equal(turn.pipeline.lessons_used, 1);
    assert.ok(turn.source.includes('groq'), `Expected failover to groq, got ${turn.source}`);
    assert.ok(turn.skippedProviders.some((s) => s.id === 'gemini'), 'Expected gemini to be recorded as skipped');
    assert.ok(turn.citations.some((c) => c.url === 'https://en.wikipedia.org/wiki/Superconductivity'));
    assert.ok(turn.citations.some((c) => c.url === 'https://www.wikidata.org/entity/Q124131'));
    assert.ok(turn.citations.some((c) => c.url === 'https://doi.org/10.1000/example-sc'));
    // Prove live evidence AND mistake-journal lesson ACTUALLY entered the LLM prompt
    const sysMsg = groqPayload.messages[0].content;
    assert.ok(sysMsg.includes('Superconductivity is a set of physical properties'), 'Expected live Wikipedia extract in LLM system prompt');
    assert.ok(sysMsg.includes('Always report Kelvin units explicitly'), 'Expected verified lesson in LLM system prompt');
    assert.ok(sysMsg.includes('concise technical explanations'), 'Expected user preference in LLM system prompt');

    // Privacy fail-closed: secret prompt triggers ZERO outbound fetch calls
    calls.length = 0;
    const secretTurn = await workspace.orchestrateWorkspaceTurn(env, db, 'owner', {
      chatId: 'chat_testorchestrate01',
      text: 'Check my key sk-1234567890abcdefghijklmnop',
      mode: 'quick',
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
      mode: 'quick',
      privacy: 'auto',
      engineeringScope: false,
      preferProvider: '',
      attInfo: { manifest: [], contextText: '' },
    });
    assert.equal(calls.length, 0, 'Deterministic math error must not query web');
    assert.equal(divZero.pipeline.stage, 'deterministic_tool');
    assert.match(divZero.content, /zero/i);

    // Low-confidence noise rejection: unrelated results must NOT produce a fabricated answer
    const noKeyEnv = { DB: db, MASTER_KEY: 'test_master_key_for_unit_test_only' };
    globalThis.fetch = async () => new Response(JSON.stringify({
      query: { search: [{ title: 'Medieval Cooking', snippet: 'Bread and cheese stew' }] },
      search: [],
    }), { status: 200 });
    const noisyTurn = await workspace.orchestrateWorkspaceTurn(noKeyEnv, db, 'owner', {
      chatId: 'chat_testorchestrate01',
      text: 'zqxjkpvnmrtblw unseen synthetic token',
      mode: 'quick',
      privacy: 'auto',
      engineeringScope: false,
      preferProvider: '',
      attInfo: { manifest: [], contextText: '' },
    });
    assert.equal(noisyTurn.pipeline.stage, 'router_notice');
    assert.equal(noisyTurn.citations.length, 0);
    assert.match(noisyTurn.content, /no high-confidence match/i);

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
      mode: 'quick',
      privacy: 'auto',
      engineeringScope: false,
      preferProvider: '',
      attInfo: { manifest: [], contextText: '' },
    });
    assert.equal(taTurn.pipeline.stage, 'live_evidence');
    assert.equal(taTurn.pipeline.language, 'ta');
    assert.ok(taTurn.citations.length >= 1);
    assert.ok(taTurn.citations[0].url.startsWith('https://ta.wikipedia.org/'));
  } finally {
    globalThis.fetch = origFetch;
    await cleanup();
  }
});
