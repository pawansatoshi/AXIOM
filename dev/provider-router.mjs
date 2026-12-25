// Zero-cost, privacy-aware multi-provider failover router.
// Never routes confidential tasks to public-only providers, never falls back to paid tiers,
// and never exposes or logs any API key values.

export const PROVIDER_CATALOG = Object.freeze([
  {
    id: 'local-deterministic',
    label: 'Local Deterministic Engine',
    privacy: 'confidential',
    cost: 'free',
    daily_requests: Number.MAX_SAFE_INTEGER,
    env_key: null,
    priority: 0,
    capabilities: ['deterministic', 'math', 'science', 'cron', 'text'],
  },
  {
    id: 'cloudflare',
    label: 'Cloudflare Workers AI (Free)',
    privacy: 'confidential',
    cost: 'free',
    daily_requests: 500,
    env_key: 'CLOUDFLARE_AI_BOUND',
    priority: 1,
    capabilities: ['chat', 'reasoning', 'coding'],
  },
  {
    id: 'gemini',
    label: 'Google Gemini API (Free Tier)',
    privacy: 'confidential',
    cost: 'free',
    daily_requests: 250,
    env_key: 'GEMINI_API_KEY',
    priority: 2,
    capabilities: ['chat', 'reasoning', 'coding', 'research'],
  },
  {
    id: 'groq',
    label: 'Groq Free Tier',
    privacy: 'public',
    cost: 'free',
    daily_requests: 1000,
    env_key: 'GROQ_API_KEY',
    priority: 3,
    capabilities: ['chat', 'coding'],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter Free Models',
    privacy: 'public',
    cost: 'free',
    daily_requests: 200,
    env_key: 'OPENROUTER_API_KEY',
    priority: 4,
    capabilities: ['chat', 'research'],
  },
]);

export function providerStatuses(env = process.env, usage = {}) {
  const nowMs = Date.now();
  return PROVIDER_CATALOG.map((p) => {
    const configured = p.id === 'local-deterministic' ? true : Boolean(env[p.env_key]);
    const u = usage[p.id] || { requests: 0, cooldown_until: 0 };
    const remaining = p.id === 'local-deterministic' ? null : Math.max(0, p.daily_requests - (u.requests || 0));
    const inCooldown = (u.cooldown_until || 0) > nowMs;
    return {
      id: p.id,
      label: p.label,
      privacy: p.privacy,
      cost: p.cost,
      configured,
      requests_today: u.requests || 0,
      daily_cap: p.id === 'local-deterministic' ? null : p.daily_requests,
      remaining,
      in_cooldown: inCooldown,
      cooldown_until: inCooldown ? new Date(u.cooldown_until).toISOString() : null,
      capabilities: [...p.capabilities],
      available: configured && !inCooldown && (remaining === null || remaining > 0),
    };
  });
}

export function selectProvider({
  taskKind = 'chat',
  privacy = 'confidential',
  preferProvider = null,
  env = process.env,
  usage = {},
  nowMs = Date.now(),
} = {}) {
  const wantsConfidential = privacy !== 'public';
  const eligible = PROVIDER_CATALOG.filter((p) => {
    if (p.cost !== 'free') return false;
    if (wantsConfidential && p.privacy !== 'confidential') return false;
    if (taskKind !== 'deterministic' && p.id === 'local-deterministic') return false;
    if (!p.capabilities.includes(taskKind) && taskKind !== 'chat') return false;
    return true;
  });

  eligible.sort((a, b) => {
    if (preferProvider && a.id === preferProvider) return -1;
    if (preferProvider && b.id === preferProvider) return 1;
    return a.priority - b.priority;
  });

  const skipped = [];
  let earliestResume = null;
  for (const p of eligible) {
    const configured = p.id === 'local-deterministic' ? true : Boolean(env[p.env_key]);
    if (!configured) {
      skipped.push({ id: p.id, reason: 'not_configured' });
      continue;
    }
    const u = usage[p.id] || { requests: 0, cooldown_until: 0 };
    if ((u.cooldown_until || 0) > nowMs) {
      skipped.push({ id: p.id, reason: 'cooldown' });
      earliestResume = earliestResume === null ? u.cooldown_until : Math.min(earliestResume, u.cooldown_until);
      continue;
    }
    if (p.id !== 'local-deterministic' && (u.requests || 0) >= p.daily_requests) {
      const nextMidnight = new Date(Date.UTC(
        new Date(nowMs).getUTCFullYear(),
        new Date(nowMs).getUTCMonth(),
        new Date(nowMs).getUTCDate() + 1,
      )).getTime();
      skipped.push({ id: p.id, reason: 'daily_cap_reached' });
      earliestResume = earliestResume === null ? nextMidnight : Math.min(earliestResume, nextMidnight);
      continue;
    }
    return {
      action: 'route',
      provider: p.id,
      privacy: p.privacy,
      zero_cost_enforced: true,
      skipped,
    };
  }

  return {
    action: 'checkpoint_and_pause',
    provider: null,
    zero_cost_enforced: true,
    reason: 'No eligible free provider available without exceeding quota or privacy policy.',
    resume_at: earliestResume ? new Date(earliestResume).toISOString() : null,
    skipped,
  };
}
