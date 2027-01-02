"""Starts one of the checks beside it, outside of the test setup's environment, and keeps what it says."""
import os, pathlib, subprocess, sys, threading, time
HERE = pathlib.Path(__file__).resolve().parent; OUT = HERE.parents[1] / 'remote-out'
KEEP = ('PATH', 'HOME', 'LANG', 'LC_ALL', 'LD_LIBRARY_PATH', 'TMPDIR', 'USER', 'SHELL', 'pythonLocation')


def _memory():
    try: return ', '.join(f"{k} {int(v.split()[0]) // 1024} MB" for k, v in (l.split(':') for l in open('/proc/meminfo')) if k in ('MemTotal', 'MemAvailable'))
    except Exception: return ''


def check(capfd, script, *args, minutes=38):
    OUT.mkdir(exist_ok=True); env = {k: v for k, v in os.environ.items() if k in KEEP or k.startswith(('RUNNER', 'GITHUB', 'NODE', 'npm_', 'Python'))}
    got = subprocess.run([sys.executable, '-m', 'pip', 'install', '--quiet', 'playwright==1.66.1' if 'webkit' in args or 'safari' in script else 'playwright==1.58.0'], env=env, capture_output=True, text=True, timeout=300); assert got.returncode == 0, got.stdout + got.stderr      # before the script that imports it starts
    log, began, said = OUT / f"{script[:-3]}{''.join('-' + a for a in args)}.log", time.time(), []
    with capfd.disabled(), open(log, 'w', encoding='utf8') as f:
        p = subprocess.Popen([sys.executable, str(HERE / script), *args], cwd=HERE, env={**env, 'PYTHONUNBUFFERED': '1'}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf8', errors='replace')
        def watch():
            while p.poll() is None:
                print(f'   [{time.time() - began:5.0f}s] {_memory()}', flush=True); time.sleep(15)
                if time.time() - began > minutes * 60: said.append('out of time'); p.kill()
        threading.Thread(target=watch, daemon=True).start()
        for line in p.stdout:
            if 'breadth_monitor' in line: continue
            said.append(line); f.write(line); f.flush(); print(line[:400], end='', flush=True)
        code = p.wait()
    assert code == 0, f'{script} {args}: {code}\n' + ''.join(said)[-3500:]
