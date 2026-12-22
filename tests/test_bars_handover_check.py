"""tools/bars_handover_check.py: which served bars belong to another company (2026-12-22, IR 129.04 -> 32.8)."""
import base64
import datetime as dt
import importlib.util
import json
import math
import os
import subprocess
import sys
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("bars_handover_check", ROOT / "tools" / "bars_handover_check.py")
T = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(T)


def sessions(n, start="2019-01-01"):
    out, d = [], dt.date.fromisoformat(start)
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += dt.timedelta(days=1)
    return out


DAYS = sessions(500)
OWN = {t: 30 + 4 * math.sin(i / 9) + i * 0.01 for i, t in enumerate(DAYS)}            # the company, as the second source has it
OLD = {t: 120 + 11 * math.sin(i / 7 + 1) - i * 0.02 for i, t in enumerate(DAYS)}      # the company before it under the symbol


def served(change=250, own=OWN, before=OLD):
    return [(t, before[t] if i < change else own[t]) for i, t in enumerate(DAYS)]


def windows(v):
    return [(w["from"], w["until"]) for w in v["windows"]]


def test_the_earlier_companys_bars_are_a_window_that_ends_on_the_handover():
    v = T.judge(served(), OWN)
    assert v["verdict"] == T.OTHER and windows(v) == [(DAYS[0], DAYS[250])]


def test_a_fall_of_one_company_is_not_a_handover():
    fell = {t: c / (3 if i >= 250 else 1) for i, (t, c) in enumerate(OWN.items())}
    assert T.judge(list(fell.items()), fell)["verdict"] == T.ONE


def test_a_split_one_side_has_not_applied_is_a_basis():
    v = T.judge(served(before={t: c * 2 for t, c in OWN.items()}), OWN)
    assert (v["verdict"], v["basis"], v["windows"]) == (T.BASIS, [2.0], [])


def test_the_weeks_at_a_merger_price_do_not_make_two_companies_one():
    """WES and AM, 2019: once the terms are known the two trade at the exchange ratio, day after day, until the close."""
    before = {t: (OWN[t] * 1.525 if i >= 210 else c) for i, (t, c) in enumerate(OLD.items())}
    assert windows(T.judge(served(before=before), OWN)) == [(DAYS[0], DAYS[250])]


def test_one_shared_day_is_enough_when_our_bars_reach_back_past_the_company():
    """INBX: the second source starts one day before the handover, with the new company's first quote."""
    second = {t: OWN[t] for t in DAYS[249:]}
    assert windows(T.judge(served(), second)) == [(None, DAYS[250])]


def test_older_bars_nothing_contradicts_are_never_a_window():
    v = T.judge(served(), {t: OWN[t] for t in DAYS[250:]})
    assert (v["verdict"], v["windows"], v["unproven"]["bars"]) == (T.LATER, [], 250)


def test_a_thin_stock_whose_two_closes_differ_by_a_few_cents_is_one_company():
    noisy = [(t, c * (1 + (0.03 if i % 2 else -0.03) * (i < 250))) for i, (t, c) in enumerate(OWN.items())]
    assert T.judge(noisy, OWN)["windows"] == []


def test_a_window_ends_on_the_first_day_that_is_the_companys_own():
    """MPT: the fund's last closes stood a few percent from the company's, by chance."""
    before = {t: (OWN[t] * 1.03 if i >= 240 else c) for i, (t, c) in enumerate(OLD.items())}
    assert windows(T.judge(served(before=before), OWN)) == [(DAYS[0], DAYS[250])]


def test_a_symbol_lent_to_another_company_in_the_middle_is_a_window_of_its_own():
    lent = [(t, OLD[t] if 100 <= i < 200 else OWN[t]) for i, t in enumerate(DAYS)]
    assert windows(T.judge(lent, OWN)) == [(DAYS[100], DAYS[200])]


def test_no_bars_of_the_second_source_is_no_verdict():
    for second in ({}, {DAYS[-1]: OWN[DAYS[-1]]}):
        assert T.judge(served(), second)["verdict"] == T.NONE


def test_the_pod_part_reads_and_writes_nothing(tmp_path):
    """The program itself, run against a store of its own: it answers the served series, and no file changes."""
    env = {**os.environ, "DATA_DIR": str(tmp_path), "PYTHONPATH": str(ROOT), "PYTHONIOENCODING": "utf8"}
    rows = [[t, 30 + i / 4] for i, t in enumerate(sessions(30, "2019-03-04"))]
    make = ("import json; from api.services import bars_sqlite as S; S.init_db(); "
            "S.put_bars('ZZQ', 'D', [dict(t=t, o=c, h=c, l=c, c=c, v=5) for t, c in json.loads(%r)], date_tf=True); "
            "S._conn().execute('PRAGMA journal_mode=DELETE'); S._conn().close()" % json.dumps(rows))
    subprocess.run([sys.executable, "-c", make], cwd=ROOT, env=env, check=True, capture_output=True, timeout=120)

    def files():
        return {p.name: p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()}
    before = files()
    asked = base64.b64encode(zlib.compress(json.dumps(["ZZQ", "NOPE"]).encode())).decode()
    p = subprocess.run([sys.executable, "-c", T.PROBE % asked], cwd=ROOT, env=env, capture_output=True, text=True, timeout=120)
    doc = T.parse(p.stdout)
    assert doc, p.stderr[-800:]
    assert doc["ZZQ"]["bars"] == rows and doc["NOPE"]["first"] is None
    assert "bars.db" in before and files() == before
