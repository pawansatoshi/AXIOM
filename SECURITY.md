# Security

## Who can do what

| Role | Given to | Rights |
| --- | --- | --- |
| owner | The person with the passphrase | Everything, including approvals and settings |
| agent | AI apps the owner allows | Work with tasks, memory, Drive, GitHub and AI. Sensitive actions wait for approval. |
| ci | This repository's GitHub Actions, without a stored key | Read, tasks and memory |
| reader | Apps that should only look | Read |

Every app has its own identity, which can be limited to chosen repositories and removed at any time. A background task keeps the role and repository limits of whoever created it, and never acts as the owner.

Every repository the owner grants to the GitHub App is imported read-only, with a daily backup to Drive. The owner then decides for each one:

| Permission | Allows |
| --- | --- |
| Branches and commits | Commits on branches, never on the default branch |
| Pull requests | Opening and reviewing. A merge also needs the owner's approval each time. |
| Deployments | Starting workflows, with the owner's approval each time |
| Autonomous coding | The background AI may use the permissions above by itself. Without it, only connected apps can. |

Permissions follow a repository when it is renamed, and are not inherited by another repository that takes over an old name. A repository removed from the workspace cannot be read by any agent. Reading includes private repositories: an app that was allowed on all repositories can read every imported one.

The weekly system test does not touch GitHub. When this repository's own CI starts it, it makes a branch, a pull request and a restored copy in this repository only, and removes them again.

YouTube and Gmail are never part of a role. The owner ticks them for each app, and an app that was connected before has neither.

These wait for the owner's approval when an agent asks: sending mail, calendar entries, changing schedules, deleting memory, moving files to the bin, GitHub reviews, merges and workflow starts. Restoring a backup, connecting services and resuming after an emergency stop are for the owner only.

## Protections

- **Sign-in:** the browser stretches the passphrase (PBKDF2, 600,000 rounds). The passphrase never reaches the server; only a hash of the result is stored. Attempts are limited.
- **OAuth 2.1:** PKCE is required. Codes and refresh tokens work once, and reuse ends the connection. Tokens are stored as hashes.
- **Gateway and engine:** every message is signed (HMAC), expires after 5 minutes and is accepted once. The engine web address is public but refuses unsigned requests.
- **Secrets:** gateway secrets are encrypted with a key held as a Worker secret. Engine credentials are in the private script properties of the owner's project. None are in this repository.
- **Google sign-in:** the owner's OAuth client, with PKCE, one-time state tied to the owner's session, and only the permissions each service needs. Client secret and tokens are encrypted (AES-256-GCM), used only by the gateway, and never returned by a tool.
- **Sending mail:** the owner sees recipient, subject, text and attachment names. The approval covers the exact draft, works once, and is void if the draft changes.
- **Network:** both parts can only call hosts on a list in the code. Google Cloud can only be read.
- **Money:** OpenAI and Anthropic APIs cannot be switched on. Other keyed providers need the owner's confirmation that no billing is linked. When free quota ends, work pauses.
- **Confidential prompts:** every AI prompt is confidential unless the caller marks it public. Confidential prompts go only to providers whose terms rule out training, now only Cloudflare Workers AI, and wait when it is used up. In a project, public prompts also need the owner's setting "Public AI questions", which is off by default. The background agent is always confidential, because it can read private files. The router cannot see whether a prompt marked public really is.
- **Untrusted text:** repository files, documents and web answers are given to the background AI as data. Its tool list is short and the approval rules above apply regardless of what a text says.
- **GitHub:** the App has no permission to change workflow files. The default branch is not written directly. Unsafe paths are refused.
- **Emergency stop:** any agent can stop all work, only the owner can resume it.

## Known limits

- Prompt injection cannot be ruled out. An app with both Gmail reading and another way to send data out could be tricked by a mail into leaking other mail. Give Gmail reading only to apps you trust.
- An agent allowed to write to a repository branch can be tricked into writing something bad there. Review before merging.
- The confirmation that a key has no billing is the owner's word. The workspace cannot check it.
- Whoever controls the Cloudflare, Google or GitHub account controls the workspace. Use two-step verification on all three.
- The gateway can update the engine code. The engine's Google permissions cannot grow that way: only the owner can change them.
- No outside security review has been done.

## If something leaks

1. Dashboard, "Emergency stop".
2. "Connect AI apps", remove the identity. "Sign out everywhere" if a device is lost.
3. For the Google connection, use "Reconnect Google", which makes a new signing key.
4. Read the security log. Report a flaw through a private GitHub security advisory, not a public issue.
