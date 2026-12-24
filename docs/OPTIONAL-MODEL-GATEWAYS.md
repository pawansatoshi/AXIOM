# Optional model gateways

No FreeLLMAPI or OmniRoute package is required by AXIOM. Run either separately on an owner-controlled host only if desired. The portable router accepts loopback HTTP /v1 endpoints; it does not install or start them. Local inference is attempted first. Private prompts never go to optional gateways.

Set AXIOM_LOCAL_MODEL to an installed local-only Ollama model. For each optional gateway use AXIOM_FREELLMAPI_, AXIOM_OMNIROUTE_ or AXIOM_CUSTOM_ followed by ENDPOINT, KEY, MODEL and FREE_ONLY_VERIFIED. Keep KEY in process secrets, not repository files. Set FREE_ONLY_VERIFIED=true only after checking upstream free-only enforcement and disabling paid fallback. This flag is an owner attestation, not independent billing verification.

Run from repository root:
```sh
printf '17 times 19' | python3 -m compute.engine.model_router --public
```
Omit --public for confidential work. Exit code 2 means paused, not successful inference. Existing Apps Script production routing is unchanged. Actual local and optional gateway deployments and live tests remain required.
