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
