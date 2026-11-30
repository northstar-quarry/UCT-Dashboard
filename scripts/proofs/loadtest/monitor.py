"""The load test's PC-side service monitor: read-only GETs every 15 s, one JSON line per reading.

    python -I monitor.py <out.jsonl> <until ISO UTC>

Reads bars-api /api/health (cpu, rss, threads, role, workers), stream-edge /internal/status (feed counters, numbers
flattened) and, when PUSH_SECRET is in the environment and the route answers, web /internal/leader-latency. Nothing heavy,
never /api/ready. Flattened numeric fields only (the report takes their max per step).
"""
import json
import os
import sys
import time
import urllib.request
from datetime import datetime, timezone

UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'
TARGETS = [
    ('bars', 'https://bars-api-production-1052.up.railway.app/api/health', None),
    ('edge', 'https://stream-edge-production.up.railway.app/internal/status', None),
    ('leader', 'https://uctintelligence.com/internal/leader-latency', 'PUSH_SECRET'),
]


def flat(prefix, o, out, depth=0):
    if depth > 3:
        return
    if isinstance(o, dict):
        for k, v in o.items():
            flat(f'{prefix}.{k}', v, out, depth + 1)
    elif isinstance(o, (int, float)) and not isinstance(o, bool):
        out[prefix] = o


def read(url, secret_env):
    h = {'user-agent': UA, 'accept': 'application/json'}
    if secret_env:
        tok = os.environ.get(secret_env)
        if not tok:
            return None, 'no secret'
        h['authorization'] = 'Bearer ' + tok
    t0 = time.time()
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=8) as r:
            body = r.read(200000)
            return json.loads(body), round((time.time() - t0) * 1000)
    except Exception as e:  # noqa: BLE001
        return None, str(e)[:60]


def main():
    out, until = sys.argv[1], datetime.fromisoformat(sys.argv[2].replace('Z', '+00:00')).timestamp()
    dead = set()
    while time.time() < until:
        rec = {'t': int(time.time() * 1000)}
        for name, url, sec in TARGETS:
            if name in dead:
                continue
            j, ms = read(url, sec)
            if j is None:
                rec[f'{name}.error'] = 1
                if name == 'leader' and isinstance(ms, str) and ('404' in ms or 'no secret' in ms):
                    dead.add(name)   # not deployed (or no secret here): the metric is skipped, as ruled
                continue
            rec[f'{name}.rtt_ms'] = ms
            flat(name, j, rec)
        with open(out, 'a', encoding='utf-8') as f:
            f.write(json.dumps(rec) + '\n')
        time.sleep(15)


if __name__ == '__main__':
    main()
