"""Opt-in CLI runner. Never forwards repository contents or inherited secrets."""
import argparse
import json
import os
import shutil
import subprocess
import tempfile

TOOLS = {
    "gemini": ["gemini", "--version"],
    "qwen": ["qwen", "--version"],
    "opencode": ["opencode", "--version"],
    "aider": ["aider", "--version"],
    "goose": ["goose", "--version"],
    "ollama": ["ollama", "--version"],
}


def probe():
    return {
        name: {
            "installed": bool(shutil.which(cmd[0])),
            "authenticated": "unverified",
            "free_quota": "unverified",
        }
        for name, cmd in TOOLS.items()
    }


def run_public_qwen():
    """Fixed public synthetic prompt, no private context or tool execution."""
    if os.environ.get("AXIOM_CLI_FREE_CONFIRMED") != "yes":
        raise RuntimeError("Explicit free-only provider confirmation required")
    key = os.environ.get("AXIOM_CLI_OPENROUTER_KEY")
    if not key:
        raise RuntimeError("Dedicated free-only OpenRouter credential required")
    executable = shutil.which("qwen")
    if not executable:
        raise RuntimeError("Qwen CLI not installed")
    with tempfile.TemporaryDirectory() as home:
        env = {
            "PATH": os.environ["PATH"],
            "HOME": home,
            "OPENROUTER_API_KEY": key,
            "OPENAI_API_KEY": key,
            "OPENAI_BASE_URL": "https://openrouter.ai/api/v1",
            "OPENAI_MODEL": "openrouter/free",
        }
        result = subprocess.run(
            [
                executable,
                "-p",
                "Explain a public algorithm for addition chains using synthetic examples only.",
                "--output-format",
                "json",
                "--safe-mode",
                "--max-tool-calls",
                "0",
                "--max-wall-time",
                "90s",
                "--max-session-turns",
                "1",
            ],
            cwd=home,
            env=env,
            capture_output=True,
            text=True,
            timeout=120,
        )
        if result.returncode:
            raise RuntimeError("CLI failed; inspect authentication and quota locally")
        return json.loads(result.stdout)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["probe", "public-qwen"])
    args = parser.parse_args()
    print(json.dumps(probe() if args.command == "probe" else run_public_qwen()))
