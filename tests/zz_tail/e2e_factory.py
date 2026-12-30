"""One process of the real bars-api, its clock moved, its live names covered (the join asks a provider; there is none here)."""
import e2e_clock  # noqa: F401 - first
import os
import threading
import time

NAMES = ["S%02d" % i for i in range(int(os.environ["E2E_NAMES"]))]


def build():
    from api import bars_api_main as bam
    from api.services import bars_fetch, bars_live_store as bls
    bars_fetch._history_complete = lambda *a, **k: True              # depth is not the question here
    bars_fetch._maybe_kick_deepfill = lambda *a, **k: None

    def cover():
        while True:
            if bls._view is None and bls._state.get("epoch_ms") is not None and not bls._covered5.issuperset(NAMES):
                with bls._lock:
                    bls._covered5.update(NAMES)
            time.sleep(0.1)
    threading.Thread(target=cover, daemon=True).start()

    def ballast():
        """What production's leader holds besides: E2E_BALLAST million small lists, made once it is elected."""
        from api.services import bars_api_roles
        while bars_api_roles.role() not in ("leader", "follower"):
            time.sleep(0.05)
        if bars_api_roles.role() == "leader":
            global _held
            _held = [[i] for i in range(int(float(os.environ.get("E2E_BALLAST", "0")) * 1_000_000))]
    if os.environ.get("E2E_BALLAST"):
        threading.Thread(target=ballast, daemon=True).start()
    return bam._build_worker_app()
