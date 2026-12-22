"""Run the session site on the OptikLink panel host (Python only, Node borrowed from ../whatsapp).

start.py runs this from the session-site folder. It installs the locked npm packages once,
runs the site, and opens a Cloudflare quick tunnel to it (the host has no spare public port).
The public link is printed and saved in tunnel_url.txt; it changes on every restart.
Never exits by itself: start.py's restart wait would also hold up the bots beside it.
"""

import hashlib
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
# Only the site's own settings reach Node: the movie bot's BOT_TOKEN in this host's
# environment would otherwise start the site's Telegram bot on the movie bot's token.
KEEP_ENV = {"HOME", "LANG", "LC_ALL", "PATH", "TZ", "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS"}


def say(text):
    print(f"session-site: {text}", flush=True)


def node_bin():
    found = sorted((ROOT.parent / "whatsapp" / ".node").glob("node-v*-linux-x64/bin"))
    if not found:
        raise RuntimeError("no Node in ../whatsapp/.node yet")
    return found[-1]


def port():
    try:
        m = re.search(r"^\s*PORT\s*=\s*(\d+)", (ROOT / ".env").read_text(), re.M)
        return m.group(1) if m else "3187"
    except OSError:
        return "3187"


def install(bin_dir):
    env = {k: v for k, v in os.environ.items() if k in KEEP_ENV}
    env["PATH"] = f"{bin_dir}{os.pathsep}{env.get('PATH', '')}"
    lock = hashlib.sha256((ROOT / "package-lock.json").read_bytes()).hexdigest()
    stamp = ROOT / "node_modules" / ".lock-sha256"
    if not stamp.exists() or stamp.read_text() != lock:
        say("installing packages")
        subprocess.run([str(bin_dir / "npm"), "ci", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund"],
                       cwd=ROOT, env={**env, "npm_config_cache": str(ROOT / ".npm-cache")}, check=True, timeout=900)
        subprocess.run(["rm", "-rf", str(ROOT / ".npm-cache")])
        stamp.write_text(lock)
    return env


def tunnel_loop(p):
    cloudflared = os.environ.get("CLOUDFLARED_PATH", "")
    if not cloudflared or not os.path.exists(cloudflared):
        say("no cloudflared, so no public link")
        return
    while True:
        proc = subprocess.Popen([cloudflared, "tunnel", "--no-autoupdate", "--url", f"http://127.0.0.1:{p}"],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        for line in proc.stdout:
            m = re.search(r"https://[a-z0-9-]+\.trycloudflare\.com", line)
            if m:
                (ROOT / "tunnel_url.txt").write_text(m.group(0) + "\n")
                say(f"public link {m.group(0)}")
        proc.wait()
        say(f"tunnel exited ({proc.returncode}), starting again in 30 s")
        time.sleep(30)


def main():
    while True:
        try:
            bin_dir = node_bin()
            env = install(bin_dir)
            break
        except Exception as error:
            say(f"setup failed ({type(error).__name__}: {error}), trying again in 5 min")
            time.sleep(300)
    p = port()
    threading.Thread(target=tunnel_loop, args=(p,), daemon=True).start()
    delay = 5
    while True:
        started = time.monotonic()
        code = subprocess.call([str(bin_dir / "node"), "--max-old-space-size=192", "index.js"], cwd=ROOT, env=env)
        delay = 5 if time.monotonic() - started > 600 else min(delay * 2, 300)
        say(f"exited ({code}), starting again in {delay} s")
        time.sleep(delay)


if __name__ == "__main__":
    main()
