"""The quiet reload's kill switch: may an open page apply a newer frontend build by itself? (app/src/lib/quietReload.js)

TWO LAYERS, BOTH MUST SAY YES (`enabled()`), and `/api/health` answers it as `quiet_reload`:

* `QUIET_RELOAD_ENABLED` (docs/feature_flags.json), the env var, kill polarity: unset or any other value is on; only
  0/false/no/off is off. Read per request, but a Railway variable only takes effect on the next deploy.
* THE RUNTIME SWITCH, instant and needing no deploy (review of #4443): `<DATA_DIR>/runtime_flags/quiet_reload.json`,
  `{"enabled": false}` turns it off for every process on the volume at their next answer. It is written by
  `PUT /api/admin/quiet-reload {"enabled": false|true}` (an admin session, or `Authorization: Bearer <PUSH_SECRET>`)
  and read on EVERY `/api/health` answer (one small file open; there is no cache to wait out).

ONE REPLICA. A file is one switch only while web is ONE replica (railway.web.json `numReplicas: 1`): every web process
on it shares the volume. A second replica would have its own volume and a PUT would reach only one of them. If that pin
ever changes, move this switch to the database first (tests/test_quiet_reload_kill.py pins the two together).

FAIL CLOSED. No file is the default (on). A file that exists but cannot be read, is not JSON, or does not say
`"enabled": true` is OFF. The page side fails closed too: it reloads only on `quiet_reload === true`, read fresh.
"""
from __future__ import annotations

import json
import os
import time

from fastapi import APIRouter, Body, Depends, HTTPException

from api.routers.patterns import require_admin_or_push_secret

ENV = "QUIET_RELOAD_ENABLED"
_OFF = ("0", "false", "no", "off")

router = APIRouter()


def flag_path() -> str:
    """Where the runtime switch lives (DATA_DIR, read per call so a test can point it elsewhere)."""
    return os.path.join(os.environ.get("DATA_DIR") or "/data", "runtime_flags", "quiet_reload.json")


def env_enabled() -> bool:
    return os.environ.get(ENV, "1").strip().lower() not in _OFF


def runtime_enabled() -> bool:
    """The runtime switch: True with no file; otherwise only a readable `{"enabled": true}` is on."""
    try:
        with open(flag_path(), encoding="utf-8") as f:
            data = json.load(f)
    except FileNotFoundError:
        return True
    except Exception:
        return False
    return isinstance(data, dict) and data.get("enabled") is True


def enabled() -> bool:
    """Both layers on. Never raises (a failure is off)."""
    try:
        return env_enabled() and runtime_enabled()
    except Exception:
        return False


@router.get("/api/admin/quiet-reload")
def get_switch(_user: dict = Depends(require_admin_or_push_secret)):
    return {"enabled": enabled(), "env": env_enabled(), "runtime": runtime_enabled(), "path": flag_path()}


@router.put("/api/admin/quiet-reload")
def put_switch(body: dict = Body(...), _user: dict = Depends(require_admin_or_push_secret)):
    on = body.get("enabled") if isinstance(body, dict) else None
    if not isinstance(on, bool):
        raise HTTPException(status_code=422, detail='send {"enabled": true} or {"enabled": false}')
    path = flag_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"enabled": on, "at": int(time.time())}, f)
    os.replace(tmp, path)
    return {"enabled": enabled(), "env": env_enabled(), "runtime": runtime_enabled()}
