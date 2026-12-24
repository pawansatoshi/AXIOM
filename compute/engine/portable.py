"""Open the encrypted copy that the app downloads, on any computer with Python and nothing else.

    python -m compute.engine.portable axiom-portable-2026-12-24.json ./workspace

It asks for the passphrase, checks the whole file before it writes anything, and creates a new project
folder with the tasks, memory and chats. Unfinished questions go into the queue of the local runtime.
"""
import argparse
import base64
import getpass
import hashlib
import hmac
import json
import os
import re
import shutil
import struct
import unicodedata
from pathlib import Path

from .jobs import Queue
from .knowledge_retrieval import initialize
from .store import Project, write_json

FORMAT = "axiom-portable-1"


def _tables():
    exp, log, x = [0] * 512, [0] * 256, 1
    for i in range(255):
        exp[i], log[x] = x, i
        x ^= (x << 1) ^ (0x11B if x & 0x80 else 0)
    for i in range(255, 512):
        exp[i] = exp[i - 255]
    box = [0] * 256
    for i in range(256):
        b = exp[255 - log[i]] if i else 0
        s = b
        for _ in range(4):
            b = ((b << 1) | (b >> 7)) & 255
            s ^= b
        box[i] = s ^ 0x63
    inverse = [0] * 256
    for i, s in enumerate(box):
        inverse[s] = i

    def mul(a, c):
        return exp[log[a] + log[c]] if a else 0
    base = [mul(s, 14) << 24 | mul(s, 9) << 16 | mul(s, 13) << 8 | mul(s, 11) for s in inverse]
    return box, inverse, [[(w >> r | w << 32 - r) & 0xFFFFFFFF for w in base] for r in (0, 8, 16, 24)]


def aes_cbc_decrypt(key, iv, data):
    """AES-256-CBC with PKCS#7 padding (FIPS 197). Only for data whose authentication code was checked."""
    if len(key) != 32 or len(iv) != 16 or not data or len(data) % 16:
        raise ValueError("wrong length")
    box, inverse, mix = _tables()
    words, rcon = list(struct.unpack(">8I", key)), 1
    for i in range(8, 60):
        t = words[-1]
        if i % 8 == 0:
            t = (t << 8 | t >> 24) & 0xFFFFFFFF
        if i % 4 == 0:
            t = box[t >> 24] << 24 | box[t >> 16 & 255] << 16 | box[t >> 8 & 255] << 8 | box[t & 255]
        if i % 8 == 0:
            t ^= rcon << 24
            rcon <<= 1
        words.append(words[i - 8] ^ t)
    a, b, c, d = mix
    # Equivalent inverse cipher: the inner round keys go through the inverse column mix.
    rounds = [words[i:i + 4] for i in range(0, 60, 4)][::-1]
    for r in rounds[1:-1]:
        for i, w in enumerate(r):
            r[i] = a[box[w >> 24]] ^ b[box[w >> 16 & 255]] ^ c[box[w >> 8 & 255]] ^ d[box[w & 255]]
    first, *middle, last = rounds
    out, before = [], struct.unpack(">4I", iv)
    for block in struct.iter_unpack(">4I", data):
        w, x, y, z = (p ^ k for p, k in zip(block, first))
        for k0, k1, k2, k3 in middle:
            w, x, y, z = (a[w >> 24] ^ b[z >> 16 & 255] ^ c[y >> 8 & 255] ^ d[x & 255] ^ k0,
                          a[x >> 24] ^ b[w >> 16 & 255] ^ c[z >> 8 & 255] ^ d[y & 255] ^ k1,
                          a[y >> 24] ^ b[x >> 16 & 255] ^ c[w >> 8 & 255] ^ d[z & 255] ^ k2,
                          a[z >> 24] ^ b[y >> 16 & 255] ^ c[x >> 8 & 255] ^ d[w & 255] ^ k3)
        row = (w, z, y, x), (x, w, z, y), (y, x, w, z), (z, y, x, w)
        out.append(struct.pack(">4I", *((inverse[p >> 24] << 24 | inverse[q >> 16 & 255] << 16 | inverse[r >> 8 & 255] << 8 | inverse[s & 255]) ^ k ^ v
                                        for (p, q, r, s), k, v in zip(row, last, before))))
        before = block
    text = b"".join(out)
    pad = text[-1]
    if not 1 <= pad <= 16 or text[-pad:] != bytes([pad]) * pad:
        raise ValueError("wrong padding")
    return text[:-pad]


def open_copy(raw, passphrase):
    """The content of the file, or ValueError when the passphrase is wrong or a single byte was changed."""
    box = json.loads(raw)
    if box.get("format") != FORMAT:
        raise ValueError("this is not an AXIOM portable copy")
    rounds = box["iterations"]
    if not isinstance(rounds, int) or not 100_000 <= rounds <= 10_000_000:
        raise ValueError("implausible number of iterations")
    salt, iv, tag, data = (base64.b64decode(box[k], validate=True) for k in ("salt", "iv", "tag", "data"))
    keys = hashlib.pbkdf2_hmac("sha256", unicodedata.normalize("NFKC", passphrase).encode(), salt, rounds, 64)
    signed = "\n".join([FORMAT, str(rounds), box["salt"], box["iv"], ""]).encode() + data
    if not hmac.compare_digest(hmac.new(keys[32:], signed, "sha256").digest(), tag):
        raise ValueError("wrong passphrase, or the file was damaged")
    return json.loads(aes_cbc_decrypt(keys[:32], iv, data))


def _safe(name):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", name):
        raise ValueError(f"unsafe name {name[:60]!r}")
    return name


def _record(title, source, text):
    return {"title": title, "source": "axiom/" + source, "license": "your own notes", "excerpt": text[:100_000]}


def restore(copy, root, name="axiom"):
    """Writes the content to a new project folder. An existing one is never touched."""
    if copy.get("format") != 1:
        raise ValueError("unknown content format")
    tasks, memory, chats = copy["state"]["tasks"], copy["memory"], copy["chats"]
    for key in [*tasks, *memory, *chats]:
        _safe(key)
    folder = Path(root) / name
    folder.mkdir(parents=True, exist_ok=False)
    try:
        project = Project(root, name)
        write_json(project.path("axiom", "state.json"), copy["state"])
        records = []
        for key, notes in memory.items():
            write_json(project.path("axiom", "memory", key + ".json"), notes)
            records += [_record(k, "memory/" + key, v["value"]) for k, v in notes.items()]
        for key, chat in chats.items():
            write_json(project.path("axiom", "chats", key + ".json"), chat)
            text = "\n\n".join(f"## {'You' if m['role'] == 'user' else 'AXIOM'}, {m['at']}\n\n{m.get('text') or m.get('state')}" for m in chat["messages"])
            project.path("axiom", "chats", key + ".md").write_text(f"# {chat.get('title') or key}\n\n{text}\n", encoding="utf-8")
            records.append(_record(chat.get("title") or key, "chats/" + key, text))
        records = [r for r in records if r["excerpt"].strip()]
        initialize(project.path("knowledge.db"), records)
        queue, waiting = Queue(project), 0
        for key, task in tasks.items():
            prompt = (task.get("input") or {}).get("prompt")
            if task["status"] in ("queued", "paused", "running") and task["kind"] in ("ai_prompt", "ai_agent", "ai_team") and isinstance(prompt, str):
                waiting += queue.add(key, "local_inference", prompt=prompt)
        report = {"tasks": len(tasks), "memory": len(memory), "chats": len(chats), "queued": waiting, "searchable": len(records), "created": copy["created"]}
        write_json(project.path("axiom", "restored.json"), report)
        return report
    except BaseException:
        shutil.rmtree(folder)
        raise


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("file")
    p.add_argument("root")
    p.add_argument("project", nargs="?", default="axiom")
    a = p.parse_args()
    passphrase = os.environ.get("AXIOM_PORTABLE_PASSPHRASE") or getpass.getpass("Passphrase: ")
    try:
        print(json.dumps(restore(open_copy(Path(a.file).read_bytes(), passphrase), a.root, _safe(a.project))))
    except (ValueError, FileExistsError) as e:
        raise SystemExit(f"Not restored: {e}") from None


if __name__ == "__main__":
    main()
