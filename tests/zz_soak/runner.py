import os, pathlib, platform, shutil, subprocess, sys, tempfile
HERE = pathlib.Path(__file__).parent; REPO = str(HERE.parent.parent); OUT = pathlib.Path(REPO) / 'remote-out'
def go(name, port, minutes, env):
    d = pathlib.Path(tempfile.mkdtemp())
    for f in HERE.glob('soak*.py'): shutil.copy(f, d)
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "key.pem", "-out", "cert.pem", "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"], cwd=d, check=True, capture_output=True)
    v = subprocess.Popen([sys.executable, 'soakv.py', str(port), str(minutes)], cwd=d, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    line = v.stdout.readline(); assert 'ready' in line, line + v.stdout.read()
    r = subprocess.run([sys.executable, 'soakr.py', REPO, str(port), str(minutes)], cwd=d, capture_output=True, text=True, timeout=minutes * 60 + 240, env={**os.environ, **env})
    try: v.wait(20)
    except Exception: v.kill()
    text = f"SOAK {name} | python {platform.python_version()} cpus {os.cpu_count()} | " + (r.stdout.strip() or r.stderr[-1500:]) + ' || ' + ' '.join(v.stdout.read().strip().splitlines()[-2:])
    OUT.mkdir(exist_ok=True); (OUT / f'soak_{name}.txt').write_text(text, encoding='utf-8')
    return text


def full(name, port, minutes, env, seqs=600):
    """The price server as it runs, with its clients, its uploads and its push. Returns the numbers as text."""
    import json, time
    d = pathlib.Path(tempfile.mkdtemp()); py = sys.executable
    for f in HERE.glob('soak*.py'): shutil.copy(f, d)
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "key.pem", "-out", "cert.pem", "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"], cwd=d, check=True, capture_output=True)
    now = time.gmtime(time.time() + 90); off = (4 * 60 + seqs) - (now.tm_hour * 60 + now.tm_min)          # so that the minute the server starts in is minute `seqs` of its day
    e = {**os.environ, **env}
    sys.path.insert(0, str(REPO))
    t = time.gmtime(time.time() + off * 60); day = t.tm_year * 10000 + t.tm_mon * 100 + t.tm_mday; head = ''
    if env.get('SOAK_FILES') != 'none': head = subprocess.run([py, 'soakday.py', REPO, 'day.gz', str(seqs - 1), str(day), str(off)], cwd=d, env=e, capture_output=True, text=True, timeout=300); head = (head.stdout + head.stderr[-600:]).strip()
    P = lambda *a: subprocess.Popen([py, *map(str, a)], cwd=d, env=e, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    v = P('soakv.py', port, minutes + 1); k = P('soaksink.py', port + 1)
    for p in (v, k): line = p.stdout.readline(); assert 'ready' in line, line + p.stdout.read()
    s = P('soakp.py', REPO, port, minutes, off); line = s.stdout.readline()
    if 'ready' not in line: return f'FULL {name} | {head} | the server did not start: ' + (line + s.stdout.read())[-1500:]
    c = P('soakc.py', REPO, port + 4, minutes)
    try: so = s.communicate(timeout=minutes * 60 + 120)[0]
    except subprocess.TimeoutExpired: s.kill(); so = 'the server hung ' + s.communicate()[0][-800:]
    try: co = c.communicate(timeout=30)[0]
    except subprocess.TimeoutExpired: c.kill(); co = 'the clients hung'
    for p in (v, k): p.kill()
    out = [f'FULL {name} | python {platform.python_version()} cpus {os.cpu_count()} | {head}']
    try:
        S = json.load(open(d / 'server.json')); C = json.load(open(d / 'clients.json')); secs = {int(a): b for a, b in C['secs'].items() if b[0]}; first = min(secs) // 60 + 2
        q = lambda x, p: sorted(x)[min(len(x) - 1, int(len(x) * p))] if x else -1
        for lo, hi in ((0, 1), (2, 4), (5, 7), (8, 10), (11, 14), (15, 59)):
            z = [b for a, b in secs.items() if a // 60 >= first and lo <= a % 60 <= hi]
            out.append('s%02d-%02d: middle %d, 9 in 10 of the seconds %d, worst second %d, oldest price %d' % (lo, hi, q([b[2] for b in z], .5), q([b[2] for b in z], .9), max(b[2] for b in z), max(b[4] for b in z)))
        late = sorted((b[2], a % 60, a // 60 - first) for a, b in secs.items() if a // 60 >= first)[-12:]; out.append('worst seconds (ms, second, minute): ' + ' '.join('%d@%02d/%d' % x for x in reversed(late)))
        cpu = {int(a): b for a, b in S['cpu'].items()}; ks = sorted(a for a in cpu if a // 60 >= first); out.append('processor %.2f of a core' % ((cpu[ks[-1]] - cpu[ks[0]]) / (ks[-1] - ks[0])))
        beat = {int(a): b for a, b in S['beat'].items()}; bb = sorted(((b, a % 60) for a, b in beat.items() if a // 60 >= first), reverse=True)[:8]; out.append('longest standstill of the loop (ms@second): ' + ' '.join('%d@%02d' % x for x in bb))
        big = [x for x in S['puts'] if x[2] > 1e6]; out.append('uploads over 1 MB: ' + ' '.join('%s %.1fMB %.1fs@%02d' % (x[1], x[2] / 1e6, x[3], int(x[0]) % 60) for x in big[-14:]))
        out.append('stats ' + json.dumps(S['stats']) + ' | gaps %s | clients %s %s | logs %s' % (S['gaps'], C['n'], C['ended'], S['logs'][:6]))
    except Exception as ex: out.append(f'no numbers: {type(ex).__name__}: {ex} | server: {so[-900:]} | clients: {co[-600:]}')
    text = '\n'.join(out); OUT.mkdir(exist_ok=True); (OUT / f'full_{name}.txt').write_text(text, encoding='utf-8')
    return text
