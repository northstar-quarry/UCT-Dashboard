"""Throw-away, never part of a pull request: breaks one line of the server code at a time, in memory, and expects the tests meant for it to fail."""
import json, os, pathlib, re, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def one(part, i, case):
    name, src, swap, tests, k = case
    mark, t0 = HERE / f'mark-{part}-{i}.txt', time.time()
    env = {**os.environ, 'PYTHONPATH': os.pathsep.join([str(HERE), str(ROOT)]), 'PYTHONUTF8': '1',
           'MUT': json.dumps({'file': str(ROOT / src), 'swap': swap, 'mark': str(mark)})}
    cmd = [sys.executable, '-m', 'pytest', '-q', '-x', '-p', 'no:cacheprovider', '-p', 'mutplug', '--show-capture=no', '--tb=line', *tests.split(), *(['-k', k] if k else [])]
    try:
        r = subprocess.run(cmd, cwd=ROOT, env=env, capture_output=True, text=True, encoding='utf8', errors='replace', timeout=900)
    except subprocess.TimeoutExpired:
        return name, 'TOOK TOO LONG', ''
    out = r.stdout + r.stderr
    end = next((l for l in reversed(out.splitlines()) if re.search(r'\d+ (passed|failed|error)', l)), out.strip()[-300:])
    which = next((l.strip() for l in out.splitlines() if l.startswith('FAILED ')), '')
    verdict = 'NOT BROKEN' if not mark.exists() else 'CAUGHT' if r.returncode == 1 and 'failed' in end else 'MISSED' if r.returncode == 0 else f'EXIT {r.returncode}'
    return name, verdict, f'{time.time() - t0:.0f}s {end.strip()[:70]} | {which[-200:]}'


def check(part):
    cases = json.loads((HERE / f'faults{part}.json').read_text('utf8'))
    with ThreadPoolExecutor(4) as pool:
        got = list(pool.map(lambda e: one(part, *e), enumerate(cases)))
    table = '\n'.join(f'{v:13} {n} | {m}' for n, v, m in got)
    out = ROOT / 'remote-out'
    out.mkdir(exist_ok=True)
    (out / f'faults{part}.txt').write_text(table, 'utf8')
    print(table)
    left = [f'{v}: {n}' for n, v, _m in got if v != 'CAUGHT']
    assert not left, f'{len(left)} of {len(cases)}: ' + ' ## '.join(left)
