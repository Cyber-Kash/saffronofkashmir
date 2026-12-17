#!/usr/bin/env python3
"""Tell IndexNow search engines which pages a deploy changed.

Why this exists
---------------
IndexNow lets a site tell Bing, Yandex, Seznam, Naver, Yep and others that a
page changed, so they recrawl it within minutes instead of whenever they next
get round to it. Bing's index also feeds Yahoo, DuckDuckGo, Ecosia, Copilot
and ChatGPT search, so for this site Bing is the search engine that matters
after Google. Google does not use IndexNow.

Cloudflare's Crawler Hints were already switched on, and on 17 Dec 2026 Bing
Webmaster Tools showed 3.7K IndexNow submissions from Cloudflare since June.
Every one was an image or robots.txt. Not one HTML page. Crawler Hints fire on
cache signals, and the pages here are never in Cloudflare's cache (a live
fetch returns `cf-cache-status: MISS`), so a page change never produced a
hint. This script is what sends the pages.

.github/workflows/indexnow.yml runs it after every change reaches `main`: a
merged pull request, and an admin panel publish (which moves `main` with
GITHUB_TOKEN, so it starts no push workflows and needs its own trigger).

Which pages
-----------
A page is sent when its generated HTML changed between the two commits, or it
joined or left the sitemap. Only sitemap addresses are sent, so noindex pages
(the order form, 404, the admin) are never offered, and every address is
written exactly as the sitemap writes it. A page that left the sitemap is
sent too: that tells the engines to come back and find the redirect, the 404
or the noindex.

The sitemap is the guard. If it has no addresses, or an address does not map
back to a file in the commit, the URL rules here no longer match templates.js
and the script stops with an error rather than reporting "nothing changed",
because "found nothing to send" and "could not tell what to send" must never
look the same (CLAUDE.md hard rule 8).

Usage
-----
  python3 tools/indexnow.py urls --before <rev> --after <rev> > urls.txt
  python3 tools/indexnow.py wait-live --after <rev> --urls urls.txt
  python3 tools/indexnow.py submit --after <rev> --urls urls.txt --key <key>

`wait-live` fetches one changed page from the live site until its bytes match
the commit, so the engines are not invited to crawl the old version. Cloudflare
serves these files unmodified with one exception: Web Analytics adds its beacon
(`<script ... static.cloudflareinsights.com/beacon...></script>` plus a newline,
367 bytes on 17 Dec 2026) to any request that looks like a page load, which
includes one with no Accept header. The first live run sent none, so the page
never matched and every deploy would have waited the full timeout. The fetch
now sends `Accept: */*`, which Cloudflare leaves alone, and the beacon is also
stripped before comparing, so a change in Cloudflare's rules cannot bring the
stall back. If the page still never matches, it waits out --timeout, warns, and
returns, so the pages still go out, only later.

`submit` checks that the key file is in the commit and holds the key, then
POSTs to the shared IndexNow endpoint, which passes the list to every
participating engine. 200 and 202 are success (202 means the engine has not
yet fetched the key file). Anything else is a failure with its reason.

Test options: `--site` and `--base` point the URL rules and the live fetch
elsewhere, `--endpoint` sends to a test server, `--dry-run` prints the request
instead of sending it.
"""
import argparse
import hashlib
import json
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

SITE = "https://saffronofkashmir.com"
ENDPOINT = "https://api.indexnow.org/indexnow"
MAX_URLS = 10000          # IndexNow's limit per request
UA = "saffronofkashmir-indexnow/1.0 (+https://github.com/Cyber-Kash/saffronofkashmir)"
# Cloudflare Web Analytics' injected beacon and the newline after it.
BEACON = re.compile(rb"<script\b[^>]*static\.cloudflareinsights\.com/beacon[^>]*>\s*</script>\n?")

REASONS = {
    400: "the request was malformed",
    403: "the key was not accepted (the key file is missing or does not hold the key)",
    422: "an address is not on this host, or the key does not match it",
    429: "too many requests; the engines are rate-limiting this site",
}


def die(msg, code=2):
    print("ERROR: " + msg, file=sys.stderr)
    sys.exit(code)


def git(*args, check=True):
    r = subprocess.run(["git", *args], capture_output=True)
    if check and r.returncode != 0:
        die("git %s failed: %s" % (" ".join(args), r.stderr.decode(errors="replace").strip()))
    return r


def show(rev, path):
    """Bytes of a file at a commit, or None if it is not there."""
    r = git("show", "%s:%s" % (rev, path), check=False)
    return r.stdout if r.returncode == 0 else None


def url_for(path, site):
    """The address a generated HTML file is served at, or None for other files.

    Mirrors pageUrl() in assets/admin/templates.js: a folder's index.html is
    served at the folder with a trailing slash, any other .html without the
    extension. The sitemap check in sitemap() proves the two still agree.
    """
    if path == "index.html":
        return site + "/"
    if path.endswith("/index.html"):
        return site + "/" + path[: -len("index.html")]
    if path.endswith(".html"):
        return site + "/" + path[: -len(".html")]
    return None


def path_for(url, site):
    """The file a sitemap address is served from: the inverse of url_for()."""
    rest = url[len(site):]
    if rest in ("", "/"):
        return "index.html"
    rest = rest.lstrip("/")
    return rest + "index.html" if rest.endswith("/") else rest + ".html"


def sitemap(rev, site, required):
    raw = show(rev, "sitemap.xml")
    if raw is None:
        if required:
            die("sitemap.xml is missing at %s, so the pages to send cannot be worked out." % rev)
        return set()
    urls = set(re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", raw.decode("utf-8")))
    if not required:
        return urls
    if not urls:
        die("sitemap.xml at %s lists no addresses. Refusing to report that nothing changed." % rev)
    bad = [u for u in sorted(urls) if not u.startswith(site)]
    if bad:
        die("sitemap.xml at %s has %d address(es) not on %s, e.g. %s. The site address in this "
            "script and in the sitemap disagree." % (rev, len(bad), site, bad[0]))
    missing = [u for u in sorted(urls) if show(rev, path_for(u, site)) is None]
    if missing:
        die("%d sitemap address(es) at %s map to no file, e.g. %s -> %s. The URL rules in "
            "url_for() no longer match templates.js; fix them before trusting this script."
            % (len(missing), rev, missing[0], path_for(missing[0], site)))
    return urls


def cmd_urls(a):
    after = sitemap(a.after, a.site, required=True)
    before = sitemap(a.before, a.site, required=False)
    out = git("diff", "--name-only", "--no-renames", a.before, a.after).stdout.decode()
    changed = [p for p in out.splitlines() if p]
    pages = {u for u in (url_for(p, a.site) for p in changed) if u}
    send = (pages & (after | before)) | (after ^ before)
    print("examined %d changed file(s) and %d sitemap address(es) (%d before); "
          "%d page(s) to send, %d of them new and %d removed"
          % (len(changed), len(after), len(before), len(send),
             len(after - before), len(before - after)), file=sys.stderr)
    for u in sorted(send):
        print(u)


def read_urls(path):
    with open(path, encoding="utf-8") as f:
        return [line.strip() for line in f if line.strip()]


def cmd_wait_live(a):
    urls = read_urls(a.urls)
    probe = None
    for u in urls:
        body = show(a.after, path_for(u, a.site))
        if body is not None:
            probe, want = u, hashlib.sha256(BEACON.sub(b"", body)).hexdigest()
            break
    if probe is None:
        print("no changed page still exists to check against; waiting %ds instead" % a.fallback_wait,
              file=sys.stderr)
        time.sleep(a.fallback_wait)
        return
    live = a.base + probe[len(a.site):]
    print("waiting for %s to match commit %s" % (live, a.after[:7]), file=sys.stderr)
    start = time.time()
    while True:
        try:
            req = urllib.request.Request(live + ("&" if "?" in live else "?") + "indexnow=" + a.after[:12],
                                         headers={"User-Agent": UA, "Accept": "*/*",
                                                  "Cache-Control": "no-cache"})
            with urllib.request.urlopen(req, timeout=30) as r:
                got = hashlib.sha256(BEACON.sub(b"", r.read())).hexdigest()
            state = "match" if got == want else "old"
        except (urllib.error.URLError, OSError) as e:
            state = "error: %s" % e
        waited = int(time.time() - start)
        print("  %4ds %s" % (waited, state), file=sys.stderr)
        if state == "match":
            print("live after %ds" % waited, file=sys.stderr)
            return
        if waited >= a.timeout:
            print("::warning::%s did not match commit %s after %ds. Sending anyway. If this repeats "
                  "on every deploy, the live HTML is being rewritten on the way out and this wait "
                  "should be revisited." % (live, a.after[:7], waited))
            return
        time.sleep(a.interval)


def cmd_submit(a):
    urls = read_urls(a.urls)
    if not urls:
        print("no pages to send", file=sys.stderr)
        return
    if len(urls) > MAX_URLS:
        die("%d pages is over IndexNow's limit of %d per request." % (len(urls), MAX_URLS))
    if not re.fullmatch(r"[A-Za-z0-9-]{8,128}", a.key):
        die("the IndexNow key must be 8-128 letters, digits or dashes.")
    keyfile = show(a.after, a.key + ".txt")
    if keyfile is None or keyfile.decode("utf-8", "replace").strip() != a.key:
        die("%s.txt is not at the site root in commit %s, or does not hold the key. Without it every "
            "engine refuses the request (403)." % (a.key, a.after[:7]))
    host = a.site.split("://", 1)[1].rstrip("/")
    body = {"host": host, "key": a.key, "keyLocation": "%s/%s.txt" % (a.site, a.key), "urlList": urls}
    if a.dry_run:
        print(json.dumps(body, indent=2))
        return
    req = urllib.request.Request(a.endpoint, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json; charset=utf-8",
                                          "User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            code, text = r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        code, text = e.code, e.read().decode("utf-8", "replace")
    except (urllib.error.URLError, OSError) as e:
        die("could not reach %s: %s" % (a.endpoint, e), 1)
    if code in (200, 202):
        print("IndexNow accepted %d page(s) (HTTP %d%s)"
              % (len(urls), code, ", key not yet checked by the engines" if code == 202 else ""))
        return
    die("IndexNow refused the request: HTTP %d, %s. %s"
        % (code, REASONS.get(code, "unexpected response"), text.strip()[:300]), 1)


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--site", default=SITE, help="site address the URL rules use (default %(default)s)")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("urls", help="list the pages that changed between two commits")
    s.add_argument("--before", required=True)
    s.add_argument("--after", required=True)
    s.set_defaults(fn=cmd_urls)

    s = sub.add_parser("wait-live", help="wait until a changed page is live")
    s.add_argument("--after", required=True)
    s.add_argument("--urls", required=True)
    s.add_argument("--base", default=None, help="fetch from here instead of --site (testing)")
    s.add_argument("--timeout", type=int, default=900)
    s.add_argument("--interval", type=int, default=15)
    s.add_argument("--fallback-wait", type=int, default=120)
    s.set_defaults(fn=cmd_wait_live)

    s = sub.add_parser("submit", help="send the pages to IndexNow")
    s.add_argument("--after", required=True)
    s.add_argument("--urls", required=True)
    s.add_argument("--key", required=True)
    s.add_argument("--endpoint", default=ENDPOINT)
    s.add_argument("--dry-run", action="store_true")
    s.set_defaults(fn=cmd_submit)

    a = p.parse_args()
    if getattr(a, "base", "x") is None:
        a.base = a.site
    a.fn(a)


if __name__ == "__main__":
    main()
