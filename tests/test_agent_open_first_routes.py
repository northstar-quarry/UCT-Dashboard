"""Every request in app/src/agent/marketdata/openFirst.js is a real GET route, under a real gateway kind. The Agent asks a
panel's own route when a read holds nothing; a renamed route would silently bring the dead end back."""
from __future__ import annotations

import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[1]
JS = (ROOT / "app/src/agent/marketdata/openFirst.js").read_text(encoding="utf-8")
TABLE = JS.split("export const OPENS", 1)[1].split("\n})", 1)[0]


def _routes() -> set[str]:
    out = set()
    for f in [*(ROOT / "api/routers").rglob("*.py"), ROOT / "api/main.py"]:
        src = f.read_text(encoding="utf-8", errors="replace")
        prefix = re.search(r'APIRouter\([^)]*?prefix="([^"]*)"', src, re.S)
        for path in re.findall(r'@\w+\.get\(\s*"([^"]*)"', src):
            out.add(re.sub(r"\{[^}]+\}", "{}", (prefix.group(1) if prefix and not path.startswith("/api") else "") + path))
    return out


def _asked() -> set[str]:
    urls = set(re.findall(r"['`](/api/[^'`]+)['`]", TABLE))
    return {re.sub(r"\$\{(?:[^{}]|\{[^{}]*\})*\}", "{}", u.split("?", 1)[0]) for u in urls}


def test_every_request_is_a_real_route():
    asked = _asked()
    assert len(asked) > 40
    assert sorted(asked - _routes()) == []


def test_the_economy_boards_ask_for_the_readers_own_series():
    from api.services.uct_agent.marketdata import econ_read as er
    got = dict(re.findall(r"^  '((?:econ|market)\.\w+)': '([A-Z0-9,]+)',$", JS, re.M))
    assert got == {er.ECON_KIND: ",".join(er.ECON_SYMBOLS), er.LIQ_KIND: ",".join(er.LIQ_SYMBOLS),
                   er.OIL_KIND: ",".join(er.OIL_SYMBOLS)}


def test_every_kind_is_one_the_gateway_serves():
    kinds = {k or b for k, b in re.findall(r"^  (?:'([\w.]+)'|(\w+)):", TABLE, re.M)}
    served = "".join(f.read_text(encoding="utf-8") for f in (ROOT / "api/services/uct_agent/marketdata").glob("*.py"))
    assert len(kinds) > 40
    assert sorted(k for k in kinds if f'"{k}"' not in served) == []
