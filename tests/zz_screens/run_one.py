"""Starts one of the checks beside it, outside of the test setup's environment, and keeps what it says."""
import os, pathlib, subprocess, sys
HERE = pathlib.Path(__file__).resolve().parent; OUT = HERE.parents[1] / 'remote-out'
KEEP = ('PATH', 'HOME', 'LANG', 'LC_ALL', 'LD_LIBRARY_PATH', 'TMPDIR', 'USER', 'SHELL', 'pythonLocation')
def check(script, *args, minutes=38):
    OUT.mkdir(exist_ok=True); env = {k: v for k, v in os.environ.items() if k in KEEP or k.startswith(('RUNNER', 'GITHUB', 'NODE', 'npm_', 'Python'))}
    got = subprocess.run([sys.executable, '-m', 'pip', 'install', '--quiet', 'playwright==1.58.0'], env=env, capture_output=True, text=True, timeout=300); assert got.returncode == 0, got.stdout + got.stderr      # before the script that imports it starts
    log = OUT / f"{script[:-3]}{''.join('-' + a for a in args)}.log"
    with open(log, 'w', encoding='utf8') as f:
        try: code = subprocess.run([sys.executable, str(HERE / script), *args], cwd=HERE, env={**env, 'PYTHONUNBUFFERED': '1'}, stdout=f, stderr=subprocess.STDOUT, timeout=minutes * 60).returncode
        except subprocess.TimeoutExpired: code = 'out of time'
    said = log.read_text(encoding='utf8'); print(said[-6000:]); assert code == 0, f'{script} {args}: {code}\n' + said[-3500:]
