"""Simulated members on the live-chart SSE route (the GitHub capacity replay, P3 A/B). LOOPBACK ONLY.

Each member holds ONE /api/stream/bars connection: 1-2 ordinary pairs (SYM:1, and SYM:5 for half of them) and, in the
P3 arm, `ahead=` 2 same-symbol pairs at other timeframes (SYM:15, SYM:60). SYM is drawn by Zipf popularity over the
publisher's symbols. Every 20-40 s the member PRESSES (switches symbol): its connection is rebuilt with the new pairs.

  python tools/capacity_replay/sse_replay_client.py --target http://127.0.0.1:18600 --members 250 --arm p3 \
      --duration 600 --shard 0 --out /tmp/c0.json

Records: presses, connections opened / refused (503) / failed, ordinary vs ahead frames and bytes, the ordinary frames'
delay after the trade (receive time - bar.trade_ts, same machine clock).
"""
import argparse
import asyncio
import bisect
import json
import random
import time


def zipf_cdf(n, s=1.1):
    w = [1.0 / (i + 1) ** s for i in range(n)]
    tot, acc, out = sum(w), 0.0, []
    for x in w:
        acc += x / tot
        out.append(acc)
    return out


async def member(sess, a, rng, cdf, st, t_end):
    import aiohttp
    while time.time() < t_end:
        sym = "S%03d" % (bisect.bisect_left(cdf, rng.random()) + 1)
        pairs = [sym + ":1"] + ([sym + ":5"] if rng.random() < 0.5 else [])
        url = "%s/api/stream/bars?bars=%s&v=2" % (a.target, ",".join(pairs))
        if a.arm == "p3":
            url += "&ahead=%s:15,%s:60" % (sym, sym)
        hold = min(rng.uniform(20, 40), max(0.0, t_end - time.time()))
        st["presses"] += 1
        t_stop = time.time() + hold
        try:
            async with sess.get(url, timeout=aiohttp.ClientTimeout(total=hold + 20, sock_read=60)) as r:
                if r.status != 200:
                    st["refused" if r.status == 503 else "failed"] += 1
                    await asyncio.sleep(max(0.0, t_stop - time.time()))
                    continue
                st["opened"] += 1
                event = None
                async for raw in r.content:
                    now = time.time()
                    line = raw.decode("utf-8", "replace").rstrip("\n")
                    if line.startswith("event:"):
                        event = line[6:].strip()
                    elif line.startswith("data:") and event in (None, "bar"):
                        try:
                            d = json.loads(line[5:])
                        except ValueError:
                            d = {}
                        tf = str(d.get("tf") or "")
                        kind = "ahead" if tf in ("15", "60") else "ordinary"
                        st[kind + "_frames"] += 1
                        st[kind + "_bytes"] += len(raw)
                        tts = (d.get("bar") or {}).get("trade_ts")
                        if kind == "ordinary" and tts:
                            st["delay_ms"].append(now * 1000.0 - float(tts))
                    elif line == "":
                        event = None
                    if now >= t_stop:
                        break
        except asyncio.TimeoutError:
            st["failed"] += 1
        except Exception:  # noqa: BLE001
            st["failed"] += 1


async def run(a):
    import aiohttp
    assert a.target.startswith("http://127.0.0.1:"), "loopback only"
    rng = random.Random(1000 + a.shard)
    cdf = zipf_cdf(a.symbols)
    st = {"presses": 0, "opened": 0, "refused": 0, "failed": 0, "ordinary_frames": 0, "ordinary_bytes": 0,
          "ahead_frames": 0, "ahead_bytes": 0, "delay_ms": []}
    t_end = time.time() + a.duration
    conn = aiohttp.TCPConnector(limit=0, limit_per_host=0)
    async with aiohttp.ClientSession(connector=conn) as sess:
        tasks = []
        for i in range(a.members):
            tasks.append(asyncio.create_task(member(sess, a, random.Random(rng.random()), cdf, st, t_end)))
            await asyncio.sleep(a.ramp / max(1, a.members))
        await asyncio.gather(*tasks)
    d = sorted(st.pop("delay_ms"))
    st["delay_n"] = len(d)
    st["delay_sample"] = d[:: max(1, len(d) // 20000)]
    json.dump(st, open(a.out, "w"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", required=True)
    ap.add_argument("--members", type=int, required=True)
    ap.add_argument("--arm", choices=("control", "p3"), required=True)
    ap.add_argument("--symbols", type=int, default=200)
    ap.add_argument("--duration", type=float, default=600)
    ap.add_argument("--ramp", type=float, default=30)
    ap.add_argument("--shard", type=int, default=0)
    ap.add_argument("--out", required=True)
    asyncio.run(run(ap.parse_args()))


if __name__ == "__main__":
    main()
