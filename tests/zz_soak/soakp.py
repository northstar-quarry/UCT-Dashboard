"""soakp.py <repo> <port> <minutes> <offset minutes>: the PRICE SERVER AS IT RUNS (its own server, reader, push and minute files), against soakv.py (port), soaksink.py (port+1 encrypted, port+2 plain) and soakc.py
(its clients, port+4). SOAK_FILES: today | none | nosnap | noroll. The day before it comes from day.gz, as after a restart."""
import asyncio, collections, http.client, json, logging, os, ssl, sys, threading, time
from datetime import timedelta, timezone
repo, port, minutes, off = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]); MODE = os.environ.get('SOAK_FILES', 'today')
sys.path.insert(0, repo)
os.environ.update(MASSIVE_WS_URL=f"wss://localhost:{port}", MASSIVE_API_KEY='local-test', PUSH_SECRET='local-test', ALLOW_LOCAL_VENDOR_SOCKETS='1', STREAM_INGEST_CONNECT='1', INGEST_CONNECT_GRACE_S='0', INGEST_HOT_STANDBY='1',
                  STREAM_SCOPED_CHANNELS='1', BARS_ORIGIN_URL=f'http://127.0.0.1:{port + 2}', BARS_UNIVERSE_STREAM_ENABLED='1', BARS_LIVE_1M_ENABLED='1', MINUTE_FRAMES_ENABLED='0' if MODE == 'none' else '1', MINUTE_FRAMES_WITH_AV='1',
                  INGEST_NO_TRADE_WATERMARK='1', INGEST_HOLD_TOP='0', INGEST_RECONNECT_MIN_GAP_S='2')
logs = collections.Counter()
class Seen(logging.Handler):
    def emit(self, r):
        m = r.getMessage()
        if r.levelno >= logging.WARNING or 'snapshot n=' in m or 'connect' in m: logs[m[:150]] += 1
logging.basicConfig(level=logging.INFO, handlers=[Seen()]); logging.getLogger('httpx').setLevel(logging.WARNING)
_mk = ssl.create_default_context
ssl.create_default_context = lambda *a, **k: ssl._create_unverified_context()
from api.services import minute_frames as mf, minute_frame_publisher as mfp, ingest_runtime as ir, bar_stream as bs, gc_watch, gil_tuning
from api import stream_ingest_main as sim
mf._et = lambda: timezone(timedelta(minutes=off))
puts = []; local = threading.local()
def put(key, body, ctype):
    """as boto3 does it: one kept connection, the body handed over in one piece"""
    t = time.time()
    for turn in (0, 1):
        try:
            c = getattr(local, 'c', None)
            if c is None: c = local.c = http.client.HTTPSConnection('localhost', port + 1, context=ssl._create_unverified_context(), timeout=60)
            c.request('PUT', '/' + key, body=body, headers={'Content-Type': ctype}); r = c.getresponse(); r.read()
            break
        except Exception:
            local.c = None
            if turn: raise
    puts.append((round(t, 2), key.rsplit('/', 1)[1][:12], len(body), round(time.time() - t, 2)))
    return True
day_gz = open('day.gz', 'rb').read() if MODE != 'none' else b''
def get(key): return day_gz if key.endswith('today.bin') else None
def daily_sets():
    names = ['ZZ' + ''.join(chr(65 + (i // 26 ** k) % 26) for k in range(3)) for i in range(12000)]; out = []
    for v in range(3): out.append({s: (50.0 + v * (i % 5 < 2), 51.0, 49.0, 50.25, 100000.0 + (v * 1000 if i % 5 < 2 else 0), 50.1) for i, s in enumerate(names)})
    return out
D = daily_sets()
if MODE != 'none':
    if MODE == 'noroll': os.environ['MINUTE_FRAMES_ROLL_EVERY'] = '100000'
    mfp._publisher = mfp.Publisher(put=put, get=get, live=mfp._socket_live, daily=lambda day: D[int(time.time()) // 60 % 3], worked_off_ms=mfp._worked_off_to_ms, arrived_ms=mfp._bar_arrived_ms, repair=None,
                                   snapshot=MODE != 'nosnap', snap_spawn=mfp._thread_spawn, delete=lambda k: True)
async def main():
    gc_watch.start(deep_ok=gc_watch.session_over); gil_tuning.apply()
    server = sim.build_server(runtime=ir.IngestRuntime(seeding=False)); stop = asyncio.Event()
    task = asyncio.create_task(sim.serve_forever(port + 4, server, stop)); beat = collections.defaultdict(float); cpu = {}; line = collections.defaultdict(float)
    print('ready', flush=True); end = (int(time.time()) // 60 + minutes) * 60 + 5
    while time.time() < end and not task.done():
        a = time.monotonic(); await asyncio.sleep(0.02); k = int(time.time()); beat[k] = max(beat[k], time.monotonic() - a - 0.02); cpu.setdefault(k, time.process_time())
        line[k] = max(line[k], bs.behind_s() if hasattr(bs, 'behind_s') else 0)
    p = mfp._publisher
    st = {} if p is None else {k: v for k, v in p.stats.items() if k.startswith('snap') or k in ('frames', 'last_encode_ms', 'today_rolls', 'upload_errors', 'incomplete_frames', 'burst_missing', 'late', 'early_files')}
    json.dump({'beat': {str(k): round(v * 1000) for k, v in beat.items()}, 'cpu': cpu, 'line': {str(k): round(v, 2) for k, v in line.items()}, 'puts': puts, 'stats': st, 'logs': logs.most_common(12), 'gaps': bs._hot['gaps']}, open('server.json', 'w'), default=str)
    os._exit(0)
asyncio.run(main())
