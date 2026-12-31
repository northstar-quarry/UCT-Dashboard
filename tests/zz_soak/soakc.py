"""soakc.py <repo> <port> <minutes>: the four public servers. Each follows 1,000 tickers (prices) and 60 charts (1, 5, 60 minutes) and notes how old every trade is when it arrives."""
import asyncio, collections, json, sys, time
repo, port, minutes = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]); sys.path.insert(0, repo)
from websockets.asyncio.client import connect
from api.services import feed_protocol as fp
NAMES = ['ZZ' + ''.join(chr(65 + (i // 26 ** k) % 26) for k in range(3)) for i in range(4000)]
S = collections.defaultdict(list); N = collections.Counter(); end = (int(time.time()) // 60 + minutes) * 60 + 2
async def one(no):
    lists = NAMES[no * 100:no * 100 + 1000]; charts = NAMES[no * 7:no * 7 + 60]
    async with connect(f'ws://127.0.0.1:{port}/internal/feed', additional_headers={'Authorization': 'Bearer local-test'}, max_size=None, compression=None, ping_interval=None) as ws:
        await ws.send(fp.encode(fp.Hello(client_id=f'edge-{no}', gen=1)))
        await ws.send(fp.encode(fp.Desired(gen=1, owners={'bars': {s: frozenset({'AM', 'A', 'T'}) for s in charts}, 'quotes': {s: frozenset({'T', 'AM'}) for s in lists}}, keys=frozenset((s, k) for s in charts for k in ('1', '5', '60')))))
        while time.time() < end:
            raw = await asyncio.wait_for(ws.recv(), 20); now = time.time() * 1000; m = json.loads(raw); v = S[int(now // 1000)]; N['batches'] += 1; N['bytes'] += len(raw)
            for e in m.get('bars', ()):
                t = e[2].get('trade_ts')
                if t and not e[3] and t // 60000 == now // 60000: v.append(now - t); N['bars'] += 1
            for p in m.get('prices', {}).values():
                t = p.get('trade_ts')
                if t and now - t < 30000: N['prices'] += 1; v.append(now - t)
async def main():
    r = await asyncio.gather(*(one(i) for i in range(4)), return_exceptions=True)
    out = {}
    for k, v in S.items(): v.sort(); out[str(k)] = [len(v)] + [round(v[int(len(v) * p)]) for p in (.1, .5, .9)] + [round(v[-1])] if v else [0]
    json.dump({'secs': out, 'n': dict(N), 'ended': [str(x)[:120] for x in r]}, open('clients.json', 'w'))
asyncio.run(main())
