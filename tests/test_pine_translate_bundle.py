"""⭐⭐ THE PROVEN TRANSLATION'S BUNDLE, BUILT AND RUN FOR REAL (`app/scripts/build-pine-translate-proof.mjs`,
`api/services/pine_translate.py`): built here as the Docker frontend stage builds it, pinned (the server refuses it when
one byte of a source or of the QuickJS wasm moves), and run end to end on a script the engine refuses: one output proven
equal to the engine, one refused by name because it reads the refused statement, and a wrong translation refused.

Needs `node` and `app/node_modules`; skipped locally without them, and FAILS on CI (`CI` set) rather than read green."""
from __future__ import annotations

import os
import pathlib
import shutil
import subprocess

import pytest

from api.services import pine_translate as pt

ROOT = pathlib.Path(__file__).resolve().parents[1]
if not (shutil.which("node") and (ROOT / "app" / "node_modules" / "esbuild").is_dir()):
    if os.environ.get("CI"):
        raise RuntimeError("the pine-translate bundle rails need node and app/node_modules on CI")
    pytest.skip("node or app/node_modules missing (run on the remote-tests lane)", allow_module_level=True)

PINE = """//@version=5
indicator("Smoke RSI", overlay=false)
len = input.int(14, "Length", minval=1, maxval=200)
r = ta.rsi(close, len)
tf = timeframe.isdaily ? "W" : str.tostring(timeframe.multiplier * 4)
hx = request.security(syminfo.tickerid, tf, close)
plot(r, "RSI")
plot(hx, "HTF close")
"""
JS = """indicator({
  name: 'Smoke RSI', pane: 'own',
  inputs: { len: { type: 'int', default: 14, min: 1, max: 200, label: 'Length' } },
  data: [],
  outputs: { rsi: { type: 'line', label: 'RSI' }, htf: { type: 'line', label: 'HTF close' } },
  compute(bar) { return { rsi: bar.ta.rsi('close', bar.input.len + OFF), htf: bar.close } },
})"""
MAP = [{"key": "rsi", "pine_line": 7}, {"key": "htf", "pine_line": 8}]


@pytest.fixture(scope="module")
def bundle(tmp_path_factory):
    out = tmp_path_factory.mktemp("pt") / "pine-translate-proof.mjs"
    proc = subprocess.run(["node", str(ROOT / "app" / "scripts" / "build-pine-translate-proof.mjs"), "--out", str(out)],
                          cwd=ROOT / "app", capture_output=True, text=True, timeout=300)
    assert proc.returncode == 0, proc.stderr
    return out


def test_the_bundle_is_pinned_and_refused_when_its_wasm_moves(bundle):
    assert pt.pin_problem(bundle) is None
    wasm = bundle.with_name("pine-translate-proof.quickjs.wasm")
    raw = wasm.read_bytes()
    try:
        wasm.write_bytes(raw + b"\0")
        assert "wasm" in pt.pin_problem(bundle)
    finally:
        wasm.write_bytes(raw)
    assert pt.pin_problem(bundle) is None


def test_it_proves_what_equals_the_engine_and_refuses_the_rest(bundle):
    sets = [dict(s, bars=s["bars"][-400:]) for s in pt.reference_sets()[:1]]
    eng = pt.run_bundle({"op": "engine", "pine": PINE}, timeout=120, bundle=bundle)
    assert eng["serves"] is False
    rec = pt.run_bundle({"op": "prove", "pine": PINE, "js": JS.replace("OFF", "0"), "map": MAP, "sets": sets,
                         "captures": []}, timeout=600, bundle=bundle)
    assert rec["served"] is True
    assert rec["outputs"]["rsi"]["proof"] == "engine"
    assert [r["key"] for r in rec["refused"]] == ["htf"]
    wrong = pt.run_bundle({"op": "prove", "pine": PINE, "js": JS.replace("OFF", "1"), "map": MAP, "sets": sets,
                           "captures": []}, timeout=600, bundle=bundle)
    assert wrong["served"] is False
    assert any(r.get("mismatch") for r in wrong["refused"] if r["key"] == "rsi")
