# Independent local runtime

Requires Python 3.12+ and an authorized host running a local Ollama model. No commercial AI subscription is required by the runtime itself. Model weights, compute, electricity and hosting are not supplied.

Set AXIOM_LOCAL_API_TOKEN to a randomly generated secret of at least 32 characters using a secure environment configuration. Never commit it.

Run from repository root:
```sh
python -m compute.engine.local_runtime ./workspace axiom --model YOUR_INSTALLED_MODEL
```

Open http://127.0.0.1:8765 on the host. Enter the token in the studio, submit a private task, and refresh its status. Queue state persists in the workspace. Unavailable inference defers tasks.

For mobile remote access use an independently authenticated HTTPS tunnel or reverse proxy only after security review; do not expose the loopback API directly. Actual model inference, mobile access and full outage drill remain release gates.
