"""Zero-cost background compute: private Kaggle notebooks, CPU only, internet off.

In a Claude cloud session the environment's proxy adds the API key to requests, so none is present here.
In GitHub Actions the key comes from the repository secret KAGGLE_API_TOKEN. It is never printed.
There is deliberately no competition submission call here.
"""
import base64
import json
import os
import random
import time
import urllib.error
import urllib.request

ROOT = "https://api.kaggle.com/v1/"
API = ROOT + "kernels.KernelsApiService/"
ALLOWED = {"SaveKernel", "GetKernel", "GetKernelSessionStatus", "ListKernelSessionOutput", "ListKernels",
           "CancelKernelSession"}


class NotFound(RuntimeError):
    pass


def key():
    return os.environ.get("KAGGLE_API_TOKEN") or "placeholder"


def username():
    """The account that owns the API key."""
    me = post(ROOT + "security.OAuthService/IntrospectToken", "IntrospectToken", {"token": key()})
    if not me.get("active") or not me.get("username"):
        raise RuntimeError("the Kaggle API key is not valid")
    return me["username"]


def call(method, body, tries=40):
    if method not in ALLOWED:
        raise ValueError(f"{method} is not an allowed Kaggle call")
    return post(API + method, method, body, tries)


def post(url, method, body, tries=8):
    for n in range(tries):
        req = urllib.request.Request(url, json.dumps(body).encode(),
                                     {"Authorization": f"Bearer {key()}", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=90) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            text = e.read()[:500].decode(errors="replace")
            if e.code == 404:
                raise NotFound(f"Kaggle {method} returned 404") from None
            if e.code != 429 or n == tries - 1:
                raise RuntimeError(f"Kaggle {method} returned {e.code}: {text}") from None
            time.sleep(int(e.headers.get("Retry-After") or 30) + random.uniform(1, 15))


def bundle(files, command):
    """A single Python script that unpacks files into the working folder and runs a shell command."""
    packed = {name: base64.b64encode(data).decode() for name, data in files.items()}
    return ("import base64, json, os, subprocess, sys\n"
            f"files = json.loads({json.dumps(json.dumps(packed))})\n"
            "os.makedirs('/tmp/job', exist_ok=True)\n"
            "for name, data in files.items():\n"
            "    open('/tmp/job/' + name, 'wb').write(base64.b64decode(data))\n"
            f"sys.exit(subprocess.call(['bash', '-c', {json.dumps(command)}], cwd='/tmp/job'))\n")


def push(owner, title, script, seconds, competitions=()):
    slug = f"{owner}/{title.lower().replace(' ', '-')}"
    out = call("SaveKernel", {"slug": slug, "newTitle": title, "text": script, "language": "python",
                              "kernelType": "script", "isPrivate": True, "enableGpu": False, "enableTpu": False,
                              "enableInternet": False, "competitionDataSources": list(competitions),
                              "sessionTimeoutSeconds": int(seconds)})
    if out.get("error") or out.get("invalidCompetitionSources"):
        raise RuntimeError(json.dumps(out)[:500])
    return {"slug": slug, "version": out.get("versionNumber"), "url": out.get("url")}


def status(slug):
    owner, name = slug.split("/")
    return call("GetKernelSessionStatus", {"userName": owner, "kernelSlug": name})


def is_private(slug):
    owner, name = slug.split("/")
    return call("GetKernel", {"userName": owner, "kernelSlug": name})["metadata"].get("isPrivate") is True


def outputs(slug, folder):
    """Download every output file and the log of the latest version."""
    owner, name = slug.split("/")
    folder.mkdir(parents=True, exist_ok=True)
    token, got = None, []
    while True:
        body = {"userName": owner, "kernelSlug": name, "pageSize": 100, **({"pageToken": token} if token else {})}
        page = call("ListKernelSessionOutput", body)
        if page.get("log"):
            (folder / "kernel.log").write_text(page["log"])
        for f in page.get("files", []):
            dest = (folder / f["fileName"]).resolve()
            if not dest.is_relative_to(folder.resolve()):
                raise ValueError("output path leaves the folder")
            dest.parent.mkdir(parents=True, exist_ok=True)
            with urllib.request.urlopen(f["url"], timeout=120) as r:
                dest.write_bytes(r.read())
            got.append(f["fileName"])
        token = page.get("nextPageToken")
        if not token:
            return got
