"""Write app/src/data/deviceStore/__fixtures__/ffseed_chain.json: THE EVENING D AND ITS CHAIN (api/services/ffseed_dfirst.py),
all built by the server's own code: three synthetic D packs and the two deltas between them, and the manifests the
server publishes (`ffseed_dfirst.compose`, `ffseed_dfirst.chain_onto`), so engine.chain.test.js pins the device's chain
to the bytes and fields the server writes.

    Z  the build before that (as-of 2026-11-18): a device two builds behind
    A  the build devices hold (as-of 2026-11-19), its D delta from Z
    B  the evening D (as-of 2026-11-20), read once bars-api's daily of the session was final: its delta from A, a chain
       step to A's entry (a device on Z), and its OWN split list (the next session's, 2026-11-23)
    N  the night's build (as-of 2026-11-20): AAA's newest row revised by the vendor since B (volume), QUIET added (a
       symbol the night's passes proved quiet: B could not hold it)

Synthetic prices only: this repository is public and never carries vendor data.

    python tools/ffseed_make_chain_js_fixture.py
"""
from __future__ import annotations

import base64
import hashlib
import json
import sys
from datetime import date, timedelta
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))

import conftest  # noqa: E402,F401 -- the census and the tripwire, before any api.* import (every *_DB_PATH -> a sandbox)
from api.services import ffseed_delta as dl  # noqa: E402
from api.services import ffseed_dfirst  # noqa: E402
from api.services import ffseed_format as fmt  # noqa: E402

OUT = REPO / "app" / "src" / "data" / "deviceStore" / "__fixtures__" / "ffseed_chain.json"
Z, A, B, N = "20261119T0140Z", "20261120T0131Z", "20261121T0125Z", "20261121T0431Z"
ASOF_Z, ASOF_A, ASOF = "2026-11-18", "2026-11-19", "2026-11-20"
NEXT_SPLITS = {"session": "2026-11-23", "symbols": {}}


def _days(end: date, n: int):
    out, d = [], end
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d -= timedelta(days=1)
    return out[::-1]


def _daily(days, px, step, v0=100):
    return [{"t": d.isoformat(), "o": px + i * step, "h": px + i * step + 1, "l": px + i * step - 1,
             "c": px + i * step + 0.5, "v": v0 + i} for i, d in enumerate(days)]


def _pack(build, asof, series):
    pb = fmt.PackBuilder("D", asof=asof, build=build, depth=350, comp="gzip")
    for sym, bars in sorted(series.items()):
        pb.add_served(sym, bars)
    return pb.finish()


def _entry(build, data, delta=None, base=None, base_asof=None):
    e = {"key": f"ffseed/{build}/D.ffs", "url": f"/api/seed/v1/{build}/D.ffs", "bytes": len(data),
         "sha256": hashlib.sha256(data).hexdigest(), "symbols": len(fmt.read_trailer(data)["symbols"])}
    if delta is not None:
        st = dl.read_delta_trailer(delta)
        e["delta"] = {"base": base, "base_asof": base_asof, "key": f"ffseed/{build}/D.delta.ffs",
                      "url": f"/api/seed/v1/{build}/D.delta.ffs", "bytes": len(delta),
                      "sha256": hashlib.sha256(delta).hexdigest(), "symbols": len(st["symbols"])}
    return e


def fixture() -> dict:
    new_days = _days(date(2026, 11, 20), 351)
    aaa, bbb = _daily(new_days, 10.0, 0.25), _daily(new_days, 40.0, 0.5)
    quiet = _daily(_days(date(2026, 11, 19), 30), 5.0, 0.0)
    z = _pack(Z, ASOF_Z, {"AAA": aaa[:-2][-350:], "BBB": bbb[:-2][-350:]})
    a = _pack(A, ASOF_A, {"AAA": aaa[:-1][-350:], "BBB": bbb[:-1][-350:]})
    b = _pack(B, ASOF, {"AAA": aaa[-350:], "BBB": bbb[-350:]})
    aaa_n = [dict(r) for r in aaa[-350:]]
    aaa_n[-1]["v"] += 7                                   # the vendor's late revision of the session's volume
    n = _pack(N, ASOF, {"AAA": aaa_n, "BBB": bbb[-350:], "QUIET": quiet})
    d_za, _ = dl.build_delta(z, a)                        # each raises unless PROVEN
    d_ab, _ = dl.build_delta(a, b)
    d_bn, _ = dl.build_delta(b, n)
    published = {"v": 1, "kind": "ffseed", "build": A, "asof": ASOF_A, "tfs": {"D": _entry(A, a, d_za, Z, ASOF_Z)},
                 "splits": {"session": ASOF, "symbols": {}}}
    built = {"build": B, "tfs": {"D": _entry(B, b, d_ab, A, ASOF_A)}, "splits": NEXT_SPLITS}
    evening = ffseed_dfirst.compose(published, built, date(2026, 11, 20), 1795653900)
    night_d = _entry(N, n, d_bn, B, ASOF)
    step = ffseed_dfirst.chain_onto("D", night_d, evening, ASOF)
    assert step is not None and night_d["chain"][0]["build"] == B and "chain" not in night_d["chain"][0]
    assert evening["tfs"]["D"]["chain"][0]["build"] == A and evening["tfs"]["D"]["splits"] == NEXT_SPLITS
    night = {"v": 1, "kind": "ffseed", "build": N, "asof": ASOF, "tfs": {"D": night_d},
             "splits": {"session": "2026-11-23", "symbols": {}}}
    b64 = lambda x: base64.b64encode(x).decode("ascii")  # noqa: E731
    return {"builds": {"Z": Z, "A": A, "B": B, "N": N},
            "packs": {"Z": b64(z), "A": b64(a), "B": b64(b), "N": b64(n)},
            "deltas": {"ZA": b64(d_za), "AB": b64(d_ab), "BN": b64(d_bn)},
            "published": published, "evening": evening, "night": night}


def main() -> int:
    OUT.write_text(json.dumps(fixture(), indent=1, sort_keys=True) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote {OUT.relative_to(REPO)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
