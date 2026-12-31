"""soakv.py <port> <minutes>: the vendor of a long run. Two encrypted connections, the same frames on both: 6,000 trades a second, 35,000 for the first two seconds of every
minute, every ticker's minute bar in second 2. It pings every 5 s and gives up a connection that does not answer within 20 s, or for which 8 MB wait. In minute 4 it drops one
connection, in minute 8 both. At the end soak_<port>.json holds what was sent, minute by minute."""
import asyncio, collections, json, multiprocessing as mp, os, random, ssl, sys, time
from websockets.asyncio.server import serve
port, minutes = int(sys.argv[1]), int(sys.argv[2])
NAMES = int(os.environ.get('SOAK_NAMES', '2700')); CUTS = os.environ.get('SOAK_CUTS', '1') == '1'; RATE, BURST = int(os.environ.get("SOAK_RATE", "6000")), int(os.environ.get("SOAK_BURST", "35000"))
syms = ['ZZ' + ''.join(chr(65 + (i // 26 ** k) % 26) for k in range(3)) for i in range(NAMES)]
def hdr(n): return b'\x81' + (bytes([n]) if n < 126 else b'\x7e' + n.to_bytes(2, 'big') if n < 65536 else b'\x7f' + n.to_bytes(8, 'big'))
def maker(q, start, secs):
    rnd = random.Random(5); w = [1.0 / (i + 5) ** 0.9 for i in range(NAMES)]; no = 0
    for s in range(secs):
        at = start + s; rate = BURST if at % 60 in (0, 1) else RATE
        picks = rnd.choices(syms, w, k=rate); fr = []; i = 0; vol = 0
        while i < rate:
            k = 1
            while k < 27 and rnd.random() > 1 / 1.85: k += 1
            k = min(k, rate - i); t = at * 1000 + int(i / rate * 1000); ev = []
            for j in range(k):
                sz = rnd.choice((1, 5, 25, 100, 200)); vol += sz; no += 1
                ev.append({"ev": "T", "sym": picks[i + j], "x": 4, "i": str(100000 + no), "z": 3, "p": round(50 + rnd.random(), 4), "s": sz, "c": rnd.choice(([14, 41], [37], [12, 37], [])), "t": t, "q": 5000000 + no, "trfi": 202, "trft": t})
            i += k; b = json.dumps(ev, separators=(',', ':')).encode(); fr.append((i / rate, hdr(len(b)) + b))
        if at % 60 == 2:
            m = (at - 62) * 1000
            for a in range(0, NAMES, 30):
                b = json.dumps([{"ev": "AM", "sym": x, "v": 1000, "av": 50000, "op": 50.0, "vw": 50.4, "o": 50.1, "c": 50.5, "h": 51.0, "l": 50.0, "a": 50.4, "z": 90, "s": m, "e": m + 60000} for x in syms[a:a + 30]], separators=(',', ':')).encode()
                fr.append((0.5, hdr(len(b)) + b))
            fr.sort(key=lambda x: x[0])
        q.put((at, fr, rate, vol))
conns, ended = [], []
async def handler(ws):
    try:
        await ws.send('[{"ev":"status","status":"connected","message":"Connected Successfully"}]')
        await ws.recv(); await ws.send('[{"ev":"status","status":"auth_success","message":"authenticated"}]')
        ws.transport.set_write_buffer_limits(1 << 30); conns.append(ws)
        async for _ in ws: pass
    except Exception: pass
    finally:
        if ws in conns: conns.remove(ws)
        ended.append((int(time.time()), str(ws.close_code), str(ws.close_reason)[:40]))
async def main():
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.load_cert_chain('cert.pem', 'key.pem')
    async with serve(handler, '127.0.0.1', port, compression=None, max_size=None, ping_interval=5, ping_timeout=20, ssl=ctx):
        print('ready', flush=True)
        while len(conns) < 2: await asyncio.sleep(0.01)
        ctx2 = mp.get_context('spawn'); start = int(time.time()) + 6; secs = minutes * 60 - start % 60 + 0; q = ctx2.Queue(12)
        p = ctx2.Process(target=maker, args=(q, start, secs), daemon=True); p.start()
        sent = collections.defaultdict(lambda: [0, 0]); hung = []; late = 0.0; first_min = start // 60; most = 0
        for s in range(secs):
            at, fr, n, vol = await asyncio.get_running_loop().run_in_executor(None, q.get)
            m = at // 60; sent[m][0] += n; sent[m][1] += vol; i = 0; k = m - first_min
            if CUTS and k == 4 and at % 60 == 30 and conns: conns[0].transport.abort()
            if CUTS and k == 8 and at % 60 == 30:
                for ws in list(conns): ws.transport.abort()
            while i < len(fr):
                now = time.time() - at; j = i
                while j < len(fr) and fr[j][0] <= now: j += 1
                if j > i:
                    late = max(late, now - fr[i][0])
                    for ws in list(conns):
                        for x in range(i, j): ws.transport.write(fr[x][1])
                    i = j
                for ws in list(conns):
                    b = ws.transport.get_write_buffer_size(); most = max(most, b)
                    if b > 8_000_000: hung.append((at % 3600, round(b / 1e6, 1))); ws.transport.abort()
                await asyncio.sleep(0.002)
        json.dump({'sent': {str(k): v for k, v in sent.items()}, 'hung': hung, 'ended': ended}, open(f'soak_{port}.json', 'w'))
        print('vendor: %d minutes, hung up on %s, ended %s, most waiting %.2f MB, its own delay at most %.2f s' % (minutes, hung, ended, most / 1e6, late), flush=True)
        await asyncio.sleep(3)
if __name__ == '__main__':
    asyncio.run(main())
