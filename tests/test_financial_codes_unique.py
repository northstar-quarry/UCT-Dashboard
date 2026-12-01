"""Every financial field in the data catalog has its own two-letter code.

Found 2026-11-30: #3491 (fundamentals depth) gave RETURN_ON_EQUITY the code `RE` while #3494 (earnings
events) gave UCT_EARNINGS_EPS_ESTIMATE the same code. `EV-FRE-*` then named two fields and the
vocabulary silently dropped ROE's reads. A code is an address: two fields may never share one.
"""
import json
from collections import defaultdict
from pathlib import Path

CATALOG = Path(__file__).resolve().parents[1] / "app/src/components/chart/engine/pineDataCatalog.json"


def _codes(fields):
    by = defaultdict(list)
    for name, spec in fields.items():
        if isinstance(spec, dict) and "code" in spec:
            by[spec["code"]].append(name)
    return by


def test_no_two_financial_fields_share_a_code():
    fields = json.loads(CATALOG.read_text(encoding="utf-8"))["families"]["financial"]["fields"]
    dup = {c: n for c, n in _codes(fields).items() if len(n) > 1}
    assert not dup, f"financial field codes shared by more than one field: {dup}"


def test_the_rail_can_fail():
    assert {"RE": ["A", "B"]} == {c: n for c, n in _codes({"A": {"code": "RE"}, "B": {"code": "RE"}}).items() if len(n) > 1}
