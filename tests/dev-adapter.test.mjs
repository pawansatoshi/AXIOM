import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  AdapterError,
  createProdMcpAdapter,
  isReadOnlyTool,
  validateMcpEndpoint,
} from '../dev/mcp-adapter.mjs';
import {
  factorize,
  nextCronRuns,
  runLocalIntel,
  safeEvalMath,
  validateCron,
} from '../dev/local-intel.mjs';

test('MCP endpoint validation blocks insecure, credentialed, and private targets', () => {
  assert.equal(
    validateMcpEndpoint('https://uaiw.pawansatoshi.workers.dev/mcp'),
    'https://uaiw.pawansatoshi.workers.dev/mcp',
  );
  assert.throws(() => validateMcpEndpoint('http://example.com/mcp'), AdapterError);
  assert.throws(() => validateMcpEndpoint('https://user:pass@example.com/mcp'), AdapterError);
  assert.throws(() => validateMcpEndpoint('https://127.0.0.1/mcp'), AdapterError);
  assert.throws(() => validateMcpEndpoint('https://169.254.169.254/latest/meta-data'), AdapterError);
  assert.throws(() => validateMcpEndpoint('https://10.0.0.1/mcp'), AdapterError);
  assert.throws(() => validateMcpEndpoint('https://192.168.1.10/mcp'), AdapterError);
  assert.equal(
    validateMcpEndpoint('http://127.0.0.1:4000/mcp', { allowLoopback: true }),
    'http://127.0.0.1:4000/mcp',
  );
});

test('MCP read-only allowlist blocks all mutating and administrative tools', () => {
  for (const ok of ['status', 'capabilities', 'project_list', 'task_list', 'memory_read', 'github_repos', 'provider_list']) {
    assert.equal(isReadOnlyTool(ok), true, `${ok} should be read-only`);
  }
  for (const blocked of [
    'task_create',
    'memory_save',
    'memory_delete',
    'drive_save',
    'drive_trash',
    'backup_restore',
    'gmail_draft',
    'gmail_send',
    'github_commit',
    'github_merge',
    'github_dispatch',
    'emergency_stop',
    'emergency_resume',
    'connector_set',
    'connector_remove',
    'provider_set',
    'approval_decide',
  ]) {
    assert.equal(isReadOnlyTool(blocked), false, `${blocked} must be blocked`);
  }
});

test('MCP adapter filters tools, blocks writes, uses modern headers, falls back to legacy, and redacts tokens', async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      seen.push({ headers: req.headers, body });
      if (req.url === '/legacy' && req.headers['mcp-protocol-version'] === '2026-07-28') {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32022, message: 'Unsupported' } }));
        return;
      }
      if (req.url === '/redirect') {
        res.writeHead(302, { location: 'https://evil.example/steal' });
        res.end();
        return;
      }
      if (req.url === '/leak') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message: `bad token ${req.headers.authorization}` } }));
        return;
      }
      if (body.method === 'tools/list') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            tools: [
              { name: 'status', description: 'Read status' },
              { name: 'github_commit', description: 'Write commit' },
              { name: 'gmail_send', description: 'Send mail' },
            ],
          },
        }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { ok: true, tool: body.params.name } }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const secretToken = 'uaw_dev_test_secret_token_value_123456';

  try {
    const adapter = createProdMcpAdapter({
      url: `http://127.0.0.1:${port}/mcp`,
      token: secretToken,
      allowLoopback: true,
    });
    assert.equal(adapter.status().configured, true);
    assert.equal(JSON.stringify(adapter.status()).includes(secretToken), false);

    const listed = await adapter.listTools();
    assert.deepEqual(listed.tools.map((t) => t.name), ['status']);
    assert.equal(listed.filtered_out_count, 2);
    assert.equal(seen[0].headers['mcp-protocol-version'], '2026-07-28');
    assert.equal(seen[0].headers['mcp-method'], 'tools/list');

    const called = await adapter.callReadOnlyTool('status', {});
    assert.deepEqual(called, { ok: true, tool: 'status' });
    assert.equal(seen[1].headers['mcp-name'], 'status');

    await assert.rejects(
      () => adapter.callReadOnlyTool('github_commit', { repo: 'a/b' }),
      (err) => err instanceof AdapterError && err.status === 403,
    );

    const legacyAdapter = createProdMcpAdapter({
      url: `http://127.0.0.1:${port}/legacy`,
      token: secretToken,
      allowLoopback: true,
    });
    const legacyCall = await legacyAdapter.callReadOnlyTool('status', {});
    assert.deepEqual(legacyCall, { ok: true, tool: 'status' });

    const redirectAdapter = createProdMcpAdapter({
      url: `http://127.0.0.1:${port}/redirect`,
      token: secretToken,
      allowLoopback: true,
    });
    await assert.rejects(() => redirectAdapter.listTools(), (e) => e.code === 'mcp_redirect_blocked');

    const leakAdapter = createProdMcpAdapter({
      url: `http://127.0.0.1:${port}/leak`,
      token: secretToken,
      allowLoopback: true,
    });
    await assert.rejects(
      () => leakAdapter.listTools(),
      (e) => e instanceof AdapterError && !e.message.includes(secretToken) && e.message.includes('[redacted]'),
    );
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('local intelligence utilities compute deterministically without eval', () => {
  assert.equal(safeEvalMath('(12 + 8) * 3^2').value, 180);
  assert.equal(safeEvalMath('-5 + 2 * 3').value, 1);
  assert.equal(safeEvalMath('10 / 0').ok, false);
  assert.equal(safeEvalMath('process.exit(1)').ok, false);

  assert.equal(runLocalIntel('25% of 400').answer, '100');
  assert.equal(runLocalIntel('400 ka 25%').answer, '100');
  assert.equal(runLocalIntel('2 GB to MB').answer, '2048 MB');
  assert.equal(runLocalIntel('37 C to F').answer, '98.6 F');
  assert.equal(runLocalIntel('-300 C to K').ok, false);
  assert.equal(runLocalIntel('gcd(24, 36)').answer, '12');
  assert.equal(runLocalIntel('lcm(12, 18)').answer, '36');
  assert.deepEqual(factorize(360), [2, 2, 2, 3, 3, 5]);
  assert.equal(runLocalIntel('factor 97').answer, '97 is prime.');
  assert.match(runLocalIntel('word count: one two three').answer, /Words: 3/);
  assert.equal(runLocalIntel('unicode bold: Hi').answer, '𝐇𝐢');

  assert.equal(validateCron('1,,2 * * * *').valid, false);
  assert.equal(validateCron('*/5/2 * * * *').valid, false);
  assert.equal(validateCron('*/0 * * * *').valid, false);
  assert.equal(validateCron('5-2 * * * *').valid, false);
  assert.equal(validateCron('60 * * * *').valid, false);
  const runs = nextCronRuns('23 */3 * * *', 2, Date.parse('2026-12-23T18:00:00Z'));
  assert.deepEqual(runs.next_utc, ['2026-12-23T18:23:00.000Z', '2026-12-23T21:23:00.000Z']);
});
