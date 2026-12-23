# Connecting AI apps

Address: `https://uaiw.pawansatoshi.workers.dev/mcp` (Streamable HTTP, OAuth or API key)

Sign in with the workspace passphrase when asked, and choose whether the app may work or only read. On the same page, tick the connected services this app may use: YouTube, reading Gmail, writing Gmail drafts. To change this later, remove the connection and add it again. See [GOOGLE.md](GOOGLE.md). API keys are made in the dashboard under "Connect AI apps".

| App | State |
| --- | --- |
| Official MCP SDK 1.x and 2.x | **Proven live** with OAuth, protocol versions up to 2026-07-28 |
| GitHub Actions of this repository | **Proven live**, no stored key |
| Claude (claude.ai) | **Proven live** with OAuth, YouTube and Gmail reads, 2026-12-23 |
| Claude Desktop, Cowork | Expected to work, not tried yet |
| ChatGPT | **Proven live** with OAuth and a YouTube call, 2026-12-23 |
| Claude Code | **Proven live** on staging with an API key |
| Gemini CLI, free | **Proven on staging** with the real client, version 0.74.1, 2026-12-23. Listing it as connected needs no Google account; chatting in it needs your own Google sign-in. |
| Codex | Expected to work, not tried yet |
| OpenAI, Anthropic and Gemini function calling | Tool lists are generated and tested for shape only |

Steps below come from each vendor's documentation, read on 2026-12-23.

**Claude.** On [claude.ai/customize/connectors](https://claude.ai/customize/connectors): Add, Add custom connector, paste the address, keep OAuth. The Free plan allows one custom connector. ([source](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors))

**ChatGPT.** In a browser, open [chatgpt.com/plugins](https://chatgpt.com/plugins): plus button, Add custom MCP server, paste the address, choose OAuth. The page does not say which plans include this. ([source](https://developers.openai.com/api/docs/guides/developer-mode))

**Codex.** ([source](https://learn.chatgpt.com/docs/extend/mcp.md))

```sh
codex mcp add workspace --url https://uaiw.pawansatoshi.workers.dev/mcp
codex mcp login workspace
```

**Claude Code**

```sh
claude mcp add --transport http workspace https://uaiw.pawansatoshi.workers.dev/mcp
```

Then run `/mcp` inside Claude Code to sign in.

**Gemini CLI.** ([source](https://geminicli.com/docs/tools/mcp-server.md))

```sh
gemini mcp add -s user --transport http --header "Authorization: Bearer YOUR_KEY" workspace https://uaiw.pawansatoshi.workers.dev/mcp
```

**Scripts and other tools**

```sh
curl -X POST https://uaiw.pawansatoshi.workers.dev/api/v1/tools/status \
  -H "Authorization: Bearer $WORKSPACE_KEY" -H "Content-Type: application/json" -d '{}'
```

`GET /api/v1/tools` lists the tools for that key. Function lists for model APIs: `GET /api/v1/adapters/openai`, `openai-responses`, `anthropic` or `gemini`. Add `?tools=status,task_list` to keep the list short.

## Handing work from one agent to another

1. Agent A calls `task_claim`, saves progress with `task_checkpoint`, then calls `task_handover` with notes.
2. Agent B finds the task with `task_list`, reads it with `task_get`, claims it and continues from the checkpoint.

If an agent disappears, its claim runs out and the task becomes free again with its last checkpoint.
