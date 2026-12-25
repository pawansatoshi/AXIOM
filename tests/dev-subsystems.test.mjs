import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { createDevStore, initDevStore, containsSecret } from '../dev/conversations.mjs';
import { providerStatuses, selectProvider } from '../dev/provider-router.mjs';
import {
  solveQuadratic,
  computeStats,
  molarMass,
  runLocalIntel,
  runHoldoutBenchmark,
} from '../dev/local-intel.mjs';

test('conversations store: 1,000 chats FTS5 search, UTC date filter, rename, cascade delete, export, idempotency, and tenant isolation', async () => {
  const mf = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response("ok"); } }',
    compatibilityDate: '2026-07-01',
    d1Databases: ['DB'],
  });

  try {
    const db = await mf.getD1Database('DB');
    await initDevStore(db);
    const store = createDevStore(db);

    const ownerA = 'owner_a';
    const ownerB = 'owner_b';
    const now = Date.UTC(2026, 11, 25, 12, 0, 0);
    const sixMonthsAgo = Date.UTC(2026, 5, 20, 8, 30, 0);
    const oneYearAgo = Date.UTC(2025, 11, 1, 0, 0, 0);

    // Seed 1,000 synthetic chats in fast batches so FTS5 coverage is exercised at real scale.
    const totalSeeded = 1000;
    const rareIndex = 417;
    const oldIndex = 812;
    let rareChatId = '';
    let oldChatId = '';
    const batchSize = 50;

    for (let start = 0; start < totalSeeded; start += batchSize) {
      const stmts = [];
      const end = Math.min(totalSeeded, start + batchSize);
      for (let i = start; i < end; i++) {
        const chatId = `chat_${i.toString(16).padStart(20, '0')}`;
        const msgId = `msg_${i.toString(16).padStart(20, '0')}`;
        let ts = now - (totalSeeded - i) * 60_000;
        let title = `Daily notes ${i}`;
        let content = `Routine planning update item ${i} for workspace tracking.`;
        if (i === rareIndex) {
          rareChatId = chatId;
          title = 'Orbital telemetry archive';
          content = 'Rare calibration marker zephyrine-quasar-9421 verified with "exact delta phase".';
        }
        if (i === oldIndex) {
          oldChatId = chatId;
          ts = sixMonthsAgo;
          title = 'Mid-year checkpoint';
          content = 'Six-month archive marker monsoon-ledger-7788 stored in UTC.';
        }
        stmts.push(
          db.prepare('INSERT INTO dev_conversations (id, owner_id, title, project, archived, created_at, updated_at, revision) VALUES (?,?,?,?,0,?,?,1)')
            .bind(chatId, ownerA, title, 'bench', ts, ts),
          db.prepare('INSERT INTO dev_messages (id, conversation_id, owner_id, seq, role, content, kind, source, idempotency_key, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
            .bind(msgId, chatId, ownerA, 1, 'user', content, 'chat', 'user', null, ts),
          db.prepare('INSERT INTO dev_messages_fts (message_id, conversation_id, owner_id, title, content) VALUES (?,?,?,?,?)')
            .bind(msgId, chatId, ownerA, title, content),
        );
      }
      await db.batch(stmts);
    }

    // Rare-fact global FTS5 search across 1,000 chats
    const rareSearch = await store.searchConversations(ownerA, { query: 'zephyrine-quasar-9421' });
    assert.equal(rareSearch.coverage.total_conversations, 1000);
    assert.equal(rareSearch.coverage.total_messages, 1000);
    assert.equal(rareSearch.coverage.returned, 1);
    assert.equal(rareSearch.coverage.exhaustive, true);
    assert.equal(rareSearch.results[0].conversation_id, rareChatId);

    // Exact phrase search
    const phraseSearch = await store.searchConversations(ownerA, { query: '"exact delta phase"' });
    assert.equal(phraseSearch.results.length, 1);
    assert.equal(phraseSearch.results[0].conversation_id, rareChatId);

    // 6-month-old UTC date filter finds the mid-year record and excludes newer ones
    const dateSearch = await store.searchConversations(ownerA, {
      query: 'monsoon-ledger-7788',
      fromMs: oneYearAgo,
      toMs: Date.UTC(2026, 6, 1, 0, 0, 0),
    });
    assert.equal(dateSearch.results.length, 1);
    assert.equal(dateSearch.results[0].conversation_id, oldChatId);

    const outOfRange = await store.searchConversations(ownerA, {
      query: 'monsoon-ledger-7788',
      fromMs: Date.UTC(2026, 7, 1, 0, 0, 0),
    });
    assert.equal(outOfRange.results.length, 0);

    // Strict tenant isolation: owner B cannot search, read, rename, export, or delete owner A's chat
    const crossSearch = await store.searchConversations(ownerB, { query: 'zephyrine-quasar-9421' });
    assert.equal(crossSearch.results.length, 0);
    assert.equal(crossSearch.coverage.total_conversations, 0);
    assert.equal(await store.getConversation(ownerB, rareChatId), null);
    assert.equal(await store.renameConversation(ownerB, rareChatId, 'Hijacked'), null);
    assert.equal(await store.exportConversation(ownerB, rareChatId), null);
    assert.equal(await store.deleteConversation(ownerB, rareChatId), false);

    // Rename updates FTS5 title index
    const renamed = await store.renameConversation(ownerA, rareChatId, 'Helios Calibration Archive');
    assert.equal(renamed.title, 'Helios Calibration Archive');
    const titleHit = await store.searchConversations(ownerA, { query: 'Helios Calibration' });
    assert.equal(titleHit.results.length, 1);
    assert.equal(titleHit.results[0].conversation_id, rareChatId);

    // Idempotent appendMessage returns existing message without duplicating
    const firstMsg = await store.appendMessage(ownerA, rareChatId, {
      role: 'user',
      content: 'Unique idempotent note',
      idempotencyKey: 'idem-001',
    });
    const dupMsg = await store.appendMessage(ownerA, rareChatId, {
      role: 'user',
      content: 'Unique idempotent note',
      idempotencyKey: 'idem-001',
    });
    assert.equal(dupMsg.id, firstMsg.id);

    // Export excludes credentials flag
    const exp = await store.exportConversation(ownerA, rareChatId);
    assert.equal(exp.format, 'axiom-chat-export-v1');
    assert.equal(exp.contains_credentials, false);
    assert.equal(exp.conversation.messages.length, 2);

    // Cascade delete removes conversation, messages, and FTS5 entries
    assert.equal(await store.deleteConversation(ownerA, rareChatId), true);
    assert.equal(await store.getConversation(ownerA, rareChatId), null);
    const afterDelete = await store.searchConversations(ownerA, { query: 'zephyrine-quasar-9421' });
    assert.equal(afterDelete.results.length, 0);
    assert.equal(afterDelete.coverage.total_conversations, 999);
    assert.equal(afterDelete.coverage.total_messages, 999);

    // Memory CRUD, versioning, isolation, and secret rejection
    const m1 = await store.saveMemory(ownerA, { key: 'target_device', value: 'POCO C51' });
    assert.equal(m1.version, 1);
    const m2 = await store.saveMemory(ownerA, { key: 'target_device', value: 'POCO C51 mobile-first' });
    assert.equal(m2.version, 2);
    assert.equal((await store.listMemories(ownerA)).length, 1);
    assert.equal((await store.listMemories(ownerB)).length, 0);

    for (const fakeSecret of [
      'sk-1234567890abcdefghijklmnop',
      'uaw_1234567890abcdefghijklmnop',
      'ghp_1234567890abcdefghijklmnop',
      'AIzaSyDummyKeyValue123456789012345',
    ]) {
      assert.equal(containsSecret(fakeSecret), true);
      await assert.rejects(
        () => store.saveMemory(ownerA, { key: 'leak', value: fakeSecret }),
        /Secrets or API tokens/,
      );
      await assert.rejects(
        () => store.recordLesson(ownerA, { title: 'Test', rootCause: fakeSecret, fix: 'Removed' }),
        /Secrets or API tokens/,
      );
    }

    assert.equal(await store.deleteMemory(ownerB, 'target_device'), false);
    assert.equal(await store.deleteMemory(ownerA, 'target_device'), true);

    // Mistake journal / lesson logging
    const lesson = await store.recordLesson(ownerA, {
      title: 'Cron step validation',
      rootCause: 'Regex allowed repeated slashes',
      fix: 'Enforced parseCronField bounds and single optional step',
      verified: true,
    });
    assert.equal(lesson.verified, 1);
    assert.equal((await store.listLessons(ownerA)).length, 1);
    assert.equal((await store.listLessons(ownerB)).length, 0);
  } finally {
    await mf.dispose();
  }
});

test('provider router: local-first, privacy enforcement, cooldowns, daily caps, failover, and zero-cost pause', () => {
  const nowMs = Date.UTC(2026, 11, 25, 10, 0, 0);

  // Local-first deterministic routing works with zero env keys
  const det = selectProvider({ taskKind: 'deterministic', privacy: 'confidential', env: {}, nowMs });
  assert.equal(det.action, 'route');
  assert.equal(det.provider, 'local-deterministic');
  assert.equal(det.zero_cost_enforced, true);

  // Confidential tasks never route to public-only providers (groq/openrouter)
  const publicOnlyEnv = { GROQ_API_KEY: 'configured', OPENROUTER_API_KEY: 'configured' };
  const confBlocked = selectProvider({ taskKind: 'chat', privacy: 'confidential', env: publicOnlyEnv, nowMs });
  assert.equal(confBlocked.action, 'checkpoint_and_pause');
  assert.equal(confBlocked.provider, null);

  // Public tasks can route to groq when configured
  const pubRoute = selectProvider({ taskKind: 'chat', privacy: 'public', env: publicOnlyEnv, nowMs });
  assert.equal(pubRoute.action, 'route');
  assert.equal(pubRoute.provider, 'groq');

  // Cooldown circuit breaker skips provider and orders failover to next eligible free provider
  const fullEnv = { CLOUDFLARE_AI_BOUND: '1', GEMINI_API_KEY: '1', GROQ_API_KEY: '1' };
  const cooldownUntil = nowMs + 15 * 60_000;
  const failover = selectProvider({
    taskKind: 'chat',
    privacy: 'confidential',
    env: fullEnv,
    usage: { cloudflare: { requests: 1, cooldown_until: cooldownUntil } },
    nowMs,
  });
  assert.equal(failover.action, 'route');
  assert.equal(failover.provider, 'gemini');
  assert.ok(failover.skipped.some((s) => s.id === 'cloudflare' && s.reason === 'cooldown'));

  // Daily cap exhaustion across all confidential providers pauses with earliest resume_at
  const paused = selectProvider({
    taskKind: 'chat',
    privacy: 'confidential',
    env: fullEnv,
    usage: {
      cloudflare: { requests: 10, cooldown_until: cooldownUntil },
      gemini: { requests: 250, cooldown_until: 0 },
    },
    nowMs,
  });
  assert.equal(paused.action, 'checkpoint_and_pause');
  assert.equal(paused.resume_at, new Date(cooldownUntil).toISOString());
  assert.ok(paused.skipped.some((s) => s.id === 'gemini' && s.reason === 'daily_cap_reached'));

  // providerStatuses never exposes raw key values
  const statuses = providerStatuses({ GEMINI_API_KEY: 'secret-value-never-exposed' });
  const serialized = JSON.stringify(statuses);
  assert.equal(serialized.includes('secret-value-never-exposed'), false);
  assert.equal(statuses.find((p) => p.id === 'gemini').available, true);
  assert.equal(statuses.find((p) => p.id === 'local-deterministic').available, true);
});

test('local intelligence engine & holdout benchmark', () => {
  // solveQuadratic cases
  const qTwo = solveQuadratic(1, -5, 6);
  assert.equal(qTwo.ok, true);
  assert.deepEqual(qTwo.roots, [3, 2]);
  const qOne = solveQuadratic(1, -4, 4);
  assert.equal(qOne.ok, true);
  assert.deepEqual(qOne.roots, [2]);
  const qComplex = solveQuadratic(1, 0, 4);
  assert.equal(qComplex.ok, true);
  assert.match(qComplex.text, /Complex roots/);
  assert.equal(solveQuadratic(0, 2, 1).ok, false);

  // computeStats
  const st = computeStats([2, 4, 4, 4, 5, 5, 7, 9]);
  assert.equal(st.ok, true);
  assert.equal(st.mean, 5);
  assert.equal(st.median, 4.5);
  assert.equal(st.stddev, 2);
  assert.equal(computeStats([]).ok, false);

  // molarMass
  assert.equal(molarMass('H2O').mass, 18.015);
  assert.equal(molarMass('CO2').mass, 44.009);
  assert.equal(molarMass('NaCl').mass, 58.44);
  assert.equal(molarMass('C6H12O6').mass, 180.156);
  assert.equal(molarMass('Xx2').ok, false);

  // Physics, constants, timezones, and honest fallback
  assert.equal(runLocalIntel('ohm: V=12 R=4').answer, 'I = V / R = 3 A');
  assert.equal(runLocalIntel('kinetic: m=2 v=5').answer, 'KE = ½mv² = 25 J');
  assert.match(runLocalIntel('constant: c').answer, /299,792,458/);
  assert.match(runLocalIntel('time: UTC').answer, /UTC/);
  assert.equal(runLocalIntel('time: Asia/Kolkata').ok, true);
  assert.equal(runLocalIntel('time: Mars/Phobos').ok, false);

  const fallback = runLocalIntel('Write a poem about clouds');
  assert.equal(fallback.ok, false);
  assert.equal(fallback.kind, 'requires_provider');
  assert.equal(fallback.source, 'local-deterministic');

  // Exact rationals, linear solver, numerical calculus
  assert.match(runLocalIntel('frac: 1/3 + 1/6').answer, /^1\/2\b/);
  assert.equal(runLocalIntel('solve: 2x + 4 = 10').answer, 'x = 3');
  assert.match(runLocalIntel('deriv: x^2 + 3x at x=2').answer, /≈ 7\b/);
  assert.match(runLocalIntel('integral: x^2 from 0 to 3').answer, /≈ 9\b/);

  // Fixed holdout benchmark must pass 18/18
  const bench = runHoldoutBenchmark();
  assert.equal(bench.total, 18);
  assert.equal(bench.passed, 18);
  assert.equal(bench.failed, 0);
  assert.equal(bench.accuracy, 1);
});
