# AI Autonomous Workspace

Status: the execution engine in `engine/` and the first PARL worker run. See [OPERATIONS.md](OPERATIONS.md) for how to use, resume and recover them. No dashboard, remote MCP gateway or Drive sync yet.

## Mission
A reusable mobile-first control plane for authorized GitHub repositories, Google Cloud, Drive backups, Google Workspace and AI clients. Scheduled jobs must run independently of the owner's phone.

## Architecture
- Authenticated remote MCP gateway, separate client identities and least-privilege tool permissions.
- GitHub App installation for selected or all owner-approved repositories; branch/PR workflow.
- Google user OAuth for Workspace; keyless workload identity for Cloud where supported.
- Scheduled bounded jobs, durable checkpoints, idempotency, audit logs and emergency stop.
- Free-tier-first execution; deny billable provisioning by default. Budgets are alerts, not hard caps. No paid fallback.
- Separate read/write capabilities; approval for destructive operations, external messages and production deployments.

## Implementation gates
1. Inventory permissions and verify free quotas.
2. Build authenticated MCP gateway with tests and explicit tool schemas.
3. Deploy only after verifying free hosting constraints.
4. Configure actual OAuth callback URLs and secure secrets; never commit credentials.
5. Test GitHub and Drive read/write against isolated fixtures.
6. Implement scheduled jobs, backups, recovery and quota enforcement.
7. Verify Claude and ChatGPT compatibility independently; no claim of unlimited AI usage.

Google OAuth testing refresh tokens may expire after seven days. Resolve before unattended production use. No existing project may be modified until explicitly authorized.
