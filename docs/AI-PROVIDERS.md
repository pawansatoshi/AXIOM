# AI providers

AXIOM works with the free share of Cloudflare Workers AI alone. Everything below is optional and adds capacity. Terms and limits were read on 2026-12-24.

| Provider | Free use | Private work (your code, files, memory) |
| --- | --- | --- |
| Cloudflare Workers AI | 10,000 units a day. AXIOM stops at 7,000 | Yes. Its terms rule out training |
| Groq | About 100 requests and 200,000 tokens a day for each model, at most 8,000 tokens a minute | Only if you allow it. [Its agreement, 4.2](https://console.groq.com/docs/legal/services-agreement), rules out training. It may keep prompts for up to 30 days unless you turn on Zero Data Retention |
| Google Gemini | Free tier of a project without billing | Never. The free tier uses prompts to improve products |
| OpenRouter | Only its free router | Never. It passes prompts to changing providers |
| FreeLLMAPI, OmniRoute | Your own copy of these open-source routers | Never. They pass prompts to many providers |
| Your own endpoint | Any OpenAI-compatible server, for example your own open model | Only if you allow it |

Not offered: OpenAI and Anthropic APIs have no free tier. Cerebras is now a 30-day trial that needs a payment method. GitHub Models closed on 30 July 2026.

## Add Groq, on the phone

1. Open [console.groq.com/keys](https://console.groq.com/keys), sign in and create a key. Do not add a payment method.
2. In AXIOM open **More, AI providers, Groq, Add a key**. Paste the key there, never into a chat.
3. Confirm that no billing is linked. Tick **Also use it for private work** if you agree.

Tasks that wait for free AI continue within about five minutes.

## Add an own endpoint

The server must be reachable from the internet over HTTPS and answer `GET /models` and `POST /chat/completions` below the address you enter. AXIOM never follows redirects from it and refuses addresses of paid providers. Whether your router uses only free accounts is something AXIOM cannot check, so it asks you to confirm it.

## When a free share runs out

AXIOM tries the allowed providers in order. If none is left, the task saves its checkpoint, pauses and continues when the first share returns. Private work never moves to a provider that is only for public questions.
