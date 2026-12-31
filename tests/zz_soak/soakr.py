"""soakr.py <repo> <port> <minutes>: the real reader and runtime against soakv.py, minute by minute: every trade once, how late, how much memory, how long a frame waited."""
import asyncio, collections, gc, json, os, ssl, sys, time, logging
repo, port, minutes = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
sys.path.insert(0, repo)
os.environ.update(MASSIVE_WS_URL=f"wss://localhost:{port}", MASSIVE_API_KEY='local-test', INGEST_HOT_STANDBY='1', STREAM_SCOPED_CHANNELS='1', UNIVERSE_STREAM_ENABLED='0')
logs = collections.Counter()
class Seen(logging.Handler):
    def emit(self, r):
        logs[r.getMessage()[:70]] += 1
        if r.name.endswith('bar_stream') and ('onnect' in r.getMessage() or 'no frame' in r.getMessage() or 'auth' in r.getMessage()): when.append(time.strftime('%H:%M:%S', time.gmtime()) + ' ' + r.getMessage()[13:75])
when = []
logging.basicConfig(level=logging.WARNING, handlers=[Seen()]); logging.getLogger('api.services.bar_stream').setLevel(logging.INFO)
ssl.create_default_context = lambda *a, **k: ssl._create_unverified_context()
from api.services import bar_stream as bs, ingest_runtime as ir
rt = ir.IngestRuntime(seeding=False); on = rt.on_bar
M = collections.defaultdict(lambda: {'n': 0, 'v': 0, 'am': 0, 'late': []}); told = []
def on_bar(sym, p, kind):
    m = M[p['t'] // 60000]
    if kind == 'T': m['n'] += 1; m['v'] += p['s']; (m['late'].append(time.time() * 1000 - p['t']) if not m['n'] % 7 else None)
    elif kind == 'AM': m['am'] += 1
    on(sym, p, kind)
def rss():
    try: return next(int(l.split()[1]) // 1024 for l in open('/proc/self/status') if l.startswith('VmRSS'))
    except Exception: return -1
async def main():
    second = ir.massive_reconnect.MaxConnLadder()
    for n, p in (('first', rt.policy), ('second', second)):
        old = p.on_connected
        def both(c, n=n, old=old): told.append((n, int(time.time()) % 3600)); old(c)
        p.on_connected = both
    task = asyncio.create_task(bs._run_websocket(on_bar, policy=rt.policy, standby_policy=second))
    while not M: await asyncio.sleep(0.05)
    t0 = time.time(); mem = {}; beat = collections.defaultdict(float); wait = {}
    end = (int(t0) // 60 + minutes) * 60 + 1
    while time.time() < end:
        a = time.monotonic(); await asyncio.sleep(0.05); k = int(time.time()) // 60
        beat[k] = max(beat[k], time.monotonic() - a - 0.05); mem[k] = max(mem.get(k, 0), rss()) if int(a * 20) % 20 == 0 else mem.get(k, 0)
        wait[k] = max(wait.get(k, 0), bs.behind_s() if hasattr(bs, 'behind_s') else 0)
        if task.done(): print('reader: the reader ended', task.exception(), flush=True); break
    await asyncio.sleep(1.5)
    want = {}
    try: want = json.load(open(f'soak_{port}.json'))['sent']
    except Exception as e: print('no list of what was sent', e)
    rows = []
    for i, k in enumerate(sorted(M)):
        m = M[k]; w = want.get(str(k), [0, 0]); l = sorted(m['late']) or [0]
        rows.append('%d: %s late %d/%d/%d wait %.2f beat %d mem %d am %d' % (i, 'all' if [m['n'], m['v']] == w else '%d of %d' % (m['n'], w[0]), l[len(l) // 2], l[int(len(l) * .99)], l[-1], wait.get(k, 0), beat[k] * 1000, mem.get(k, 0), m['am']))
    print('reader minutes (late ms middle/99 in 100/most, longest wait s, beat ms, memory MB, minute bars) ' + ' ; '.join(rows) + ' | gaps %s told %s | cpu %.0f s | log %s | when %s' % (bs._hot['gaps'], told, time.process_time(), dict(logs.most_common(6)), when), flush=True)
    os._exit(0)
asyncio.run(main())
