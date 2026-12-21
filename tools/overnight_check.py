"""Nightly: do the live site's overnight candles match the exchange tape? One plain answer, posted only when not.

The owner's ask (2026-12-14): the 24-hour view's overnight candles (20:00 to 04:00 New York, trading 21:00 to 04:00
Sunday to Thursday nights) must be watched every night, not checked by hand. This tool reads, for a fixed list of
names that trade a lot overnight:

  * ours    GET /api/overnight-bars/{T}?tf=1|5&sessions=1 on the live site, signed in as the synthetic MEMBER
            (`bench@uctintelligence.internal`, BENCH_EMAIL / BENCH_PASSWORD), read-only
  * theirs  the vendor's own minute (and 5-minute) aggregates for the same trading day (MASSIVE_API_KEY)

and grades every SETTLED bucket (closed at least SETTLE_S ago) of tonight's session:

  OK          every settled bucket the vendor has, we have, with the same open, high, low, close and volume
  MISSING     the vendor has a settled bucket we do not
  WRONG       both have it, a price or the volume differs
  EXTRA       we have a bucket the vendor still lacks EXTRA_GRACE_S after it closed (the vendor publishes its own
              aggregates late at times: KORU 2026-12-13 22:07 had real trades and no vendor minute for >10 min)
  BEHIND      the vendor has a settled bucket newer than our newest
  NOT LIVE    the session is open and the site says it is not
  CAN'T CHECK a source did not answer (never read as OK: an absence is evidence only if the instrument could
              have seen a presence)

Exit: 0 all OK (or no session tonight) · 1 a problem · 2 could not check.

    python tools/overnight_check.py                 # report to stdout
    python tools/overnight_check.py --post          # also post to Discord when not OK (and on --heartbeat)
    python tools/overnight_check.py --post --heartbeat   # always post (the week's first run says it is alive)
    python tools/overnight_check.py --env-file C:/path/.env   # read any of the variables below that are unset
    python tools/overnight_check.py --self-check    # proves every verdict can fire, offline

Variables: BENCH_EMAIL, BENCH_PASSWORD, MASSIVE_API_KEY, and the webhook OVERNIGHT_CHECK_WEBHOOK, else
DISCORD_SYSTEM_ALERTS_WEBHOOK_URL. Nothing is printed of any of them. Every request to the site is a GET except the
sign-in. Nothing here writes to the site, the vendor, or the repo.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from http.cookiejar import CookieJar
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
SITE = "https://uctintelligence.com"
VENDOR = "https://api.massive.com"
UA = "Mozilla/5.0 (UCT overnight check)"      # Cloudflare refuses a bare client user agent
#: Names that trade a lot overnight (the 2026-12-10 ranking by overnight dollar volume, the top of it).
NAMES = ("NVDA", "TSLA", "SPY", "QQQ", "SOXL", "TQQQ", "SQQQ", "SOXS", "AMD", "MU", "AAPL", "META", "AMZN", "MSFT",
         "GOOGL", "PLTR", "HOOD", "COIN", "MSTR", "INTC", "AVGO", "TSM", "IWM", "IBIT", "GLD", "SLV", "SMCI", "ORCL",
         "NFLX", "ARM")
TFS = ("1", "5")
SETTLE_S = 180          # a bucket closed this long ago is settled on both sides
EXTRA_GRACE_S = 900     # the vendor's own aggregate may lag its tape this long
PRICE_TOL = 0.0051
SESSION_OPEN_H, SESSION_CLOSE_H = 21, 4      # trades 21:00 to 04:00 ET, Sunday to Thursday nights


class SourceError(Exception):
    pass


# ── the rule ────────────────────────────────────────────────────────────────────────────────────────────────────
def session_open(now: float) -> bool:
    """Is the overnight session trading at `now` (21:00 to 04:00 ET, Sunday to Thursday nights)?"""
    x = dt.datetime.fromtimestamp(now, ET)
    if x.hour >= SESSION_OPEN_H:
        return x.weekday() in (6, 0, 1, 2, 3)          # Sunday..Thursday evening
    if x.hour < SESSION_CLOSE_H:
        return x.weekday() in (0, 1, 2, 3, 4)          # Monday..Friday early morning
    return False


def session_start(now: float) -> int:
    """Unix second of the 21:00 ET that opened the session `now` is in (or the most recent one)."""
    x = dt.datetime.fromtimestamp(now, ET)
    day = x.date() if x.hour >= SESSION_OPEN_H else x.date() - dt.timedelta(days=1)
    return int(dt.datetime(day.year, day.month, day.day, SESSION_OPEN_H, tzinfo=ET).timestamp())


def trade_date(now: float) -> str:
    """The vendor files an overnight minute under the trading day it ENDS in: the day after the 21:00 that opened it."""
    return (dt.datetime.fromtimestamp(session_start(now), ET).date() + dt.timedelta(days=1)).isoformat()


def _same(a: dict, b: dict) -> bool:
    return all(abs(float(a[k]) - float(b[k])) <= PRICE_TOL for k in ("o", "h", "l", "c")) \
        and abs(float(a.get("v") or 0) - float(b.get("v") or 0)) <= max(1.0, 0.001 * float(b.get("v") or 0))


def grade(ours: list[dict], theirs: list[dict], tf_s: int, now: float, start: int) -> list[tuple[str, str]]:
    """Problems in one name's series at one timeframe, as (verdict, detail). Empty = OK.

    `ours`/`theirs`: rows {t (unix s, bucket start), o, h, l, c, v}. Only buckets at or after `start` count."""
    om = {int(b["t"]): b for b in ours if int(b["t"]) >= start}
    vm = {int(b["t"]): b for b in theirs if int(b["t"]) >= start}
    hm = lambda t: dt.datetime.fromtimestamp(t, ET).strftime("%H:%M")  # noqa: E731
    out: list[tuple[str, str]] = []
    settled = [t for t in vm if t + tf_s + SETTLE_S <= now]
    for t in sorted(settled):
        if t not in om:
            out.append(("MISSING", hm(t)))
        elif not _same(om[t], vm[t]):
            o, v = om[t], vm[t]
            out.append(("WRONG", f"{hm(t)} ours {o['o']}/{o['h']}/{o['l']}/{o['c']} v{o.get('v')} "
                                 f"vendor {v['o']}/{v['h']}/{v['l']}/{v['c']} v{v.get('v')}"))
    for t in sorted(om):
        if t not in vm and t + tf_s + EXTRA_GRACE_S <= now:
            out.append(("EXTRA", hm(t)))
    if settled and om and max(settled) > max(om):
        out.append(("BEHIND", f"ours ends {hm(max(om))}, vendor has {hm(max(settled))}"))
    return out


# ── the sources ─────────────────────────────────────────────────────────────────────────────────────────────────
def _get_json(opener, url: str, timeout: float = 30.0, tries: int = 3):
    last = None
    for i in range(tries):
        try:
            with opener.open(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=timeout) as r:
                return json.load(r)
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as e:
            last = e
            time.sleep(1.5 * (i + 1))
    raise SourceError(f"{url.split('?')[0].replace(VENDOR, 'vendor').replace(SITE, 'site')}: {type(last).__name__}")


def site_session():
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))
    # tools/synthetic_session.py signs this session OUT when the run ends, however it ends (2026-12-21: this tool
    # POSTed /api/auth/login itself and never signed out, leaving a live 30-day login per run).
    try:
        from tools import synthetic_session as S  # noqa: PLC0415 -- package import
    except ImportError:
        import synthetic_session as S  # noqa: PLC0415 -- script import (tools/ on sys.path)
    try:
        S.sign_in_urllib(op, SITE, "bench", timeout=30)
    except S.MissingCredentials:
        raise SourceError("no synthetic member login (BENCH_EMAIL / BENCH_PASSWORD)")
    except S.NotSynthetic:
        raise SourceError("no synthetic member login (BENCH_EMAIL must be an @uctintelligence.internal account)")
    except (S.SignInError, urllib.error.URLError) as e:
        raise SourceError(f"sign-in failed: {type(e).__name__}")
    me = _get_json(op, SITE + "/api/auth/me")
    if not str((me.get("user") or {}).get("email", "")).endswith("@uctintelligence.internal"):
        raise SourceError("signed in as something other than the synthetic member")
    return op


def ours_for(op, sym: str, tf: str, sessions: int = 1) -> dict:
    return _get_json(op, f"{SITE}/api/overnight-bars/{sym}?tf={tf}&sessions={sessions}")


def theirs_for(sym: str, tf: str, day: str, key: str) -> list[dict]:
    q = urllib.parse.urlencode({"adjusted": "true", "sort": "asc", "limit": 50000, "apiKey": key})
    j = _get_json(urllib.request.build_opener(), f"{VENDOR}/v2/aggs/ticker/{sym}/range/{tf}/minute/{day}/{day}?{q}")
    return [{"t": int(x["t"]) // 1000, "o": x["o"], "h": x["h"], "l": x["l"], "c": x["c"], "v": x.get("v", 0)}
            for x in (j.get("results") or [])]


# ── one run ─────────────────────────────────────────────────────────────────────────────────────────────────────
def run(now: float | None = None) -> dict:
    """`now` given (a past moment, `--at`): grade that night's session as it stood then. The site is asked for two
    sessions so a finished one is still in its answer, and its live flag is not judged (it describes today)."""
    replay = now is not None
    now = time.time() if now is None else now
    report = {"at": dt.datetime.fromtimestamp(now, ET).strftime("%a %Y-%m-%d %H:%M ET"), "session": session_open(now),
              "names": len(NAMES), "problems": [], "cant": [], "buckets": 0}
    if not report["session"]:
        report["verdict"] = "NO SESSION"
        return report
    key = os.environ.get("MASSIVE_API_KEY", "")
    if not key:
        report["cant"].append("no MASSIVE_API_KEY")
        report["verdict"] = "CAN'T CHECK"
        return report
    try:
        op = site_session()
    except SourceError as e:
        report["cant"].append(str(e))
        report["verdict"] = "CAN'T CHECK"
        return report
    start, day = session_start(now), trade_date(now)
    for sym in NAMES:
        for tf in TFS:
            try:
                theirs = theirs_for(sym, tf, day, key)        # the vendor first: ours is then the newer read
                body = ours_for(op, sym, tf, 2 if replay else 1)
            except SourceError as e:
                report["cant"].append(f"{sym} {tf}m: {e}")
                continue
            if replay:
                pass
            elif not body.get("live"):
                report["problems"].append((sym, tf, "NOT LIVE", f"site says the session is not live (trade date {body.get('trade_date')})"))
            if not replay and body.get("trade_date") != day:
                report["problems"].append((sym, tf, "WRONG DAY", f"site files tonight under {body.get('trade_date')}, vendor under {day}"))
            report["buckets"] += sum(1 for b in theirs if int(b["t"]) >= start)
            for verdict, detail in grade(body.get("bars") or [], theirs, int(tf) * 60, now, start):
                report["problems"].append((sym, tf, verdict, detail))
    report["verdict"] = "PROBLEM" if report["problems"] else ("CAN'T CHECK" if report["cant"] else "OK")
    return report


def render(report: dict) -> str:
    lines = [f"Overnight candles check, {report['at']}: **{report['verdict']}**"]
    if report["verdict"] == "NO SESSION":
        lines.append("No overnight session is trading now (21:00 to 04:00 ET, Sunday to Thursday nights).")
        return "\n".join(lines)
    lines.append(f"{report['names']} names at 1m and 5m against the vendor's own bars; {report['buckets']} vendor buckets tonight.")
    by = {}
    for sym, tf, verdict, detail in report["problems"]:
        by.setdefault(verdict, []).append(f"{sym} {tf}m {detail}")
    for verdict, items in sorted(by.items()):
        lines.append(f"{verdict} ({len(items)}): " + "; ".join(items[:8]) + (" ..." if len(items) > 8 else ""))
    if report["cant"]:
        lines.append(f"Could not check ({len(report['cant'])}): " + "; ".join(report["cant"][:5]))
    return "\n".join(lines)


def post(text: str) -> None:
    hook = os.environ.get("OVERNIGHT_CHECK_WEBHOOK") or os.environ.get("DISCORD_SYSTEM_ALERTS_WEBHOOK_URL") or ""
    if not hook.startswith("https://"):
        raise SourceError("no Discord webhook (OVERNIGHT_CHECK_WEBHOOK or DISCORD_SYSTEM_ALERTS_WEBHOOK_URL)")
    req = urllib.request.Request(hook, data=json.dumps({"content": text[:1900]}).encode(), method="POST",
                                 headers={"User-Agent": UA, "Content-Type": "application/json"})
    urllib.request.urlopen(req, timeout=20).read()


def load_env_file(path: str) -> None:
    """Fill UNSET variables from a KEY=value file. Values are never printed."""
    with open(path, encoding="utf-8", errors="ignore") as fh:
        for line in fh:
            if "=" not in line or line.lstrip().startswith("#"):
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            if k and not os.environ.get(k):
                os.environ[k] = v.strip().strip('"\'')


# ── proof that every verdict can fire ───────────────────────────────────────────────────────────────────────────
def self_check() -> int:
    s = int(dt.datetime(2026, 12, 13, 21, tzinfo=ET).timestamp())
    now = s + 3600
    bar = lambda t, c=10.0, v=100: {"t": t, "o": c, "h": c, "l": c, "c": c, "v": v}  # noqa: E731
    vend = [bar(s + 60 * i) for i in range(50)]
    gap = [b for b in vend if b["t"] != s + 600]
    cases = {                                    # name: (ours, the vendor's, the distinct verdicts wanted)
        "OK": (vend, vend, set()),
        "MISSING": (gap, vend, {"MISSING"}),
        "WRONG price": ([bar(b["t"], 10.5) if b["t"] == s + 600 else b for b in vend], vend, {"WRONG"}),
        "WRONG volume": ([bar(b["t"], v=500) if b["t"] == s + 600 else b for b in vend], vend, {"WRONG"}),
        "EXTRA": (vend, gap, {"EXTRA"}),
        "BEHIND": (vend[:30], vend, {"MISSING", "BEHIND"}),
    }
    bad = 0
    for name, (ours, theirs, want) in cases.items():
        got = {v for v, _ in grade(ours, theirs, 60, now, s)}
        ok = got == want
        bad += not ok
        print(f"{'pass' if ok else 'FAIL'}  {name}: {sorted(got)}")
    # an unsettled newest bucket is never missing; a vendor-only late bucket inside the grace is never extra
    young = [bar(now - 90)]
    got = grade([], young, 60, now, s)
    bad += bool(got)
    print(f"{'pass' if not got else 'FAIL'}  unsettled bucket ignored: {got}")
    for t, want in ((dt.datetime(2026, 12, 13, 22, tzinfo=ET), True), (dt.datetime(2026, 12, 14, 3, tzinfo=ET), True),
                    (dt.datetime(2026, 12, 11, 22, tzinfo=ET), False), (dt.datetime(2026, 12, 12, 2, tzinfo=ET), False),
                    (dt.datetime(2026, 12, 13, 20, 30, tzinfo=ET), False), (dt.datetime(2026, 12, 14, 12, tzinfo=ET), False)):
        got = session_open(t.timestamp())
        bad += got != want
        print(f"{'pass' if got == want else 'FAIL'}  session_open({t:%a %H:%M}) = {got}")
    td = trade_date(dt.datetime(2026, 12, 13, 22, tzinfo=ET).timestamp())
    bad += td != "2026-12-14"
    print(f"{'pass' if td == '2026-12-14' else 'FAIL'}  Sunday 22:00 files under {td}")
    return 1 if bad else 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--post", action="store_true")
    ap.add_argument("--heartbeat", action="store_true")
    ap.add_argument("--env-file", action="append", default=[])
    ap.add_argument("--self-check", action="store_true")
    ap.add_argument("--at", help="grade the session as of this New York time, e.g. '2026-12-14 03:50' (a replay; never posts)")
    a = ap.parse_args(argv)
    if a.self_check:
        return self_check()
    for p in a.env_file:
        try:
            load_env_file(p)
        except OSError as e:
            print(f"env file not read: {type(e).__name__}")
    at = dt.datetime.strptime(a.at, "%Y-%m-%d %H:%M").replace(tzinfo=ET).timestamp() if a.at else None
    if at is not None:
        a.post = False
    report = run(at)
    text = render(report)
    print(text)
    code = {"OK": 0, "NO SESSION": 0, "PROBLEM": 1}.get(report["verdict"], 2)
    if a.post and (code != 0 or (a.heartbeat and report["verdict"] != "NO SESSION")):
        try:
            post(text)
        except (SourceError, urllib.error.URLError) as e:
            print(f"not posted: {e}")
            return code or 2
    return code


if __name__ == "__main__":
    sys.exit(main())
