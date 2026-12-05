"""LINEAGE over EVERY registered study op (AUDIT-1, 2026-11-29): an input column of an unauthorized or unknown source
must reach the output, so the output is `none`.

The op registry (`ops.OPS`) is ENUMERATED: a new op fails `test_every_registered_op_is_covered` until it has a fixture
here (or is declared a source op with its reason), so it is covered the day it exists.

For each op, one GENERATED case per input: that input's value column carries `NONE_SRC` (no AI_USE entry: `none`),
every other input carries the authorized fundamentals source. The output must carry `NONE_SRC` in its `sources` or in a
column's source (the none input REACHED it, not merely "some column happens to be unsourced"), and `exec.model_level`
of the output must be `none`. Synthetic tables only: no store, no provider, no model.
"""
from __future__ import annotations

import pytest

from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import ops as O
from api.services.uct_agent.study import today as T

#: UCT_AGENT_STUDY_DATASETS fails closed; this module studies other things, so every dataset is listed by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

OK_SRC = ("fmp", "fundamentals")        # AI_USE values
NONE_SRC = ("fixture", "unauthorized")  # no AI_USE entry, no AI authority: none

#: ops that READ NO input table (they load a dataset, a saved screen or a name), so no input column can taint them; the
#: lineage of what they load is the dataset / field source they stamp (series.py, ops/periods.py, ops/scan.py)
SOURCE_OPS = {
    "read_periods": "loads a periods dataset; every column carries the served records' source (ops/periods.py)",
    "scan.find": "a lookup of the member's own screen NAMES (no value columns)",
    "scan.explain": "the member's own screen's criteria text, no value columns",
    "scan.run": "runs a screen; every column carries its field's source map entry (ops/scan.py)",
}


def _sessions(first="2024-01-02", last="2024-04-30"):
    return [d for d in T.calendar_through(last) if d >= first]


CAL = _sessions()


def _meta(ds="fixture.ds"):
    return {"datasets": {ds: {"today": CAL[-1], "first": CAL[0], "basis": "final", "behind": 0, "stale": False,
                              "today_et": CAL[-1], "member_source": "UCT fixture"}},
            "member_sources": ["UCT fixture"], "notes": []}


def _series(src, key="close"):
    rows = [{"date": d, key: 100.0 + i} for i, d in enumerate(CAL)]
    return O.Table(type="series", columns=[{"key": "date", "type": "date"},
                                           {"key": key, "type": "number", "unit": "usd", "source": src}],
                   rows=rows, sources=frozenset({src}), meta={**_meta(), "align": {key: ("session", None)}})


def _events(src, dates=None):
    dates = dates or [CAL[20], CAL[40]]
    rows = [{"date": d, "run_len": 1, "x": 1.0} for d in dates]
    return O.Table(type="events", columns=[{"key": "date", "type": "date"},
                                           {"key": "run_len", "type": "count", "source": src},
                                           {"key": "x", "type": "number", "source": src}],
                   rows=rows, ordered=True, sources=frozenset({src}), meta=_meta("cond"))


def _table(src, n=6):
    rows = [{"symbol": f"S{i}", "v": 1.0 + i, "w": 10.0 - i} for i in range(n)]
    return O.Table(type="table", columns=[{"key": "symbol", "type": "text"}, {"key": "v", "type": "number", "source": src},
                                          {"key": "w", "type": "number", "source": src}],
                   rows=rows, sources=frozenset({src}), meta={})


def _outcome_table(src):
    rows = [{"date": d, "ret": 0.5 * i - 1.0} for i, d in enumerate(CAL[:12])]
    return O.Table(type="table", columns=[{"key": "date", "type": "date"}, {"key": "ret", "type": "percent", "source": src}],
                   rows=rows, sources=frozenset({src}), meta=_meta())


def _periods(src):
    rows, ends = [], ["2024-03-31", "2024-06-30", "2024-09-30", "2024-12-31", "2025-03-31"]
    for e in ends:
        rows.append({"symbol": "S1", "period_end": e, "fiscal_period": "Q", "revenue": 100.0 + len(rows)})
    cols = [{"key": "symbol", "type": "text"}, {"key": "period_end", "type": "date", "source": src},
            {"key": "fiscal_period", "type": "text", "source": src}, {"key": "revenue", "type": "number", "source": src}]
    return O.Table(type="table", columns=cols, rows=rows, sources=frozenset({src}),
                   meta={"period_type": "quarter", "datasets": {}, "member_sources": ["UCT fixture"], "notes": []})


def _filed_periods(src):
    """SEC-style periods: each carries the day its filing became public (period_events dates them by it)."""
    t = _periods(src)
    filed = ["2024-05-01", "2024-08-01", "2024-11-01", "2025-02-14", "2025-05-01"]
    rows = [{**r, "filed": f} for r, f in zip(t.rows, filed)]
    return O.Table(type="table", columns=t.columns + [{"key": "filed", "type": "date", "source": src}], rows=rows,
                   sources=t.sources, meta=t.meta)


def _ranked(src):
    return O.OPS["rank"].run({"t": _table(src)}, {"by": "v"}, {}).table


#: op -> (inputs builder: {input name: (src) -> Table}, args)
FIXTURES = {
    "metric": ({"t": _table}, {"expr": "v * 2", "name": "m"}),
    "rank": ({"t": _table}, {"by": "v"}),
    "filter": ({"t": _table}, {"where": {"s": "v", "op": "gt", "v": 2}}),
    "exclude": ({"t": _table}, {"where": {"s": "v", "op": "gt", "v": 2}}),
    "top": ({"t": _ranked}, {"n": 2}),
    "join": ({"a": _table, "b": _table}, {"on": "symbol"}),
    "period_change": ({"t": _periods}, {"fields": ["revenue"], "basis": "qoq"}),
    "stats": ({"t": _outcome_table}, {"of": "ret"}),
    "period_events": ({"t": _filed_periods}, {"when": {"s": "revenue", "op": "gt", "v": 0}}),
    "backward": ({"s": _series, "at": _events}, {"horizons": [{"sessions": 5}]}),
    "event_study": ({"s": _series, "at": _events}, {"horizons": [{"sessions": 2}]}),
    "forward": ({"s": _series, "at": _events}, {"horizons": [{"sessions": 2}]}),
    "values_at": ({"s": _series, "at": _events}, {}),
    "compare": ({"b": _series}, {"now": "today", "then": CAL[10], "pctile": True}),
    "read": ({"s": _series}, {}),
    "calendar_events": ({"s": _series}, {"rule": "month", "month": 2}),
    "find": ({"x": lambda src: _series(src, "x")}, {"cond": {"s": "x", "op": "gt", "v": 150}, "first": 2}),
    "similar": ({"a": lambda src: _series(src, "y"), "fwd": _series},
                {"min_gap": "3S", "top_n": 3, "horizons": [{"sessions": 5}]}),
}


#: (op, input) pairs whose input the op reads ONLY by an identity key (the event DATES of an `at` input): no value column
#: of it is read, so its lineage arrives through that input's `sources` (the `sourced` cases), never through a column
DATES_ONLY = {("backward", "at"): "reads the event dates only", ("forward", "at"): "reads the event dates only",
              ("values_at", "at"): "reads the event dates only"}


def _read_cases():
    return [p for p in _cases() if tuple(p.values) not in DATES_ONLY]


def _cases():
    out = []
    for op, (ins, args) in sorted(FIXTURES.items()):
        for tainted in ins:
            out.append(pytest.param(op, tainted, id=f"{op}:{tainted}"))
    return out


def test_every_registered_op_is_covered():
    """Enumerates the registry: an op with neither a fixture nor a declared source-op reason fails here."""
    registered = set(O.OPS)
    assert registered == set(FIXTURES) | set(SOURCE_OPS), {
        "missing a lineage fixture": sorted(registered - set(FIXTURES) - set(SOURCE_OPS)),
        "fixture for an op that does not exist": sorted((set(FIXTURES) | set(SOURCE_OPS)) - registered)}
    for op in SOURCE_OPS:
        assert not O.OPS[op].inputs or all(t == ("scalar",) for t in O.OPS[op].inputs.values()), op


def _run(op, tainted, mode="sourced"):
    """mode: `sourced` — the tainted input's value columns AND its `sources` name NONE_SRC; `read` — only its COLUMNS
    do (its `sources` say OK_SRC), so the output can only carry NONE_SRC if the op propagated the columns it READ;
    `unknown` — its value columns carry no source at all (unknown lineage) and its `sources` say OK_SRC."""
    ins, args = FIXTURES[op]
    inputs = {}
    for name, build in ins.items():
        if name != tainted:
            inputs[name] = build(OK_SRC)
            continue
        t = build(NONE_SRC)
        if mode in ("read", "unknown"):
            t.sources = frozenset({OK_SRC})
            if mode == "unknown":
                t.columns = [{k: v for k, v in c.items() if k != "source"} if c.get("source") else c for c in t.columns]
        inputs[name] = t
    spec = O.OPS[op]
    why = spec.check_args(args)
    assert why is None, (op, why)
    return spec.run(inputs, args, {"user_id": 7, "turn_id": "t-lineage"})


@pytest.mark.parametrize("op,tainted", _cases())
def test_an_unauthorized_input_reaches_the_output_and_makes_it_none(op, tainted):
    res = _run(op, tainted)
    t = res.table
    assert t is not None, (op, res.refusal)
    reached = NONE_SRC in t.sources or any(c.get("source") is not None and tuple(c["source"]) == NONE_SRC
                                           for c in t.columns)
    assert reached, (op, tainted, sorted(map(str, t.sources)), t.columns)
    assert X.model_level(t) == "none", (op, tainted)


@pytest.mark.parametrize("op,tainted", _read_cases())
def test_an_unauthorized_READ_column_reaches_the_output_even_when_its_table_forgot_it(op, tainted):
    """The input table's own `sources` say OK; only the columns the op reads say NONE_SRC. The output must still carry
    NONE_SRC: an op's lineage follows the columns it READS, not only the tables it was handed."""
    t = _run(op, tainted, "read").table
    reached = NONE_SRC in t.sources or any(c.get("source") is not None and tuple(c["source"]) == NONE_SRC
                                           for c in t.columns)
    assert reached, (op, tainted, sorted(map(str, t.sources)), t.columns)
    assert X.model_level(t) == "none", (op, tainted)
    # every COMPUTED column of a one-input op is computed from that input's (tainted) columns alone: it must carry
    # NONE_SRC or unknown lineage, never the authorized source (an input column passed through keeps its own)
    ins, _args = FIXTURES[op]
    if len(ins) == 1:
        from api.services.uct_agent.study.ops import IDENTITY_KEYS, UNKNOWN_LINEAGE
        src_t = list(ins.values())[0](NONE_SRC)
        given = {c["key"] for c in src_t.columns}
        for c in t.columns:
            if c["key"] in IDENTITY_KEYS or c["key"] in given:
                continue
            s = tuple(c["source"]) if c.get("source") else None
            assert s in (NONE_SRC, UNKNOWN_LINEAGE, None) and s != OK_SRC, (op, c)


@pytest.mark.parametrize("op,tainted", _read_cases())
def test_an_input_column_of_unknown_lineage_makes_the_output_none(op, tainted):
    t = _run(op, tainted, "unknown").table
    assert X.model_level(t) == "none", (op, tainted, sorted(map(str, t.sources)), t.columns)


def test_the_dates_only_inputs_are_real():
    """Each DATES_ONLY pair names a registered op input, and the op's output carries no column of that input."""
    for (op, name), _why in DATES_ONLY.items():
        assert name in O.OPS[op].inputs, (op, name)
        t = _run(op, name).table
        assert not {"run_len", "x"} & set(t.keys()), (op, t.keys())


# ── read_periods: column sources over symbols whose served records come from DIFFERENT sources ────────────────────

def _fake_period_record(served):
    ends = ["2025-03-31", "2025-06-30", "2025-09-30", "2025-12-31"]
    rows = [{"period_end": e, "fiscal_period": f"Q{i + 1}", "values": {"revenue": 10.0 + i}} for i, e in enumerate(ends)]
    info = {"today": ends[-1], "first": ends[0], "basis": "final", "behind": 0, "stale": False, "today_et": "2026-01-15",
            "period_type": "quarterly", "filed": None, "member_source": "UCT fixture"}
    return {"rows": rows, "missing": [], "notes": [], "served": served, "source_word": "statements", "info": info}


def _read_periods_served(monkeypatch, served_by_sym):
    """`read_periods` over INVENTED records: PR.load is patched to serve each symbol from the given source."""
    from api.services.uct_agent.study import periods as PR
    monkeypatch.setattr(PR, "load", lambda ds, sym, fields, **k: (_fake_period_record(served_by_sym[sym]), None))
    res = O.OPS["read_periods"].run({}, {"ds": "fundamentals.quarterly", "symbols": list(served_by_sym),
                                         "fields": ["revenue"], "last": 4}, {"user_id": 7, "turn_id": "t-lineage"})
    assert res.table is not None, res.refusal
    return res.table


SOURCED_PERIOD_COLS = ("period_end", "fiscal_period", "revenue")


def test_read_periods_columns_from_MIXED_served_sources_carry_unknown_lineage(monkeypatch):
    """Two symbols served from different sources: every sourced column is UNKNOWN_LINEAGE (`one_source` of a mix), never
    the dataset's or field's declared source; the table's `sources` still hold every served one."""
    from api.services.uct_agent.study.ops import UNKNOWN_LINEAGE
    other = ("fixture", "other_vendor")
    t = _read_periods_served(monkeypatch, {"AAA": OK_SRC, "BBB": other})
    for k in SOURCED_PERIOD_COLS:
        assert tuple(t.column(k)["source"]) == UNKNOWN_LINEAGE, (k, t.column(k))
    assert t.column("symbol").get("source") is None
    assert {OK_SRC, other} <= set(t.sources)
    assert X.model_level(t) == "none"


def test_read_periods_columns_from_AGREEING_served_sources_carry_that_source(monkeypatch):
    t = _read_periods_served(monkeypatch, {"AAA": OK_SRC, "BBB": OK_SRC})
    for k in SOURCED_PERIOD_COLS:
        assert tuple(t.column(k)["source"]) == OK_SRC, (k, t.column(k))
    assert set(t.sources) == {OK_SRC}

#: (op, input) pairs whose op computes columns from SEVERAL read fields (or one field per output column) and must state
#: an unsourced read field's UNKNOWN_LINEAGE in the output TABLE's `sources` (its table-level `| read` union), not only
#: in a column's source (AUDIT-2 on #3396: removing that union survived the column-level assertions above)
TABLE_LEVEL_READ = [pytest.param("compare", "b", id="compare:b"), pytest.param("forward", "s", id="forward:s")]


@pytest.mark.parametrize("op,tainted", TABLE_LEVEL_READ)
def test_an_UNSOURCED_read_field_puts_unknown_lineage_in_the_output_table_sources(op, tainted):
    """The read value column has NO `source` key at all (not an unauthorized one) and its table's `sources` say OK: the
    output table's own `sources` must carry UNKNOWN_LINEAGE, so the taint survives any later step that drops or
    re-stamps the columns."""
    from api.services.uct_agent.study.ops import UNKNOWN_LINEAGE
    inp = FIXTURES[op][0][tainted](NONE_SRC)
    assert any(c["key"] not in ("date", "symbol") for c in inp.columns)
    res = _run(op, tainted, "unknown")
    t = res.table
    assert t is not None, (op, res.refusal)
    assert UNKNOWN_LINEAGE in t.sources, (op, tainted, sorted(map(str, t.sources)))
    assert OK_SRC in t.sources, (op, tainted)          # the input table's own sources still flow
    assert X.model_level(t) == "none", (op, tainted)
