"""Boot self-check: can THIS process's environment import the native-extension providers? Logged once (2026-11-28).

⛔⛔ WHY IT EXISTS. On 2026-11-28 a pod probe (`railway ssh` -> python) found `numpy`, `pandas`, `curl_cffi` and
`yfinance` failing to import on bars-api and worker ("libstdc++.so.6: cannot open shared object file"), and that was
reported as "the yfinance fallback is dead on the pod". It was NOT: a `railway ssh` shell does not get the image's
start environment, and the RUNNING processes carry Nixpacks' `LD_LIBRARY_PATH` (the nix gcc lib + zlib, from
`.nixpacks/nixpkgs-*.nix`); with that path the same imports succeed, and the live worker had libstdc++ mapped. The
two environments differ and only the process's own environment answers the question. So each service now asks in
its own environment, once at boot, and logs one line:

    [native-imports] ok: numpy pandas curl_cffi yfinance            (or)
    [native-imports] FAILED: yfinance (ImportError: libstdc++.so.6 ...); ok: numpy

The imports run in a CHILD process (`sys.executable`, this process's environment) on a daemon thread, so the boot
neither waits for them nor pays their memory (pandas + yfinance are ~100 MB) in a process that may never use them.
`NATIVE_IMPORT_CHECK_DISABLED=1` skips it. Started by worker and bars-api only (the yfinance users); never by web,
whose memory is tight and which does not run the provider fallback chain for the bars tier.
"""
from __future__ import annotations
from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)

import os
import subprocess
import sys
import threading

MODULES = ("numpy", "pandas", "curl_cffi", "yfinance")
_CHILD = (
    "import importlib,sys\n"
    "for m in sys.argv[1:]:\n"
    "    try:\n"
    "        importlib.import_module(m); print('OK', m)\n"
    "    except BaseException as e:\n"
    "        print('FAIL', m, type(e).__name__ + ': ' + str(e).splitlines()[-1][:160] if str(e) else type(e).__name__)\n"
)
_started = threading.Event()


def check(modules=MODULES, timeout: float = 120.0) -> dict:
    """{module: None (imported) | 'reason'} from a child process running in THIS process's environment."""
    try:
        r = subprocess.run([sys.executable, "-c", _CHILD, *modules], capture_output=True, text=True,
                           timeout=timeout, env=dict(os.environ))
    except Exception as e:                 # noqa: BLE001 — the check never breaks a boot
        return {m: f"check did not run: {type(e).__name__}: {e}" for m in modules}
    out = {m: "no answer from the check" for m in modules}
    for line in (r.stdout or "").splitlines():
        parts = line.split(" ", 2)
        if len(parts) >= 2 and parts[1] in out:
            out[parts[1]] = None if parts[0] == "OK" else (parts[2] if len(parts) > 2 else "failed")
    return out


def summary(result: dict) -> str:
    ok = [m for m, why in result.items() if why is None]
    bad = [f"{m} ({why})" for m, why in result.items() if why is not None]
    if not bad:
        return "[native-imports] ok: " + " ".join(ok)
    return "[native-imports] FAILED: " + "; ".join(bad) + ("; ok: " + " ".join(ok) if ok else "")


def start_once(service: str) -> bool:
    """Run the check on a daemon thread, once per process; logs one line (WARNING when anything failed)."""
    if os.environ.get("NATIVE_IMPORT_CHECK_DISABLED") == "1" or _started.is_set():
        return False
    _started.set()

    def _go():
        res = check()
        line = f"{summary(res)} [service={service}]"
        print(line, flush=True)            # stdout: every service's log stream, whatever its logging config
    threading.Thread(target=_cpu_pin.bg(_go), daemon=True, name="native-import-check").start()
    return True
