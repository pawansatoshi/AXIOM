# AXIOM on any computer

The whole of AXIOM in one file: the same app, engine, agents and schedules, without Google, Cloudflare or a subscription. Your data is one SQLite file on that computer.

You need Node 22 or newer. For answers written by AI you also need a model, for example [Ollama](https://ollama.com) with a model that fits the computer. Calculations, history, notes, files, schedules and backups work without a model.

## Start

1. In the app: Vault, "Portable copy". Choose a passphrase and keep it in a password manager. The file is encrypted on your phone before it is saved.
2. On the computer, download `https://uaiw.pawansatoshi.workers.dev/axiom.mjs`, or build it from this repository with `npm ci --ignore-scripts && npm run build` (the file is `dist/axiom.mjs`). Do this before you need it, because the address does not answer when Cloudflare is down.
3. Run `node axiom.mjs --import copy.json --model qwen2.5:1.5b` and open the address it prints. Leave out `--import` for an empty workspace.

| Option | Meaning |
| --- | --- |
| `--data <folder>` | Where the workspace is kept, normally `./axiom-data` |
| `--port 8787` | Port on this computer |
| `--model <name>` | Model to use |
| `--model-url <address>` | Any OpenAI-compatible address: Ollama (the normal choice), llama.cpp, vLLM, OmniRoute or a provider you trust |

Only this computer can open the page. To reach it from a phone, use a private network of your own such as an SSH tunnel; do not publish the port.

## What is in the copy

Chats, tasks, schedules, memory and project settings. Not in it: passwords, tokens, keys and the backups of repositories. For coding there, open More, "GitHub", and give it the App ID, the name and a new private key of your GitHub app.

## What is different

- Work runs only while the computer is on.
- Files are kept in the local database, not in Google Drive.
- YouTube, Gmail, Telegram and apps connected over MCP belong to the online AXIOM.
- With `--model-url` pointing to another computer or company, your prompts go there.

## Without Node

`python3 -m compute.engine.portable axiom-portable-<date>.json ./workspace` needs only Python 3.12 and this repository. It checks and decrypts the file, writes the tasks, memory and chats into a project folder, and puts unfinished questions into the queue of the [local runtime](LOCAL-RUNTIME.md).

The app never runs a model on the phone: the owner's 32-bit phone cannot hold a useful one.
