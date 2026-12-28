"""
Toledo (Blackboard Ultra, KU Leuven) course downloader.

Walks a course's content tree through the same API the Toledo page uses,
and downloads every attached file into matching folders next to this script.
Files that already exist are skipped, so you can re-run it later to pick up
new material.

Usage:
    1. Put your Toledo cookie in cookie.txt next to this script (see README.txt).
    2. Run:  py toledo_download.py
       or for another course:  py toledo_download.py _123456_1

Only uses the Python standard library, nothing to install.
"""

import html.parser
import json
import os
import re
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

# Use IPv4 only. On some networks the IPv6 route to Blackboard's file storage
# goes nowhere, and Python waits out a full timeout on it before trying IPv4,
# which makes every download hang for about a minute.
_orig_getaddrinfo = socket.getaddrinfo


def _ipv4_getaddrinfo(host, port, family=0, *args, **kwargs):
    return _orig_getaddrinfo(host, port, socket.AF_INET, *args, **kwargs)


socket.getaddrinfo = _ipv4_getaddrinfo

HOST = "https://ultra.edu.kuleuven.cloud"
DEFAULT_COURSE = "_180428_1"  # Wiskundige basistechnieken - Fundamentals of Mathematics
SKIP_IMAGES = True  # inline logos and decoration images are not worth saving

HERE = os.path.dirname(os.path.abspath(__file__))
COOKIE_FILE = os.path.join(HERE, "cookie.txt")


# ---------- HTTP helpers ----------

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


_opener = urllib.request.build_opener(_NoRedirect)


def load_cookie():
    if not os.path.exists(COOKIE_FILE):
        sys.exit("cookie.txt not found next to the script. See README.txt.")
    with open(COOKIE_FILE, encoding="utf-8") as f:
        cookie = f.read().strip()
    if cookie.lower().startswith("cookie:"):
        cookie = cookie[7:].strip()
    if not cookie:
        sys.exit("cookie.txt is empty. See README.txt.")
    return cookie


COOKIE = None


HOPS = []  # (host, seconds) for each request made by the last open_url call


def open_url(url, max_hops=8, timeout=60):
    """GET a URL, following redirects by hand so the Toledo cookie is only
    ever sent to the Toledo host, never to the storage server it redirects to."""
    HOPS.clear()
    for _ in range(max_hops):
        t0 = time.perf_counter()
        host = urllib.parse.urlparse(url).netloc
        headers = {"User-Agent": "Mozilla/5.0 toledo-downloader"}
        if urllib.parse.urlparse(url).netloc == urllib.parse.urlparse(HOST).netloc:
            headers["Cookie"] = COOKIE
        req = urllib.request.Request(url, headers=headers)
        try:
            resp = _opener.open(req, timeout=timeout)
        except urllib.error.HTTPError as e:
            HOPS.append((host, time.perf_counter() - t0))
            if e.code in (301, 302, 303, 307, 308):
                loc = e.headers.get("Location")
                url = urllib.parse.urljoin(url, loc)
                if "idp.kuleuven.be" in url or "/webapps/login" in url:
                    sys.exit("\nToledo sent you to the login page: your cookie has expired. "
                             "Copy a fresh one into cookie.txt (see README.txt).")
                continue
            raise
        HOPS.append((host, time.perf_counter() - t0))
        return resp
    raise RuntimeError("Too many redirects for " + url)


def get_json(path):
    with open_url(HOST + path) as r:
        body = r.read()
    try:
        return json.loads(body)
    except ValueError:
        sys.exit("\nGot a web page instead of data. Your cookie is probably expired or "
                 "incomplete. Copy a fresh one into cookie.txt (see README.txt).")


# ---------- content walking ----------

def children(course, content_id):
    path = f"/learn/api/v1/courses/{course}/contents/{content_id}/children?limit=200"
    results = []
    while path:
        data = get_json(path)
        results.extend(data.get("results", []))
        path = (data.get("paging") or {}).get("nextPage")
    return results


class _EmbedParser(html.parser.HTMLParser):
    """Finds <a data-bbfile="..."> links inside an Ultra document's HTML."""

    def __init__(self):
        super().__init__()
        self.files = []   # (name, url)
        self.embeds = []  # (title, url) for videos / apps

    def handle_starttag(self, tag, attrs):
        if tag != "a":
            return
        a = dict(attrs)
        raw = a.get("data-bbfile")
        if not raw:
            return
        try:
            meta = json.loads(raw)
        except ValueError:
            meta = {}
        if meta.get("bbtype") == "embedded-app" or a.get("data-bbtype") == "embedded-app":
            self.embeds.append((meta.get("title") or "video", meta.get("url") or ""))
            return
        href = a.get("href")
        if not href or href == "undefined":
            return
        if SKIP_IMAGES and str(meta.get("mimeType", "")).startswith("image/"):
            return
        self.files.append((meta.get("linkName") or "file", href))


def walk(course, content_id, rel, out):
    for c in children(course, content_id):
        handler = c.get("contentHandler", "")
        title = c.get("title") or "untitled"
        f = (c.get("contentDetail") or {}).get("resource/x-bb-file", {}).get("file")
        if f:
            out["files"].append((rel, f.get("fileName") or title, f.get("permanentUrl"), f.get("fileSize")))
        elif handler == "resource/x-bb-document":
            p = _EmbedParser()
            p.feed((c.get("body") or {}).get("rawText") or "")
            for name, url in p.files:
                out["files"].append((rel, name, url, None))
            for t, url in p.embeds:
                out["videos"].append((rel, t, url))
        elif "folder" in handler or "lesson" in handler:
            print("  scanning", "/".join(rel + [title]))
            walk(course, c["id"], rel + [title], out)
        else:
            out["other"].append((rel, title, handler))


# ---------- saving ----------

_BAD = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def clean(name):
    """Make a title safe as a Windows file or folder name."""
    name = name.replace(":", " -")
    name = _BAD.sub("_", name)
    name = re.sub(r"\s+", " ", name).strip().rstrip(".")
    return name[:120] or "untitled"


def course_title(course):
    try:
        data = get_json(f"/learn/api/v1/courses/{course}")
        return data.get("name") or course
    except SystemExit:
        raise
    except Exception:
        return course


TIMES = []


def _download_once(url, dest, label):
    tmp = dest + ".part"
    with open_url(url, timeout=30) as r, open(tmp, "wb") as f:
        total = int(r.headers.get("Content-Length") or 0)
        done = 0
        hops = list(HOPS)
        t_start = time.perf_counter()
        last_print = 0.0
        while True:
            chunk = r.read(1 << 16)
            if not chunk:
                break
            f.write(chunk)
            done += len(chunk)
            now = time.perf_counter()
            if now - last_print < 0.25:
                continue
            last_print = now
            if total:
                pct = done * 100 // total
                print(f"\r  {label}  {done / 1e6:5.1f} / {total / 1e6:.1f} MB ({pct}%)   ",
                      end="", flush=True)
            else:
                print(f"\r  {label}  {done / 1e6:5.1f} MB   ", end="", flush=True)
    os.replace(tmp, dest)
    t_dl = time.perf_counter() - t_start
    t_toledo = sum(t for h, t in hops if "kuleuven" in h)
    t_storage = sum(t for h, t in hops if "kuleuven" not in h)
    speed = done / 1e6 / t_dl if t_dl > 0 else 0
    print(f"\r  {label}  {done / 1e6:.1f} MB")
    print(f"      timing: Toledo link {t_toledo:.1f}s, storage connect {t_storage:.1f}s, "
          f"transfer {t_dl:.1f}s ({speed:.1f} MB/s)")
    TIMES.append((t_toledo, t_storage, t_dl, done))


def download(url, dest, expected_size, label):
    if os.path.exists(dest):
        if not expected_size or os.path.getsize(dest) == expected_size:
            return "skip"
    url = url if url.startswith("http") else HOST + url
    for attempt in range(1, 4):
        try:
            _download_once(url, dest, label)
            return "new"
        except SystemExit:
            raise
        except Exception as e:
            print(f"\n    attempt {attempt} failed: {e}")
            if attempt == 3:
                raise


def main():
    global COOKIE
    COOKIE = load_cookie()
    course = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_COURSE

    title = course_title(course)
    base = os.path.join(HERE, clean(title)) if course != DEFAULT_COURSE else HERE
    print(f"Course: {title}\nSaving to: {base}\n\nScanning content...")

    out = {"files": [], "videos": [], "other": []}
    walk(course, "ROOT", [], out)
    print(f"\nFound {len(out['files'])} files, {len(out['videos'])} videos (links only).\n")

    new = skipped = failed = 0
    used = set()
    count = len(out["files"])
    for i, (rel, name, url, size) in enumerate(out["files"], 1):
        folder = os.path.join(base, *[clean(x) for x in rel])
        os.makedirs(folder, exist_ok=True)
        dest = os.path.join(folder, clean(name))
        stem, ext = os.path.splitext(dest)
        n = 2
        while dest.lower() in used:
            dest = f"{stem} ({n}){ext}"
            n += 1
        used.add(dest.lower())
        shown = os.path.relpath(dest, base)
        label = f"[{i}/{count}] {shown}"
        try:
            result = download(url, dest, size, label)
            if result == "skip":
                skipped += 1
                print(f"  {label}  already there")
            else:
                new += 1
        except SystemExit:
            raise
        except Exception as e:
            failed += 1
            print("  FAILED ", shown, "->", e)

    if out["videos"]:
        with open(os.path.join(base, "lecture video links.txt"), "w", encoding="utf-8") as f:
            f.write("Lecture videos are Kaltura streams, so they are not downloaded.\n"
                    "Open them on Toledo (you need to be logged in).\n\n")
            for rel, t, url in out["videos"]:
                f.write(f"{'/'.join(rel)}\n  {t}\n  {url}\n\n")

    if TIMES:
        a = sum(t[0] for t in TIMES); b = sum(t[1] for t in TIMES); c = sum(t[2] for t in TIMES)
        mb = sum(t[3] for t in TIMES) / 1e6
        print(f"\nTime spent: {a:.0f}s waiting for Toledo links, {b:.0f}s connecting to storage, "
              f"{c:.0f}s transferring {mb:.0f} MB.")
    print(f"\nDone. {new} new, {skipped} already there, {failed} failed.")


if __name__ == "__main__":
    main()
