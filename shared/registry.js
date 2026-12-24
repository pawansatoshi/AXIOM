// One definition per tool. MCP, REST, OpenAPI, the function-calling adapters and the engine's own
// permission checks are all generated from this list.
//   scope     what the caller's role must include
//   approval  the owner must approve each call made by anyone else
//   write     changes something (blocked during an emergency stop)
//   owner     only the owner may call it
//   needs     the permission the owner must have given this repository
const str = (description, extra) => ({ type: 'string', description, ...extra });
const int = (description, minimum, maximum) => ({ type: 'integer', description, minimum, maximum });
const bool = (description) => ({ type: 'boolean', description });
const obj = (description) => ({ type: 'object', description });
const list = (description, items, maxItems) => ({ type: 'array', description, items, maxItems });
const ID = { minLength: 1, maxLength: 100, pattern: '^[A-Za-z0-9_-]+$' };
const REPO = str('Repository as owner/name', { maxLength: 140, pattern: '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' });
const PROJECT = str('Project id. Leave out for the shared workspace.', { maxLength: 60, pattern: '^[a-z0-9-]+$' });
const FOLDER = str('Workspace folder', { enum: ['datasets', 'research', 'reports', 'projects', 'archive', 'backups', 'logs', 'checkpoints', 'memory', 'state'] });
const WRITABLE = str('Workspace folder', { enum: ['datasets', 'research', 'reports', 'projects'] });
const BRANCH = str('Branch name', { minLength: 1, maxLength: 200, pattern: '^[A-Za-z0-9_][A-Za-z0-9_./-]*$' });
const PATH = str('File path in the repository', { minLength: 1, maxLength: 400 });
const LEASE = str('Lease token returned by task_claim', { maxLength: 100 });
const t = (name, description, scope, properties, required, flags) => ({ name, description, scope, properties: properties || {}, required: required || [], ...flags });
const PERMISSIONS = { can_code: bool('The background AI may use the permissions below by itself'), can_branch: bool('Create branches and commit to them. Never to the default branch.'),
  can_pr: bool('Open and review pull requests. Merging also needs the owner\'s approval each time.'), can_deploy: bool('Start workflows such as deployments, with the owner\'s approval each time'),
  public_ai: bool('Let prompts marked public in this project go to free AI providers that may keep or train on them. Off: every prompt stays with approved no-training providers.'),
  backup: bool('Back up the repository to Drive every day'), hidden: bool('Remove it from the workspace. No agent can use it, and the import leaves it out.') };
const PRIVACY = str('public allows every free provider, including those that may train on prompts. Default confidential: only approved no-training providers. In a project the owner must also have allowed public prompts.', { enum: ['confidential', 'public'] });
const W = { write: true };
const A = { write: true, approval: true };
const O = { write: true, owner: true };
// Tools of a connected service. The scope is never part of a role: the owner grants it to each app.
const YT = { service: 'youtube' };
const GM = { service: 'gmail' };
const DATE = { pattern: '^\\d{4}-\\d\\d-\\d\\d$' };
const PERIOD = { days: int('Length of the period in days', 1, 3650), start: str('First day as YYYY-MM-DD, instead of days', DATE), end: str('Last day as YYYY-MM-DD. Default today.', DATE) };
const VIDEO = str('Only this video id', { pattern: '^[A-Za-z0-9_-]{11}$' });
const MAIL = { maxLength: 200, pattern: '^[^\\s@,;<>"]+@[^\\s@,;<>"]+$' };

export const FOLLOW_UP_KINDS = ['ai_agent', 'ai_team', 'ai_prompt', 'project_memory', 'repo_backup', 'state_backup', 'cloud_monitor', 'daily_report', 'http_check', 'repo_sync', 'self_test', 'external'];

export const TOOLS = [
  // Workspace
  t('status', 'Current health of the workspace: engine, scheduler heartbeat, task counts, quotas, connections and pending approvals.', 'read'),
  t('search', 'Search shared memory, tasks, projects and workspace files. Returns ids for use with fetch.', 'read', { query: str('Words to look for', { minLength: 1, maxLength: 200 }) }, ['query']),
  t('fetch', 'Fetch one search result in full by its id.', 'read', { id: str('An id returned by search', { maxLength: 300 }) }, ['id']),
  t('capabilities', 'What this workspace can do right now: connected services, enabled AI providers and task kinds.', 'read'),
  t('log_read', 'Read the execution and audit log of one day, newest first.', 'read', { day: str('UTC day as YYYY-MM-DD. Default today.', { pattern: '^\\d{4}-\\d\\d-\\d\\d$' }), limit: int('Entries to return', 1, 500) }),
  t('emergency_stop', 'Stop all autonomous work at once. Running tasks halt at their next step. Anyone authorized may stop; only the owner may resume.', 'tasks', { reason: str('Why', { maxLength: 300 }) }),
  t('emergency_resume', 'Lift the emergency stop.', 'admin', {}, [], { owner: true }),

  // Projects
  t('project_list', 'List projects with their repository, instructions and permissions.', 'read', { query: str('Only projects whose name, repository or description contains this', { maxLength: 100 }) }),
  t('project_save', 'Create or update a project. New projects are read-only until the owner allows more.', 'admin', {
    id: str('Short id', { maxLength: 60, pattern: '^[a-z0-9-]+$', minLength: 1 }), name: str('Display name', { maxLength: 100 }), repo: REPO,
    instructions: str('Rules every agent must follow in this project', { maxLength: 8000 }),
    ...PERMISSIONS }, ['id'], O),
  t('project_bulk', 'Change permissions, backup or visibility of many projects at once.', 'admin', { ids: list('Project ids', { type: 'string', maxLength: 60 }, 1000), ...PERMISSIONS }, ['ids'], O),
  t('github_sync', 'Import every repository the owner granted to the GitHub App, read-only, and update renamed or removed ones. Also runs every hour.', 'tasks', {}, [], W),

  // Tasks, checkpoints, handover
  t('task_create', 'Queue background work. It runs in Google Apps Script even when every client is offline. Use kind "external" for work that another connected agent will claim.', 'tasks', {
    kind: str('Kind of work', { enum: FOLLOW_UP_KINDS }), title: str('Short title', { minLength: 1, maxLength: 200 }),
    input: obj('Input for the kind. ai_agent, ai_team and ai_prompt: {prompt}. ai_team plans the goal, uses only the specialists it needs and checks the result independently. ai_prompt also takes privacy: "public" or "confidential" (default). ai_agent and ai_team are always confidential. max_tokens for ai_prompt is 1500 unless set, at most 4000. repo_backup: {repo}. http_check: {url}. self_test: {repo} or nothing. external: anything.'),
    project: PROJECT, priority: int('Higher runs first', -10, 10), idempotency_key: str('The same key never creates a second task', { maxLength: 200 }),
    delay_seconds: int('Wait before the first run', 0, 2592000), max_attempts: int('Attempts before it fails', 1, 10) }, ['kind', 'title'], W),
  t('task_list', 'List tasks, newest first.', 'read', { status: str('Only this status', { enum: ['queued', 'running', 'paused', 'waiting_approval', 'done', 'failed', 'cancelled'] }), project: PROJECT, limit: int('How many', 1, 200) }),
  t('task_get', 'Read one task with its checkpoints, so that you can continue the work of another agent.', 'read', { id: str('Task id', ID) }, ['id']),
  t('task_claim', 'Claim a queued external task, or a specific task that was handed over. Returns a lease and the latest checkpoint. Save checkpoints before the lease ends.', 'tasks', { id: str('A specific task. Leave out for the next one.', ID), project: PROJECT, lease_seconds: int('Lease length', 60, 3600) }, [], W),
  t('task_checkpoint', 'Save progress to Drive and extend the lease. State must hold everything the next agent needs.', 'tasks', { id: str('Task id', ID), lease: LEASE, summary: str('What is done and what is next', { minLength: 1, maxLength: 4000 }), state: obj('Machine-readable state') }, ['id', 'lease', 'summary'], W),
  t('task_handover', 'Release a claimed task so that another agent can continue from the last checkpoint.', 'tasks', { id: str('Task id', ID), lease: LEASE, note: str('Message for the next agent', { maxLength: 2000 }) }, ['id', 'lease'], W),
  t('task_finish', 'Finish a claimed task.', 'tasks', { id: str('Task id', ID), lease: LEASE, ok: bool('Whether it succeeded'), result: str('Result or error', { maxLength: 20000 }) }, ['id', 'lease', 'ok'], W),
  t('task_cancel', 'Cancel a task that has not finished.', 'tasks', { id: str('Task id', ID) }, ['id'], W),
  t('task_retry', 'Queue a failed or cancelled task again from its last checkpoint.', 'tasks', { id: str('Task id', ID) }, ['id'], W),
  t('schedule_list', 'List recurring work.', 'read'),
  t('schedule_save', 'Create or change recurring work.', 'tasks', { id: str('Schedule id', { ...ID, maxLength: 60 }), kind: str('Kind of work', { enum: FOLLOW_UP_KINDS }), title: str('Title of each run', { maxLength: 200 }), input: obj('Input for each run'), project: PROJECT, every_minutes: int('Interval', 5, 43200), enabled: bool('On or off') }, ['id'], A),

  // Memory and files in Drive
  t('memory_save', 'Save a fact, decision or context to shared memory in Google Drive. All authorized agents can read it.', 'memory', { project: PROJECT, key: str('Short key', { minLength: 1, maxLength: 120 }), value: str('Text', { minLength: 1, maxLength: 20000 }), version: int('Fail unless this is the current version, to avoid overwriting another agent', 0, 1e9) }, ['key', 'value'], W),
  t('memory_read', 'Read shared memory: one key, or all keys of a project.', 'read', { project: PROJECT, key: str('Key', { maxLength: 120 }) }),
  t('memory_delete', 'Delete a key from shared memory.', 'memory', { project: PROJECT, key: str('Key', { minLength: 1, maxLength: 120 }) }, ['key'], A),
  t('drive_list', 'List files in a workspace folder in Google Drive.', 'google:read', { folder: FOLDER, name: str('Only names containing this', { maxLength: 100 }), limit: int('How many', 1, 200) }, ['folder']),
  t('drive_read', 'Read a text file from the workspace in Google Drive.', 'google:read', { id: str('File id', ID), max_chars: int('Limit', 100, 200000) }, ['id']),
  t('drive_save', 'Save a text file (dataset, research, report) to the workspace in Google Drive. Pass id to replace a file.', 'google:write', { folder: WRITABLE, name: str('File name', { minLength: 1, maxLength: 200 }), content: str('Text content', { maxLength: 900000 }), type: str('MIME type. Default text/plain.', { maxLength: 100 }), id: str('Existing file to replace', ID) }, ['folder', 'name', 'content'], W),
  t('drive_trash', 'Move a workspace file to the Drive trash.', 'google:write', { id: str('File id', ID) }, ['id'], A),
  t('doc_create', 'Create a Google Doc, Sheet or Slides file in the workspace, or replace the content of one with id.', 'google:write', { kind: str('What to create', { enum: ['document', 'spreadsheet', 'presentation'] }), name: str('Title', { minLength: 1, maxLength: 200 }),
    content: str('Text or HTML for a document, CSV for a spreadsheet. For a presentation, slides separated by a line with ---, each with its title on the first line and one point on each further line.', { maxLength: 500000 }), folder: WRITABLE, id: str('Existing file of the same kind to replace', ID) }, ['kind', 'name', 'content'], W),

  // Backups
  t('backup_list', 'List backups in Google Drive.', 'read'),
  t('backup_verify', 'Download a backup and check it against its recorded SHA-256.', 'google:read', { id: str('Backup id', ID) }, ['id']),
  t('backup_restore', 'Restore a backup. A state backup replaces tasks, schedules, projects and memory after saving a safety copy. A repository backup is restored to a new branch, never over an existing one.', 'admin', { id: str('Backup id', ID) }, ['id'], O),

  t('workspace_export', 'Everything needed to continue without this engine: tasks, schedules, projects and memory, or the given chats. It holds no credentials.', 'admin', { chats: list('Chat ids. Then only these chats are returned.', { type: 'string', maxLength: 100, pattern: '^[A-Za-z0-9_-]+$' }, 20) }, [], { owner: true }),

  // Google Cloud and optional Workspace services
  t('cloud_overview', 'Google Cloud projects, enabled services and billing status. Read-only.', 'google:read', { project_id: str('Cloud project id', { maxLength: 60, pattern: '^[a-z0-9:.-]+$' }) }),
  t('calendar_list', 'Upcoming events in the owner\'s main calendar.', 'google:read', { days: int('Days ahead', 1, 60) }),
  t('calendar_create', 'Create an event in the owner\'s main calendar.', 'google:write', { title: str('Title', { minLength: 1, maxLength: 300 }), start: str('RFC 3339 start', { maxLength: 40 }), end: str('RFC 3339 end', { maxLength: 40 }), description: str('Details', { maxLength: 5000 }) }, ['title', 'start', 'end'], A),
  t('tasks_list', 'Open items in the owner\'s default Google Tasks list.', 'google:read'),
  t('contacts_search', 'Search the owner\'s Google Contacts.', 'google:read', { query: str('Name or address', { minLength: 1, maxLength: 100 }) }, ['query']),

  // Connected services. The gateway runs these itself, also when the engine is not installed.
  t('connection_status', 'Which outside services (YouTube, Gmail) are connected, and which of them you may use. With check it makes a real test request to each.', 'read', { check: bool('Test each connection now') }),
  t('youtube_overview', 'The owner\'s YouTube channel: subscribers, lifetime views, totals of a period, and views of the latest uploads.', 'youtube:read', PERIOD, [], YT),
  t('youtube_audience', 'Real audience data of the channel or one video from YouTube Analytics: countries, age, gender and devices. Default: the last 90 days.', 'youtube:read', { ...PERIOD, video: VIDEO, limit: int('Countries to return', 1, 200) }, [], YT),
  t('youtube_videos', 'Performance of the channel\'s videos in a period, best first.', 'youtube:read', { ...PERIOD, sort: str('Order. Default views.', { enum: ['views', 'estimatedMinutesWatched', 'subscribersGained'] }), limit: int('Videos to return', 1, 50) }, [], YT),
  t('youtube_report', 'Any YouTube Analytics channel report, for questions the other tools do not answer. Uses the metric and dimension names of the YouTube Analytics API.', 'youtube:read', { ...PERIOD,
    metrics: str('Comma-separated, for example views,estimatedMinutesWatched', { minLength: 1, maxLength: 400, pattern: '^[A-Za-z,]+$' }), dimensions: str('Comma-separated, for example day or insightTrafficSourceType', { maxLength: 200, pattern: '^[A-Za-z,]+$' }),
    filters: str('For example country==IN;video==ID', { maxLength: 500, pattern: '^[A-Za-z0-9_=;,-]+$' }), sort: str('For example -views', { maxLength: 200, pattern: '^[A-Za-z,-]+$' }), limit: int('Rows', 1, 200) }, ['metrics'], YT),
  t('youtube_media_kit', 'A media kit for sponsors with real channel, audience and video numbers, as data and as Markdown ready to share.', 'youtube:read', PERIOD, [], YT),
  t('gmail_search', 'Search the owner\'s Gmail and return conversations with sender, subject and snippet.', 'gmail:read', { query: str('Gmail search', { minLength: 1, maxLength: 300 }), limit: int('How many', 1, 20) }, ['query'], GM),
  t('gmail_read', 'Read one Gmail conversation in full.', 'gmail:read', { thread_id: str('Conversation id from gmail_search', ID) }, ['thread_id'], GM),
  t('gmail_draft', 'Write a draft in the owner\'s Gmail. With thread_id it answers that conversation, and recipient and subject are filled in. Never sends.', 'gmail:draft', { thread_id: str('Conversation to answer', ID), to: str('Recipient', MAIL), cc: str('Copy to', MAIL), subject: str('Subject', { minLength: 1, maxLength: 300, pattern: '^[^\\r\\n]*$' }), body: str('Plain text', { minLength: 1, maxLength: 50000 }) }, ['body'], { ...GM, write: true }),
  t('gmail_send', 'Ask to send a Gmail draft. The owner sees the exact email and decides. Call again with the same draft to learn the decision.', 'gmail:draft', { draft_id: str('Draft id from gmail_draft', ID) }, ['draft_id'], { ...GM, ...A }),

  // GitHub, through the owner's GitHub App
  t('github_repos', 'Repositories the owner granted to the workspace GitHub App.', 'repo:read'),
  t('github_tree', 'List files of a repository.', 'repo:read', { repo: REPO, ref: BRANCH, path: str('Only paths starting with this', { maxLength: 400 }) }, ['repo']),
  t('github_read', 'Read a file of a repository.', 'repo:read', { repo: REPO, path: PATH, ref: BRANCH }, ['repo', 'path']),
  t('github_search', 'Search code in one repository.', 'repo:read', { repo: REPO, query: str('Search terms', { minLength: 1, maxLength: 200 }) }, ['repo', 'query']),
  t('github_commit', 'Commit files to a branch in one commit. Creates the branch from the default branch if needed. Refuses the default branch: open a pull request instead.', 'repo:write', { repo: REPO, branch: BRANCH, message: str('Commit message', { minLength: 1, maxLength: 2000 }), files: list('Files to write or delete', { type: 'object', properties: { path: PATH, content: str('New content', { maxLength: 400000 }), delete: bool('Delete this file') }, required: ['path'], additionalProperties: false }, 50) }, ['repo', 'branch', 'message', 'files'], { ...W, needs: 'can_branch' }),
  t('github_pr_open', 'Open a pull request.', 'repo:write', { repo: REPO, head: BRANCH, base: BRANCH, title: str('Title', { minLength: 1, maxLength: 250 }), body: str('Description', { maxLength: 30000 }), draft: bool('Open as draft') }, ['repo', 'head', 'title'], { ...W, needs: 'can_pr' }),
  t('github_prs', 'List open pull requests, or read one with its changes and checks.', 'repo:read', { repo: REPO, number: int('Pull request number', 1, 1e9) }, ['repo']),
  t('github_review', 'Leave a review comment on a pull request.', 'repo:write', { repo: REPO, number: int('Pull request number', 1, 1e9), body: str('Review', { minLength: 1, maxLength: 30000 }) }, ['repo', 'number', 'body'], { ...A, needs: 'can_pr' }),
  t('github_merge', 'Merge a pull request whose checks have passed.', 'repo:write', { repo: REPO, number: int('Pull request number', 1, 1e9), sha: str('Head commit that was reviewed', { pattern: '^[0-9a-f]{40}$' }) }, ['repo', 'number', 'sha'], { ...A, needs: 'can_pr' }),
  t('github_runs', 'Recent GitHub Actions runs, or the failed jobs and log tail of one run.', 'repo:read', { repo: REPO, run_id: int('Run id', 1, 1e15) }, ['repo']),
  t('github_dispatch', 'Start a GitHub Actions workflow, for example a deployment.', 'repo:write', { repo: REPO, workflow: str('Workflow file name', { maxLength: 200, pattern: '^[A-Za-z0-9_.-]+$' }), ref: BRANCH, inputs: obj('Workflow inputs') }, ['repo', 'workflow'], { ...A, needs: 'can_deploy' }),

  // Chat. Only the owner, because a chat can hold anything the owner wrote.
  t('chat_send', 'Write a message in a chat. Calculations, definitions and workspace questions are answered without AI. Everything else uses one AI call, or starts background work for the modes research, code and team.', 'admin', {
    chat: str('Chat id. Leave out to start a new chat.', ID), text: str('Message', { minLength: 1, maxLength: 20000 }), key: str('Id of this message. The same key is never stored twice.', ID),
    mode: str('quick answers now. The others work in the background.', { enum: ['quick', 'research', 'code', 'team'] }), project: PROJECT, tier: str('small is faster and saves quota, large reasons better', { enum: ['small', 'large'] }), privacy: PRIVACY,
    ai: bool('Ask a model even when an answer without AI exists') }, ['text'], O),
  t('chat_list', 'Chats, newest first.', 'admin', { query: str('Only chats that contain these words', { maxLength: 200 }), project: PROJECT }, [], { owner: true }),
  t('chat_read', 'Read a chat, with the progress and results of the work it started.', 'admin', { id: str('Chat id', ID) }, ['id'], { owner: true }),
  t('chat_save', 'Rename or pin a chat, or move it to a project.', 'admin', { id: str('Chat id', ID), title: str('Title', { minLength: 1, maxLength: 120 }), pinned: bool('Keep it at the top'), project: PROJECT }, ['id'], O),
  t('chat_delete', 'Move a chat to the bin of Google Drive, where it stays for 30 days.', 'admin', { id: str('Chat id', ID) }, ['id'], O),
  t('research_find', 'Find open reference texts and scientific papers without AI: Wikipedia, Crossref or arXiv. Returns sources with links and licences.', 'read', {
    query: str('What to look for', { minLength: 1, maxLength: 300 }), source: str('Default wikipedia', { enum: ['wikipedia', 'crossref', 'arxiv'] }), language: str('Language of Wikipedia. Default en.', { pattern: '^(en|hi|bn|ta|te|mr|gu|kn|ml|pa|ur)$' }), limit: int('How many', 1, 10) }, ['query']),

  // AI providers, approvals, connections
  t('ai_ask', 'Ask a model through the free-quota router. Falls back between free providers and never to a paid one.', 'ai', { prompt: str('Prompt', { minLength: 1, maxLength: 60000 }), tier: str('small is cheaper, large reasons better', { enum: ['small', 'large'] }), privacy: PRIVACY, project: PROJECT }, ['prompt'], W),
  t('provider_list', 'AI providers with verified free limits, usage today and reset times.', 'read'),
  t('provider_set', 'Turn a provider on or off, or lower its daily caps. A provider with a key works only after the owner confirms that its account has no billing.', 'admin', { id: str('Provider', { enum: ['cloudflare', 'gemini', 'groq', 'openrouter', 'freellmapi', 'omniroute', 'custom'] }), enabled: bool('On or off'), no_billing_confirmed: bool('The owner confirms that this key belongs to an account without billing'), private_work: bool('The owner allows private work on this provider. Possible only where its terms rule out training, or for an own endpoint'), daily_requests: int('Daily request cap', 0, 100000) }, ['id'], O),
  t('approval_list', 'Actions waiting for the owner.', 'read', { all: bool('Include decided ones') }),
  t('approval_decide', 'Approve or deny a waiting action.', 'admin', { id: str('Approval id', ID), approve: bool('true to approve') }, ['id', 'approve'], { owner: true, write: true }),
  t('notify', 'Send the owner a Telegram message.', 'tasks', { text: str('Message', { minLength: 1, maxLength: 3500 }) }, ['text'], W),
  t('connector_set', 'Store a credential for a connected service in the engine.', 'admin', { name: str('Connector', { enum: ['github_app', 'telegram', 'gemini', 'groq', 'openrouter', 'freellmapi', 'omniroute', 'custom'] }), value: obj('Credential fields') }, ['name', 'value'], O),
  t('connector_remove', 'Forget a stored credential.', 'admin', { name: str('Connector', { enum: ['github_app', 'telegram', 'gemini', 'groq', 'openrouter', 'freellmapi', 'omniroute', 'custom'] }) }, ['name'], O),
];

export const ROLES = {
  owner: ['read', 'tasks', 'memory', 'repo:read', 'repo:write', 'google:read', 'google:write', 'ai', 'admin'],
  agent: ['read', 'tasks', 'memory', 'repo:read', 'repo:write', 'google:read', 'google:write', 'ai'],
  ci: ['read', 'tasks', 'memory'],
  reader: ['read'],
};
/** What the owner can give one app on top of its role. */
export const GRANTS = {
  'youtube:read': 'YouTube: see channel and audience numbers',
  'gmail:read': 'Gmail: search and read your mail',
  'gmail:draft': 'Gmail: write drafts, and ask you before sending',
};
export function allowed(role, tool, grants) {
  if (role === 'owner') return true;
  if (tool.owner) return false;
  if (!tool.service) return (ROLES[role] || []).includes(tool.scope);
  return (role === 'agent' || (role === 'reader' && !tool.write)) && (grants || []).includes(tool.scope);
}

/** Validates arguments against the JSON Schema subset used above. Returns a message, or null when valid. */
export function check(schema, v, path) {
  path = path || 'arguments';
  if (schema.type === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return path + ' must be an object';
    for (const k of schema.required || []) if (v[k] === undefined) return path + ' is missing "' + k + '"';
    if (schema.properties) for (const k of Object.keys(v)) {
      if (!Object.prototype.hasOwnProperty.call(schema.properties, k)) { if (schema.additionalProperties === false) return path + ' has unknown field "' + k.slice(0, 40) + '"'; continue; }
      const e = v[k] === undefined ? null : check(schema.properties[k], v[k], path + '.' + k);
      if (e) return e;
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(v)) return path + ' must be an array';
    if (v.length > (schema.maxItems || 100)) return path + ' has too many items';
    for (let i = 0; i < v.length; i++) { const e = check(schema.items, v[i], path + '[' + i + ']'); if (e) return e; }
  } else if (schema.type === 'string') {
    if (typeof v !== 'string') return path + ' must be a string';
    if (v.length < (schema.minLength || 0)) return path + ' is too short';
    if (v.length > (schema.maxLength || 20000)) return path + ' is too long';
    if (schema.pattern && !new RegExp(schema.pattern).test(v)) return path + ' has an invalid format';
  } else if (schema.type === 'integer') {
    if (!Number.isSafeInteger(v)) return path + ' must be a whole number';
    if (v < schema.minimum || v > schema.maximum) return path + ' is out of range';
  } else if (schema.type === 'boolean' && typeof v !== 'boolean') return path + ' must be true or false';
  return schema.enum && !schema.enum.includes(v) ? path + ' must be one of ' + schema.enum.join(', ') : null;
}
export const inputSchema = (tool) => ({ type: 'object', properties: tool.properties, required: tool.required, additionalProperties: false });
