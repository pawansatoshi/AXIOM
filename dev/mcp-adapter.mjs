// Isolated, read-only MCP client adapter for inspecting an existing AXIOM production
// gateway without exposing credentials or allowing mutating/administrative operations.

export const DEFAULT_PROD_MCP_URL = 'https://uaiw.pawansatoshi.workers.dev/mcp';
export const MCP_MODERN_VERSION = '2026-07-28';
export const MCP_LEGACY_VERSION = '2025-11-25';

// Strict read-only allowlist derived from shared/registry.js.
// Write, approval, secret, backup restore, GitHub mutation, send, and emergency tools
// are intentionally excluded and cannot be called through this development adapter.
export const DEV_MCP_READONLY_TOOLS = Object.freeze([
  'status',
  'search',
  'fetch',
  'capabilities',
  'log_read',
  'project_list',
  'task_list',
  'task_get',
  'schedule_list',
  'memory_read',
  'drive_list',
  'drive_read',
  'backup_list',
  'cloud_overview',
  'calendar_list',
  'tasks_list',
  'contacts_search',
  'connection_status',
  'youtube_overview',
  'youtube_audience',
  'youtube_videos',
  'youtube_report',
  'youtube_media_kit',
  'gmail_search',
  'gmail_read',
  'github_repos',
  'github_tree',
  'github_read',
  'github_search',
  'github_prs',
  'github_runs',
  'provider_list',
  'approval_list',
]);

const READONLY_SET = new Set(DEV_MCP_READONLY_TOOLS);
const MAX_RESPONSE_BYTES = 512_000;

export class AdapterError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function isPrivateOrLocalIp(host) {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h === '0.0.0.0') return true;
  if (/^127\./.test(h)) return true;
  if (/^10\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  const m172 = /^172\.(\d{1,3})\./.exec(h);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  if (/^(fc|fd|fe80)/i.test(h)) return true;
  return false;
}

export function validateMcpEndpoint(rawUrl, options = {}) {
  const allowLoopback = Boolean(options.allowLoopback);
  let url;
  try {
    url = new URL(rawUrl || DEFAULT_PROD_MCP_URL);
  } catch {
    throw new AdapterError(400, 'invalid_endpoint', 'Invalid MCP endpoint URL');
  }
  if (url.username || url.password || url.hash) {
    throw new AdapterError(400, 'invalid_endpoint', 'MCP endpoint URL must not include credentials or fragments');
  }
  const host = url.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  if (allowLoopback && isLoopback && (url.protocol === 'http:' || url.protocol === 'https:')) {
    return url.toString();
  }
  if (url.protocol !== 'https:') {
    throw new AdapterError(400, 'insecure_endpoint', 'Production MCP endpoint must use https://');
  }
  if (isPrivateOrLocalIp(host) || /(^|\.)(local|internal|lan|home|arpa)$/i.test(host)) {
    throw new AdapterError(400, 'blocked_endpoint', 'Private or local network endpoints are not allowed');
  }
  return url.toString();
}

export function isReadOnlyTool(name) {
  return typeof name === 'string' && READONLY_SET.has(name);
}

function encodeMcpNameHeader(name) {
  if (/^[\x20-\x7e]+$/.test(name) && !name.startsWith('=?')) return name;
  return `=?base64?${Buffer.from(name, 'utf8').toString('base64')}?=`;
}

function sanitizeMessage(msg, token) {
  const text = String(msg || 'Request failed').slice(0, 300);
  return token ? text.split(token).join('[redacted]') : text;
}

export function createProdMcpAdapter(config = {}) {
  const rawEndpoint = config.url ?? process.env.AXIOM_PROD_MCP_URL ?? DEFAULT_PROD_MCP_URL;
  const token = (config.token ?? process.env.AXIOM_PROD_MCP_TOKEN ?? '').trim();
  const allowLoopback = Boolean(config.allowLoopback);
  const timeoutMs = Math.min(30_000, Math.max(1_000, Number(config.timeoutMs) || 12_000));
  const fetchImpl = config.fetchImpl || globalThis.fetch;

  let endpoint = DEFAULT_PROD_MCP_URL;
  let endpointError = null;
  try {
    endpoint = validateMcpEndpoint(rawEndpoint, { allowLoopback });
  } catch (err) {
    endpointError = err instanceof Error ? err.message : 'Invalid MCP endpoint';
    endpoint = '';
  }

  function status() {
    const configured = Boolean(token) && !endpointError;
    return {
      configured,
      mode: configured ? 'read-only-remote' : 'standalone-local',
      endpoint: endpoint || null,
      endpoint_error: endpointError,
      production_writes_blocked: true,
      allowed_tool_count: DEV_MCP_READONLY_TOOLS.length,
      allowed_tools: [...DEV_MCP_READONLY_TOOLS],
      protocol_versions: [MCP_MODERN_VERSION, MCP_LEGACY_VERSION],
      note: configured
        ? 'Connected via scoped credential from environment. Only read-only tools are permitted from dev preview.'
        : 'No scoped production MCP token configured. Running fully standalone on local Miniflare + D1 without touching production.',
    };
  }

  async function rpc(method, params, options = {}) {
    if (endpointError) {
      throw new AdapterError(400, 'invalid_endpoint', endpointError);
    }
    if (!token) {
      throw new AdapterError(424, 'not_connected', 'Production MCP token is not configured in environment');
    }
    const useLegacy = Boolean(options.legacy);
    const id = options.id ?? 1;
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: `Bearer ${token}`,
    };
    let bodyParams = params;
    if (!useLegacy) {
      headers['mcp-protocol-version'] = MCP_MODERN_VERSION;
      headers['mcp-method'] = method;
      if (method === 'tools/call' && params?.name) {
        headers['mcp-name'] = encodeMcpNameHeader(params.name);
      }
      bodyParams = {
        ...(params || {}),
        _meta: {
          ...((params && params._meta) || {}),
          'io.modelcontextprotocol/protocolVersion': MCP_MODERN_VERSION,
        },
      };
    } else {
      headers['mcp-protocol-version'] = MCP_LEGACY_VERSION;
    }

    let res;
    try {
      res = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params: bodyParams }),
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new AdapterError(502, 'mcp_unreachable', sanitizeMessage(err?.message || 'MCP request failed', token));
    }

    if (res.status >= 300 && res.status < 400) {
      throw new AdapterError(502, 'mcp_redirect_blocked', 'Refusing redirect from MCP endpoint');
    }
    const text = await res.text();
    if (text.length > MAX_RESPONSE_BYTES) {
      throw new AdapterError(502, 'mcp_response_too_large', 'MCP response exceeded size limit');
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new AdapterError(res.status >= 400 ? res.status : 502, 'mcp_bad_response', `MCP returned non-JSON HTTP ${res.status}`);
    }

    if (!res.ok && parsed?.error?.code === -32022 && !useLegacy) {
      return rpc(method, params, { ...options, legacy: true });
    }
    if (!res.ok || parsed?.error) {
      const code = res.status === 401 ? 'unauthorized' : res.status === 403 ? 'forbidden' : 'mcp_error';
      const msg = parsed?.error?.message || parsed?.message || `MCP HTTP ${res.status}`;
      throw new AdapterError(res.status >= 400 ? res.status : 502, code, sanitizeMessage(msg, token));
    }
    return parsed.result;
  }

  async function listTools() {
    const result = await rpc('tools/list', {});
    const allTools = Array.isArray(result?.tools) ? result.tools : [];
    const allowed = allTools.filter((t) => t && isReadOnlyTool(t.name));
    return {
      tools: allowed.map((t) => ({
        name: t.name,
        description: String(t.description || '').slice(0, 400),
      })),
      filtered_out_count: allTools.length - allowed.length,
    };
  }

  async function callReadOnlyTool(name, args = {}) {
    if (!isReadOnlyTool(name)) {
      throw new AdapterError(
        403,
        'read_only_adapter',
        `Tool "${String(name).slice(0, 60)}" is blocked by the isolated dev preview read-only policy`,
      );
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      throw new AdapterError(400, 'invalid_arguments', 'Tool arguments must be a JSON object');
    }
    return rpc('tools/call', { name, arguments: args });
  }

  return { status, listTools, callReadOnlyTool };
}
