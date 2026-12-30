"""The real multi-process bars-api under a live feed, every answer judged. Scratch, never merged.
e2e_drive.py <repo> <own tail 0|1> <workers> <names> <extra names> <readers> <asks a second> <seconds> <out.json> [HH:MM ET]
Every push grows each name's forming 5m by exactly one share, so a candle's volume says which push it was built from."""
import e2e_clock  # noqa: F401
import collections, http.client, json, os, random, shutil, subprocess, sys, tempfile, threading, time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
repo, own = os.path.abspath(sys.argv[1]), sys.argv[2]; workers, n_names, extra, readers = (int(x) for x in sys.argv[3:7]); rate, secs, out = float(sys.argv[7]), float(sys.argv[8]), sys.argv[9]
at = sys.argv[10] if len(sys.argv) > 10 else "12:20"; HERE = os.path.dirname(os.path.abspath(__file__)); ET = ZoneInfo("America/New_York")
hh, mm = map(int, at.split(":")); day = datetime(2026, 12, 29, tzinfo=ET); start = day.replace(hour=hh, minute=mm)
OFF = start.timestamp() - time.time(); PORT = 18300 + int(own); NAMES = ["S%02d" % i for i in range(n_names)]; MORE = ["Z%04d" % i for i in range(extra)]; now = lambda: time.time() + OFF
data = tempfile.mkdtemp(prefix="e2e_"); db = os.path.join(data, "bars.db")
os.environ.update({"DATA_DIR": data, "BARS_DB_PATH": db}); sys.path.insert(0, repo)
def days(n):
    d, got = day, []
    while len(got) < n:
        d -= timedelta(days=1)
        if d.weekday() < 5 and (d.month, d.day) not in ((12, 25), (11, 26), (11, 27), (12, 24)): got.append(d)
    return got[::-1]
def bars_of(name, d, upto):
    r, px, rows = random.Random(f"{name}{d:%Y%m%d}"), 50.0 + int(name[1:]), []
    for k in range(192):
        t = int((d.replace(hour=4) + timedelta(minutes=5 * k)).timestamp())
        if t >= upto: break
        o = px; px = round(px + r.choice((-.05, -.02, 0, .02, .05)), 2); rows.append(dict(t=t, o=o, h=round(max(o, px) + .01, 2), l=round(min(o, px) - .01, 2), c=px, v=r.randint(1000, 90000)))
    return rows
from api.services import bars_fetch as bf, bars_sqlite as bs
bs._DB_PATH = db; bs.bump_db_epoch(); bs.init_db(); cur = int(start.timestamp()) // 300 * 300; truth = {}
for n in NAMES:
    hist = [b for d in days(40) for b in bars_of(n, d, 1 << 40)]; today = bars_of(n, day, cur); bs.put_bars(n, "5", hist + today)
    q = bf._resample_derived("15", hist); bs.put_bars(n, "15", q)
    for tf in ("30", "60"): bs.put_bars(n, tf, bf._resample_derived(tf, q))
    truth[n] = {b["t"]: b for b in today}
# (the start throws a store of fewer than 2,000 names away as half installed)
with bs._WRITE_LOCK: bs._conn().executemany("INSERT INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES(?,'D',20261229,1,1,1,1,1)", [("Q%04d" % i,) for i in range(2100)]); bs._conn().commit()
bs._conn().execute("PRAGMA wal_checkpoint(TRUNCATE)"); bs._conn().close(); bs.bump_db_epoch()
bad_env = ("MASSIVE", "POLYGON", "R2_", "AWS_", "S3_", "FMP", "FINNHUB", "OPENAI", "ANTHROPIC", "PUSH_SECRET", "DATABASE_URL", "DATA_SYNC", "RAILWAY", "DISCORD", "SMOKE", "BENCH", "TOKEN", "SECRET", "API_KEY", "PASSWORD", "PYTEST")
env = {k: v for k, v in os.environ.items() if not any(t in k.upper() for t in bad_env)}
env.update({"E2E_OFFSET": repr(OFF), "E2E_NAMES": str(n_names), "PYTHONPATH": HERE + os.pathsep + repo, "DATA_DIR": data, "BARS_DB_PATH": db, "BARS_API_ENABLED": "1", "PORT": str(PORT), "BARS_API_WORKERS": str(workers),
            "BARS_API_LEADER_PORT": str(PORT + 900), "PUSH_SECRET": "local-test", "BARS_LIVE_COVERAGE_ENABLED": "1", "BARS_READ_OWN_TAIL": own, "BARS_LOCAL_DERIVE_DEADLINE_SECONDS": "0.15", "BARS_API_WARMUP": "0", "BARS_META_FLUSH_SECONDS": "1.0",
            "BARS_OFFGRID_SWEEP": "0", "HTTP_PROXY": "http://127.0.0.1:9", "HTTPS_PROXY": "http://127.0.0.1:9", "NO_PROXY": "127.0.0.1,localhost", "PYTHONIOENCODING": "utf-8", "PYTHONUNBUFFERED": "1", "BARS_API_LISTEN_HOST": "127.0.0.1"})
if hasattr(os, "sched_setaffinity"): env["BARS_API_PIN_CPUS_ENABLED"] = "1"
log = open(out + ".server.log", "w", encoding="utf-8"); srv = subprocess.Popen([sys.executable, os.path.join(HERE, "e2e_serve.py"), str(PORT), str(workers)], cwd=repo, env=env, stdout=log, stderr=subprocess.STDOUT)
AUTH = {"Authorization": "Bearer local-test"}; new = lambda: http.client.HTTPConnection("127.0.0.1", PORT, timeout=20)
def ask(path, body=None, conn=None):
    c = conn or new(); c.request("POST" if body is not None else "GET", path, body=body, headers={**AUTH, **({"Content-Type": "application/json"} if body is not None else {})})
    r = c.getresponse(); b = r.read(); h = {k.lower(): v for k, v in r.getheaders()}
    if conn is None: c.close()
    return r.status, h, b
t0 = time.time(); up = False
while time.time() - t0 < 180 and not up:
    try: up = ask("/api/health")[0] == 200
    except OSError: pass
    time.sleep(0.5)
print("server up:", up, "after", round(time.time() - t0), "s", flush=True); time.sleep(8)
epoch, base = int(now() * 1000), int(now()) // 300 * 300; version = seq = acked = 0; states = {}; stop = threading.Event(); push_ms = []; push_bad = []; rnd = random.Random(9); opened = {n: {} for n in NAMES}; more = {}
def feed():
    global version, acked, seq
    c = new()
    while not stop.is_set():
        a = time.time(); t = int(now()) // 300 * 300; rows = []; v = version + 1
        for n in NAMES:
            b = opened[n].get(t)
            if b is None:
                last = opened[n][max(opened[n])] if opened[n] else truth[n][max(truth[n])]; b = dict(t=t, o=last["c"], h=last["c"], l=last["c"], c=last["c"], v=0)
            px = round(b["c"] + rnd.choice((-.03, -.01, 0, .01, .03)), 2); b = dict(b, c=px, h=max(b["h"], px), l=min(b["l"], px), v=b["v"] + 1); opened[n] = {**opened[n], t: b}; rows.append([n, t, b["o"], b["h"], b["l"], b["c"], b["v"]])
        rows += [[z, t, 10.0, 10.5, 9.5, 10.0 + (v % 9) / 100, v] for z in MORE]
        states[v] = {n: opened[n] for n in NAMES}; version = v; seq += 1
        try: st, _, body = ask("/internal/live-bars", json.dumps({"epoch_ms": epoch, "seq": seq, "acked": seq - 1, "first_full_bucket_ms": base * 1000, "watermark_ms": (int(now()) // 60 * 60 - 60) * 1000, "rows": rows}).encode(), c)
        except Exception as e: st, body = 0, repr(e).encode(); c = new()
        if st == 200 and b'"accepted"' in body and b"resync" not in body: acked = v
        else: push_bad.append((st, body[:120].decode("utf-8", "replace")))
        push_ms.append((time.time() - a) * 1000); time.sleep(max(0.0, 1.0 - (time.time() - a)))
VIEWS = (("15", "eth"), ("15", "rth"), ("30", "eth"), ("30", "rth"), ("60", "eth"), ("60", "rth")); got = []
def by_of(st, h): return f"status {st}" if st != 200 else "leader: " + h.get("x-bars-leader-for", "?") if h.get("x-bars-served-by") == "leader" else "own tail" if h.get("x-bars-tail") else "plain"
def read(k):
    r = random.Random(k); c = new(); nth = 0
    while not stop.is_set():
        n = r.choice(NAMES); tf, sess = r.choice(VIEWS); nth += 1
        if nth % 6 == 0: c.close(); c = new()        # another process answers
        had = acked; a = time.perf_counter()
        try: st, h, body = ask(f"/api/bars/{n}?tf={tf}&bars=600&session={sess}", None, c)
        except Exception as e: got.append((9e3, n, tf, sess, "error " + type(e).__name__, None, had, version, a)); c = new(); continue
        ms = (time.perf_counter() - a) * 1000; got.append((ms, n, tf, sess, by_of(st, h), body[-420:] if st != 200 else body, had, version, a)); time.sleep(r.uniform(0, 2 * readers / rate))
threading.Thread(target=feed, daemon=True).start(); time.sleep(float(os.environ.get("E2E_SETTLE", "6")))
pings, last = [], {}
def ping():
    while not stop.is_set():
        a = time.perf_counter()
        try: j = json.loads(ask("/api/health")[2]); last[j["pid"]] = j; pings.append((j["role"], (time.perf_counter() - a) * 1000))
        except Exception as e: pings.append(("error " + type(e).__name__, (time.perf_counter() - a) * 1000))
        time.sleep(0.02)
for _ in range(3): threading.Thread(target=ping, daemon=True).start()
first = {}
ths = [threading.Thread(target=read, args=(k,), daemon=True) for k in range(readers)]; [t.start() for t in ths]; time.sleep(secs); stop.set(); [t.join(25) for t in ths]
def candles(n, v, tf, sess):
    """Today's candles of the asked series from the pushed 5m at version v: the server's own resample; all-hours 1h by hand."""
    five = [b for _, b in sorted({**truth[n], **states[v][n]}.items())]
    if tf == "60" and sess == "eth":
        o = {}
        for b in five: o.setdefault(b["t"] // 3600 * 3600, []).append(b)
        return [dict(t=t, o=x[0]["o"], h=max(b["h"] for b in x), l=min(b["l"] for b in x), c=x[-1]["c"], v=sum(b["v"] for b in x)) for t, x in sorted(o.items())]
    q = bf._resample_derived("15", five); return q if tf == "15" else bf._resample_derived(tf, q)
same = lambda a, b: a["t"] == b["t"] and all(abs(a[f] - b[f]) < 1e-6 for f in "ohlcv")
# the end: everything written, every process asked, all of today's candles against the feed's own
time.sleep(12); final = collections.Counter(); final_bad = []
for n in NAMES[:12]:
    for tf, sess in VIEWS:
        want = {b["t"]: b for b in candles(n, version, tf, sess)}
        for _ in range(2 * workers):
            st, h, body = ask(f"/api/bars/{n}?tf={tf}&bars=600&session={sess}"); have = [b for b in json.loads(body)["bars"] if b["t"] >= day.timestamp()]
            newest = max(want); ok = bool(have) and have[-1]["t"] == newest and all(b["t"] in want and same(b, want[b["t"]]) for b in have); final["same" if ok else "DIFFERENT"] += 1
            if not ok and len(final_bad) < 3: final_bad.append((n, tf, sess, by_of(st, h), have[-2:], [want.get(b["t"]) for b in have[-2:]]))
looks = {}
for _ in range(60):
    if len(looks) >= workers: break
    j = json.loads(ask("/api/zz-look")[2]); looks.setdefault(j["pid"], j)
srv.terminate()
try: srv.wait(15)
except subprocess.TimeoutExpired: srv.kill()
log.close(); shutil.rmtree(data, ignore_errors=True)
# judge every answer: which push is its newest candle from, and are its other candles of today from the same state?
rows, wrong = [], []
seen_at = collections.defaultdict(list)            # (name, tf, session) -> [(asked at, answered at, version of the newest candle)]
for ms, n, tf, sess, by, body, had, after, asked in got:
    lag = None
    if body is not None and not by.startswith("status"):
        have = [b for b in json.loads(body)["bars"] if b["t"] >= day.timestamp()]
        for v in list(range(after, max(0, had - 60), -1)):
            want = candles(n, v, tf, sess)
            if have and same(want[-1], have[-1]):
                lag = had - v; w = {b["t"]: b for b in want}
                if not all(b["t"] in w and same(b, w[b["t"]]) for b in have): lag = None
                break
        if lag is None: wrong.append((n, tf, sess, by, have[-2:], had, after))
    if lag is not None: seen_at[n, tf, sess].append((asked, asked + ms / 1000, had - lag, by))
    rows.append((ms, tf, sess, by, lag))
# an answer asked for after another one had arrived may never be older than that one, whichever process gave either
back = []
for k, xs in seen_at.items():
    xs.sort()
    for i, x in enumerate(xs):
        old = [y for y in xs[:i] if y[1] <= x[0] and y[2] > x[2]]
        if old: back.append((*k, x[3], x[2], max(y[2] for y in old), old[-1][3]))
def q(x, p): x = sorted(x); return round(x[min(len(x) - 1, int(len(x) * p))], 1) if x else None
res = {"own tail": own, "processes": workers, "names": n_names, "more names in every push": extra, "answers": len(rows), "by": dict(collections.Counter(r[3] for r in rows)), "not from any push": len(wrong), "cases": wrong[:3], "older than an answer given before": len(back), "older, cases": back[:4],
       "push ms 50/90/max": [q(push_ms, .5), q(push_ms, .9), q(push_ms, 1)], "pushes": len(push_ms), "pushes refused": push_bad[:3], "at the end": dict(final), "at the end, cases": final_bad}
for name, sel in [("all", lambda r: True)] + [(f"{tf} {s}", lambda r, tf=tf, s=s: r[1] == tf and r[2] == s) for tf, s in VIEWS] + [("by " + b, lambda r, b=b: r[3] == b) for b in sorted({r[3] for r in rows})]:
    m = [r[0] for r in rows if sel(r)]; lag = [r[4] for r in rows if sel(r) and r[4] is not None]
    res[name] = f"{len(m)} answers, ms 50/90/99/max {q(m, .5)}/{q(m, .9)}/{q(m, .99)}/{q(m, 1)}, under 60 ms {100 * sum(x < 60 for x in m) / max(1, len(m)):.1f} %, behind the newest push: {sum(x > 0 for x in lag)} (worst {max(lag, default=None)})"
lines = [l.strip() for l in open(out + ".server.log", encoding="utf-8", errors="replace") if "[own-tail]" in l]; tally = collections.Counter(); cases = []
for l in lines:
    d = json.loads(l[l.index("{"):]); cases += d.pop("cases", []); tally.update(d)
res["own-tail lines"] = {"lines": len(lines), **tally, "cases": cases[:5]}
for role in sorted({p[0] for p in pings}):
    m = [p[1] for p in pings if p[0] == role]; res["health page, " + role] = f"{len(m)} answers, ms 50/90/99/max {q(m, .5)}/{q(m, .9)}/{q(m, .99)}/{q(m, 1)}, over 100 ms {sum(x > 100 for x in m)}, over 200 ms {sum(x > 200 for x in m)}"
res["collections"] = {f"{j['role']} {p}": {"passes": j["gc"]["passes"], "max_ms": j["gc"]["max_ms"], "freezes": j["gc"]["freezes"], "set_aside": j["gc"]["set_aside"], "relief": j["gc"]["relief"], "rss_mb": j["rss_mb"]} for p, j in last.items()}
res["set aside and dead at the end"] = list(looks.values())
json.dump(res, open(out, "w"), indent=1); print(json.dumps(res, indent=1), flush=True)
