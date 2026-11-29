"""S6: custom metrics (design §2.5): study/expr.py and the `metric` operator, on INVENTED fixtures.

* Grammar: precedence, unary minus, parentheses, k / m / b / t suffixes, the bounds (20 nodes, depth 8, a 40-character
  name) and their refusals one past each; functions, strings and comparisons refused with a sentence.
* Null semantics: null propagates; division by zero and a non-finite result give null and are COUNTED.
* Fields: a hidden field gets the F-16 sentence (also at plan validation); an unknown one lists close names; a percent
  plus a price is refused.
* D3: the new column's source is the MOST restrictive of the fields it reads.
* Push-down: a pure-arithmetic filter on the screener table becomes the screener's own `{key: "arith"}` leaf; its rows
  EQUAL the metric evaluated over the rows and then filtered (the real query path over a fixture screener.db).
* rank by the metric; D1 census; D2 cross-user refs; 0 sockets; value-free logs; deterministic digests.
* Mutants (each caught): + over *, divide-by-zero as 0, the node bound off by one, least-restrictive taint, a push-down
  emitting the wrong operator.
No real market value appears here.
"""
from __future__ import annotations

import inspect
import logging
import re
import socket

import pytest

from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import expr as E
from api.services.uct_agent.study import ops as O
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import policy, present
from api.services.uct_agent.study.ops import metric as M
from api.services.uct_agent.study.store import STORE

from tests.test_uct_agent_study_series import SPY_CLOSE, world  # noqa: F401  (the S2b fixture)

SRC_A = ("fixture", "public")
SRC_B = ("fixture", "private")


def _t(rows, cols=None, *, sources=frozenset({SRC_A})):
    cols = cols or [{"key": "symbol", "type": "text"},
                    {"key": "a", "type": "number", "source": SRC_A},
                    {"key": "b", "type": "number", "source": SRC_A},
                    {"key": "c", "type": "number", "source": SRC_A}]
    return O.Table(type="table", columns=cols, rows=rows, sources=sources, meta={})


def _val(text, **row):
    v, why = E.evaluate(E.parse(text).ast, row)
    return v if why is None else why


def _run(t, expr, name="m"):
    args = {"expr": expr, "name": name}
    assert M._check_args(args) is None
    return O.OPS["metric"].run({"t": t}, args, {})


# ── grammar ──────────────────────────────────────────────────────────────────────────────────────────────────────

def test_precedence_and_associativity():
    assert E.parse("a + b * c").ast == {"o": "+", "a": {"f": "a"}, "b": {"o": "*", "a": {"f": "b"}, "b": {"f": "c"}}}
    assert _val("a + b * c", a=1, b=2, c=3) == 7.0
    assert _val("(a + b) * c", a=1, b=2, c=3) == 9.0
    assert _val("a - b - c", a=10, b=3, c=2) == 5.0           # left associative
    assert _val("a / b / c", a=12, b=3, c=2) == 2.0
    assert _val("a * b + c", a=2, b=3, c=4) == 10.0
    assert _val("a - b * c + a / b", a=6, b=3, c=2) == 2.0


def test_unary_minus_and_parentheses():
    assert _val("- a", a=4) == -4.0
    assert _val("- - a", a=4) == 4.0
    assert _val("-(a + b)", a=1, b=2) == -3.0
    assert _val("- a * b", a=2, b=3) == -6.0
    assert _val("a * -2", a=3) == -6.0                       # a signed number literal
    assert _val("((((a))))", a=5) == 5.0
    assert E.parse("((((a))))").nodes == 1                   # parentheses are not nodes
    with pytest.raises(E.ExprError, match="space after a minus"):
        E.parse("a -2")
    with pytest.raises(E.ExprError, match="not closed"):
        E.parse("(a + b")


@pytest.mark.parametrize("text,expected", [("a * 1.5k", 3000.0), ("a * 2m", 4e6), ("a * 3b", 6e9),
                                           ("a * 1t", 2e12), ("a + 0.5", 2.5), ("a * 2M", 4e6)])
def test_number_suffixes(text, expected):
    assert _val(text, a=2) == expected


@pytest.mark.parametrize("text,why", [
    ("abs(a)", "functions"), ("a > 3", "not allowed"), ('a + "x"', "not allowed"), ("a, b", "not allowed"),
    ("5% * a", "plain number"), ("3 * 4", "at least one field"), ("", "needs an expression"), ("a +", "ends too early"),
    ("$AAPL * a", "not allowed"), ("a ^ 2", "can't read")])
def test_refusals_are_sentences(text, why):
    with pytest.raises(E.ExprError, match=re.escape(why)):
        E.parse(text)


def _nodes_text(n_negs: int) -> str:
    """((a+b)+(c+d))+((e+f)+(g+h)) + (i+j): 19 nodes, depth 5; each `- ` adds one node."""
    leaves = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]
    for k in range(n_negs):
        leaves[k] = f"- {leaves[k]}"
    a, b, c, d, e, f, g, h, i, j = leaves
    return f"(({a} + {b}) + ({c} + {d})) + (({e} + {f}) + ({g} + {h})) + ({i} + {j})"


def _depth_text(levels: int) -> str:
    """x1 + (x2 + (... (x_{levels-1} + x_levels))): depth `levels`, 2*levels - 1 nodes."""
    s = f"x{levels}"
    for k in range(levels - 1, 0, -1):
        s = f"x{k} + ({s})"
    return s


def test_bounds_twenty_nodes_and_depth_eight():
    assert E.parse(_nodes_text(1)).nodes == 20
    assert E.parse(_nodes_text(1)).depth <= E.MAX_DEPTH
    with pytest.raises(E.ExprError, match="at most 20"):
        E.parse(_nodes_text(2))                              # 21 nodes, depth 6
    assert E.parse(_depth_text(8)).depth == 8
    with pytest.raises(E.ExprError, match="at most 8"):
        E.parse(_depth_text(9))                              # depth 9, 17 nodes
    with pytest.raises(E.ExprError, match="at most 8"):
        E.parse("(" * 9 + "a" + ")" * 9)                     # runaway nesting is refused while parsing


def test_name_bound_forty_characters():
    assert M._check_args({"expr": "a", "name": "m" * 40}) is None
    assert "1 to 40" in M._check_args({"expr": "a", "name": "m" * 41})
    assert M._check_args({"expr": "a", "name": "Bad Name"})
    assert "reserved" in M._check_args({"expr": "a", "name": "rank"})
    assert M._check_args({"expr": "a", "name": "m", "code": "x"})


# ── null semantics ───────────────────────────────────────────────────────────────────────────────────────────────

def test_null_propagates_and_division_by_zero_and_overflow_are_counted():
    rows = [{"symbol": "AAA", "a": 6.0, "b": 3.0, "c": 1.0},
            {"symbol": "BBB", "a": None, "b": 3.0, "c": 1.0},        # null input
            {"symbol": "CCC", "a": 6.0, "b": 0.0, "c": 1.0},          # division by zero
            {"symbol": "DDD", "a": 6.0, "b": -0.0, "c": 1.0},         # negative zero is zero
            {"symbol": "EEE", "a": 1e308, "b": 1e-308, "c": 1.0},     # overflow: non-finite
            {"symbol": "FFF", "a": float("nan"), "b": 1.0, "c": 1.0},  # a NaN cell is unknown
            {"symbol": "GGG", "a": True, "b": 1.0, "c": 1.0},          # a bool is not a number
            {"symbol": "HHH", "b": 1.0, "c": 1.0}]                     # a missing cell
    res = _run(_t(rows), "a / b + c")
    vals = [r["m"] for r in res.table.rows]
    assert vals == [3.0, None, None, None, None, None, None, None]
    assert {k: v for k, v in res.counts.items() if not k.endswith("_note")} == {
        "name": "m", "computed": 1, "null": 7, "null_input": 4, "div_by_zero": 2, "non_finite": 1}
    assert len(res.notes) == 4 and res.notes[-1] == f"a, b, c have no declared unit: {E.UNITS_RULE}"
    # nothing is filled and the input rows are not changed
    assert "m" not in rows[0]
    # a null numerator beside a zero divisor is a null input (the first reason, left to right)
    assert _val("a / b", a=None, b=0) == E.NULL_INPUT
    assert _val("a * 0 / b", a=1, b=0) == E.DIV_ZERO
    assert _val("a * a * a", a=1e200) == E.NON_FINITE


# ── fields ───────────────────────────────────────────────────────────────────────────────────────────────────────

def _hidden_key():
    from api.services.uct_agent.scan import hidden
    return sorted(hidden.hidden_keys())[0], hidden


def test_a_hidden_field_is_refused_with_the_f16_sentence(world):
    key, hidden = _hidden_key()
    with pytest.raises(E.ExprError) as ex:
        E.parse(f"price * {key}")
    assert str(ex.value) == hidden.refusal_for([key])
    # at plan validation too, before any data is read
    plan = {"v": 1, "nodes": [{"id": "n1", "op": "metric", "in": {"t": SPY_CLOSE},
                               "args": {"expr": f"close * {key}", "name": "m"}}], "show": {"tables": ["$n1"]}}
    _n, why = P.validate(plan)
    assert why == {"code": "hidden_field", "detail": hidden.refusal_for([key])}
    # and at run time, if an operator were ever handed one
    t = _t([{"symbol": "AAA", "a": 1.0}], [{"key": "symbol", "type": "text"}, {"key": key, "type": "number"}])
    with pytest.raises(O.OpRefused) as ex2:
        O.OPS["metric"].run({"t": t}, {"expr": f"{key} * 2", "name": "m"}, {})
    assert ex2.value.detail == hidden.refusal_for([key])


def test_an_unknown_field_lists_close_names():
    t = _t([{"symbol": "AAA", "a": 1.0, "b": 2.0, "c": 3.0}],
           [{"key": "symbol", "type": "text"}, {"key": "gross_margin", "type": "number", "source": SRC_A},
            {"key": "op_margin", "type": "number", "source": SRC_A}])
    with pytest.raises(O.OpRefused) as ex:
        _run(t, "gross_margn - op_margin")
    assert ex.value.code == "bad_metric" and "did you mean gross_margin" in ex.value.detail
    with pytest.raises(O.OpRefused, match="not a number"):
        _run(t, "symbol * 2")
    with pytest.raises(O.OpRefused, match="already has a column"):
        _run(t, "gross_margin * 2", name="op_margin")


def test_units_a_percent_plus_a_price_is_refused():
    cols = [{"key": "symbol", "type": "text"}, {"key": "price", "type": "number", "unit": "$", "source": SRC_A},
            {"key": "gm", "type": "number", "unit": "%", "source": SRC_A},
            {"key": "om", "type": "percent", "source": SRC_A}]
    t = _t([{"symbol": "AAA", "price": 10.0, "gm": 5.0, "om": 2.0}], cols)
    with pytest.raises(O.OpRefused, match="add or subtract"):
        _run(t, "price + gm")
    assert _run(t, "gm - om").table.column("m")["unit"] == "%"
    assert "unit" not in _run(t, "price * gm").table.column("m")         # a product is not one unit
    assert _run(t, "price * 2 + 1").table.column("m")["unit"] == "$"
    assert _run(t, "2 * price / 4").table.column("m")["unit"] == "$"
    assert "unit" not in _run(t, "1 / price").table.column("m")


def _units_table():
    cols = [{"key": "symbol", "type": "text"}, {"key": "price", "type": "number", "unit": "$", "source": SRC_A},
            {"key": "shares", "type": "number", "source": SRC_A}, {"key": "volume", "type": "number", "source": SRC_A},
            {"key": "pct_change", "type": "number", "unit": "%", "source": SRC_A},
            {"key": "eps", "type": "number", "source": SRC_A}]
    return _t([{"symbol": "AAA", "price": 10.0, "shares": 5.0, "volume": 7.0, "pct_change": 1.0, "eps": 2.0}], cols)


def _check_units(e):
    """The AUDIT S6 vectors, against a module's bind (the real one or a mutant)."""
    t = _units_table()

    def refused(text, needle):
        try:
            e.bind(e.parse(text), t.columns)
        except e.ExprError as err:
            assert needle in str(err), (text, str(err))
            return
        raise AssertionError(f"{text!r} was accepted")

    refused("price + price * shares", "product or ratio")       # a unit beside a COMPOUND side
    refused("price + volume", "volume, which has no declared unit")   # UNDECLARED beside a unit
    refused("pct_change + eps * 2", "eps, which has no declared unit")
    refused("volume - pct_change", "volume, which has no declared unit")
    refused("shares + price / volume", "product or ratio")      # an undeclared column beside a COMPOUND side
    refused("price * shares - price * volume", "product or ratio")
    refused("price + pct_change", "a $ and a % value")
    ok = {"price * shares": None, "volume + shares": None, "volume * shares - eps": None, "price * 2 + 1": "$",
          "(price - 1) / 2": "$", "pct_change - pct_change * 3": "%", "price / shares": None, "1 / volume + eps": None}
    for text, u in ok.items():
        assert e.bind(e.parse(text), t.columns)["unit"] == u, text


def test_units_compound_and_undeclared_sides_are_refused_beside_a_unit():
    _check_units(E)
    # the rule is stated in the answer's notes whenever an undeclared column is read
    res = _run(_units_table(), "volume + shares")
    assert res.notes == [f"volume, shares have no declared unit: {E.UNITS_RULE}"]
    assert _run(_units_table(), "price * 2").notes == []


#: every numeric column, across the queryable datasets, with NO declared unit, and its decision under the units rule:
#: refused beside a unit-bearing side or a product / ratio under + and -; combinable with numbers and with each other.
#: A new one fails this census until it is listed here (or its registry row declares a unit).
#: Integration (data-examples): S7 registered analogs.breadth, whose `vix` measure (an index level) declares no unit;
#: it takes the same decision as every other undeclared column.
UNDECLARED_CENSUS = dict.fromkeys([
    "analogs.breadth.vix",
    "earnings.dates.next_earnings_date", "earnings.dates.days_to_earnings", "screener.snapshot.beta",
    "screener.snapshot.avg_volume_30d", "screener.snapshot.pe_fwd", "screener.snapshot.peg",
    "screener.snapshot.pe_ttm", "screener.snapshot.ps", "screener.snapshot.pb", "screener.snapshot.debt_to_equity",
    "screener.snapshot.current_ratio", "screener.snapshot.quick_ratio", "screener.snapshot.p_fcf",
    "screener.snapshot.p_ocf", "screener.snapshot.lt_debt_to_capital", "screener.snapshot.enterprise_value",
    "screener.snapshot.ev_sales", "screener.snapshot.ev_ebitda", "screener.snapshot.ev_fcf",
    "screener.snapshot.eps_ttm", "screener.snapshot.revenue_ps", "screener.snapshot.fcf_ps",
    "screener.snapshot.book_value_ps", "screener.snapshot.cash_ps", "screener.snapshot.working_capital",
    "screener.snapshot.income_quality", "screener.snapshot.interest_coverage",
    "screener.snapshot.net_debt_to_ebitda", "screener.snapshot.cash_ratio", "screener.snapshot.asset_turnover",
    "screener.snapshot.ipo_date", "screener.snapshot.ipo_age_days", "screener.snapshot.rsi14",
    "screener.snapshot.run_close_ema20", "screener.snapshot.run_close_sma50", "screener.snapshot.run_close_sma200",
    "screener.snapshot.run_ema9_ema20", "screener.snapshot.run_sma20_sma50", "screener.snapshot.run_sma50_sma200",
    "screener.snapshot.avg_volume_10d", "screener.snapshot.avg_volume_50d", "screener.snapshot.min_volume_3d_prior",
    "screener.snapshot.vol_up_run", "screener.snapshot.vol_down_run", "screener.snapshot.new_high_lookback",
    "screener.snapshot.new_low_lookback", "screener.snapshot.breakout_20d_age", "screener.snapshot.high_52w_age",
    "screener.snapshot.low_52w_age", "screener.snapshot.close_position", "screener.snapshot.candle_recent_bars_ago",
    "screener.snapshot.inside_bar_run", "screener.snapshot.higher_lows_run", "screener.snapshot.consecutive_up",
    "screener.snapshot.vol_nweek_low", "screener.snapshot.avg_body_pct_5", "screener.snapshot.ema_touch_count",
    "screener.snapshot.consecutive_down", "screener.snapshot.body_pct", "screener.snapshot.upper_wick_pct",
    "screener.snapshot.lower_wick_pct", "screener.snapshot.shares_outstanding", "screener.snapshot.float_shares",
    "screener.snapshot.short_ratio", "screener.snapshot.insider_cluster_days",
    "screener.snapshot.next_earnings_date", "screener.snapshot.days_to_earnings", "screener.snapshot.upgrades_30d",
    "screener.snapshot.downgrades_30d",
], "refuse_beside_unit")


def test_census_of_numeric_columns_with_no_declared_unit():
    from api.services.uct_agent.study import catalog
    reg = catalog.registry()
    live = [f"{i}.{f.key}" for i in reg.ids() for f in reg.get(i).fields()
            if f.type not in E.NON_NUMERIC and E._unit({"type": f.type, "unit": f.unit}) is None]
    assert sorted(live) == sorted(UNDECLARED_CENSUS)
    assert set(UNDECLARED_CENSUS.values()) == {"refuse_beside_unit"}
    # the decision holds for each one: beside a unit it is refused, beside a number and another undeclared it is not
    for ref in UNDECLARED_CENSUS:
        key = ref.rsplit(".", 1)[1]
        cols = [{"key": key, "type": "number"}, {"key": "price", "type": "number", "unit": "$"},
                {"key": "zz_other", "type": "number"}]
        with pytest.raises(E.ExprError, match="no declared unit"):
            E.bind(E.parse(f"{key} + price"), cols)
        assert E.bind(E.parse(f"{key} * 2 - zz_other + 1"), cols)["unit"] is None


# ── the copied lexer: drift against the live screener grammar, and no private screener import ──────────────────

def test_expr_lex_matches_the_live_screener_grammar():
    from api.services.screener import grammar as G
    from api.services.uct_agent.study import expr_lex as L
    assert inspect.getsource(L._plain_number) == inspect.getsource(G._plain_number)
    assert L._TOKEN.pattern == G._TOKEN.pattern and L._TOKEN.flags == G._TOKEN.flags
    assert L.SUFFIX == G.SUFFIX and L.MAX_TEXT == G.MAX_TEXT
    assert [f.name for f in __import__("dataclasses").fields(L.Tok)] == [f.name for f in __import__("dataclasses").fields(G.Tok)]
    text = """(price - sma50) / price * 1.5k + -2 - x.y >= 3% "s" 'q' $AAPL #wl:1 [a, b] 2m a-b 0.5t == != <= 7B9"""

    def vec(mod):
        out, i = [], 0
        while i < len(text):
            m = mod._TOKEN.match(text, i)
            assert m, i
            out.append((m.lastgroup, m.group(), m.start()))
            i = m.end()
        return out
    assert vec(L) == vec(G)
    nums = [(k, t) for k, t, _p in vec(L) if k == "num" and not t.endswith("%")]
    assert [L._plain_number(L.Tok("num", t, 0)) for _k, t in nums] == [G._plain_number(G.Tok("num", t, 0)) for _k, t in nums]
    head = (STUDY_DIR / "expr_lex.py").read_text(encoding="utf-8")
    assert "api/services/screener/grammar.py" in head and re.search(r"git blob [0-9a-f]{40}", head)


STUDY_DIR = __import__("pathlib").Path(E.__file__).resolve().parent


def _private_screener_imports(path, source: str) -> list:
    """`from …screener.grammar import _x`, or `<alias of screener.grammar>._x`, anywhere in a study module."""
    import ast
    bad, aliases = [], set()
    tree = ast.parse(source)
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            if mod.endswith("screener.grammar"):
                bad += [f"{path.name}:{node.lineno} imports {a.name}" for a in node.names if a.name.startswith("_")]
            if mod.endswith("screener"):
                aliases |= {a.asname or a.name for a in node.names if a.name == "grammar"}
        if isinstance(node, ast.Import):
            aliases |= {a.asname for a in node.names if a.name.endswith("screener.grammar") and a.asname}
    for node in ast.walk(tree):
        if (isinstance(node, ast.Attribute) and node.attr.startswith("_") and not node.attr.startswith("__")
                and isinstance(node.value, ast.Name) and node.value.id in aliases):
            bad.append(f"{path.name}:{node.lineno} reads grammar.{node.attr}")
        if (isinstance(node, ast.Attribute) and node.attr.startswith("_") and not node.attr.startswith("__")
                and isinstance(node.value, ast.Attribute) and node.value.attr == "grammar"):
            bad.append(f"{path.name}:{node.lineno} reads grammar.{node.attr}")
    return bad


def test_no_study_module_imports_a_private_screener_grammar_name():
    files = sorted(STUDY_DIR.rglob("*.py"))
    assert any(p.name == "expr.py" for p in files)
    for p in files:
        assert _private_screener_imports(p, p.read_text(encoding="utf-8")) == [], p
    src = (STUDY_DIR / "expr.py").read_text(encoding="utf-8")
    for mutant in (src.replace("import math\n", "import math\nfrom api.services.screener.grammar import _TOKEN\n", 1),
                   src.replace("from api.services.uct_agent.study import expr_lex as G",
                               "from api.services.screener import grammar as G")):
        assert mutant != src and _private_screener_imports(STUDY_DIR / "expr.py", mutant)


# ── D3: taint ────────────────────────────────────────────────────────────────────────────────────────────────────

def _check_taint(mod):
    cols = [{"key": "symbol", "type": "text"}, {"key": "pub", "type": "number", "source": SRC_A},
            {"key": "priv", "type": "number", "source": SRC_B}, {"key": "bare", "type": "number"}]
    t = _t([{"symbol": "AAA", "pub": 1.0, "priv": 2.0, "bare": 3.0}], cols, sources=frozenset({SRC_A}))
    run = mod._metric
    both = run({"t": t}, {"expr": "pub + priv", "name": "m"}, {}).table
    assert both.column("m")["source"] == SRC_B
    assert run({"t": t}, {"expr": "priv + pub", "name": "m"}, {}).table.column("m")["source"] == SRC_B
    assert X.model_level(both) == "none" and SRC_B in both.sources
    pub = run({"t": t}, {"expr": "pub * 2", "name": "m"}, {}).table
    assert pub.column("m")["source"] == SRC_A
    # a column with no stated source makes the metric's source unknown (default-deny)
    assert run({"t": t}, {"expr": "pub + bare", "name": "m"}, {}).table.column("m")["source"] is None


def test_d3_the_taint_is_the_most_restrictive_of_the_fields_read(monkeypatch):
    monkeypatch.setitem(policy.AI_USE, SRC_A, "values")
    _check_taint(M)
    cols = [{"key": "symbol", "type": "text"}, {"key": "pub", "type": "number", "source": SRC_A},
            {"key": "priv", "type": "number", "source": SRC_B}]
    t = _t([{"symbol": "AAA", "pub": 1.0, "priv": 2.0}], cols, sources=frozenset({SRC_A}))
    # a metric over public fields only, on a public table, keeps the public level
    pub_only = _t([{"symbol": "AAA", "pub": 1.0}], cols[:2], sources=frozenset({SRC_A}))
    assert X.model_level(_run(pub_only, "pub * 3").table) == "values"
    # ranking a public table by a metric that read a `none` field taints the ranking (the column is dropped from view
    # but its source stays in the table's sources)
    ranked = O.OPS["rank"].run({"t": _run(t, "priv * 3").table}, {"by": "m"}, {}).table
    assert X.model_level(ranked) == "none"


# ── rank / filter / top by the metric ────────────────────────────────────────────────────────────────────────────

def test_rank_filter_and_top_by_the_metric():
    rows = [{"symbol": s, "a": a, "b": b, "c": 0.0}
            for s, a, b in [("AAA", 10.0, 2.0), ("BBB", 3.0, 1.0), ("CCC", 8.0, 0.0), ("DDD", 1.0, 1.0),
                            ("EEE", 9.0, 3.0)]]
    m = _run(_t(rows), "a / b", name="ratio").table          # 5, 3, null, 1, 3
    r = O.OPS["rank"].run({"t": m}, {"by": "ratio", "dir": "desc"}, {})
    assert [(x["symbol"], x["rank"]) for x in r.table.rows] == [("AAA", 1), ("BBB", 2), ("EEE", 3), ("DDD", 4),
                                                                 ("CCC", None)]
    assert r.counts["null"] == 1
    top = O.OPS["top"].run({"t": r.table}, {"n": 2}, {}).table
    assert [x["symbol"] for x in top.rows] == ["AAA", "BBB"]
    f = O.OPS["filter"].run({"t": m}, {"where": {"s": "ratio", "op": "gte", "v": 3}}, {})
    assert [x["symbol"] for x in f.table.rows] == ["AAA", "BBB", "EEE"] and f.counts["unknown_dropped"] == 1
    ex = O.OPS["exclude"].run({"t": m}, {"where": {"s": "ratio", "op": "gte", "v": 3}}, {})
    assert [x["symbol"] for x in ex.table.rows] == ["CCC", "DDD"] and ex.counts["unknown_kept"] == 1


# ── push-down to the screener's arith leaf ───────────────────────────────────────────────────────────────────────

SCREENER_ROWS = [
    {"ticker": "AAA", "price": 100.0, "avg_volume_30d": 2_000_000, "gross_margin": 60.0, "op_margin": 30.0},
    {"ticker": "BBB", "price": 50.0, "avg_volume_30d": 500_000, "gross_margin": 20.0, "op_margin": 25.0},
    {"ticker": "CCC", "price": 10.0, "avg_volume_30d": 1_500_000, "gross_margin": 35.0, "op_margin": 0.0},
    {"ticker": "DDD", "price": 5.0, "avg_volume_30d": None, "gross_margin": None, "op_margin": None},
    {"ticker": "EEE", "price": 20.0, "avg_volume_30d": 1_000_000, "gross_margin": 40.0, "op_margin": 40.0},
    {"ticker": "FFF", "price": 0.5, "avg_volume_30d": 40_000_000, "gross_margin": 10.0, "op_margin": -5.0},
]
SCREENER_COLS = [{"key": "symbol", "type": "text"},
                 {"key": "price", "type": "number", "unit": "$", "source": ("massive", "reference")},
                 {"key": "avg_volume_30d", "type": "number", "source": ("massive", "reference")},
                 {"key": "gross_margin", "type": "number", "unit": "%", "source": ("fmp", "fundamentals")},
                 {"key": "op_margin", "type": "number", "unit": "%", "source": ("fmp", "fundamentals")}]


@pytest.fixture
def screener_db(tmp_path, monkeypatch):
    from api.services.screener import grammar, logic
    from api.services.screener import snapshot_db as db
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    monkeypatch.setenv(logic.FLAG, "1")
    monkeypatch.setenv(grammar.V2_FLAG, "1")
    db.init_db()
    db.upsert_rows([dict(r, snapshot_date="2026-10-01") for r in SCREENER_ROWS])
    return tmp_path


def _screen(filters_):
    from api.services.screener import query as Q
    return sorted(r["ticker"] for r in Q.run_scan({"filters": filters_, "page_size": 100})["rows"])


def _local(expr, where, mod=M):
    t = O.Table(type="table", columns=SCREENER_COLS,
                rows=[{"symbol": r["ticker"], **{k: v for k, v in r.items() if k != "ticker"}} for r in SCREENER_ROWS],
                sources=frozenset(), meta={})
    m = mod._metric({"t": t}, {"expr": expr, "name": "m"}, {}).table
    return sorted(r["symbol"] for r in O.OPS["filter"].run({"t": m}, {"where": where}, {}).table.rows)


PUSH_CASES = [
    # (expr, where): every value at a boundary somewhere in the fixture, so each operator is distinguished
    ("avg_volume_30d * price", {"s": "m", "op": "gt", "v": 20e6}),          # AAA 200m, EEE 20m (boundary), FFF 20m
    ("avg_volume_30d * price", {"s": "m", "op": "gte", "v": 20e6}),
    ("avg_volume_30d * price", {"s": "m", "op": "lt", "v": 20e6}),
    ("avg_volume_30d * price", {"s": "m", "op": "lte", "v": 20e6}),
    ("avg_volume_30d * price", {"s": "m", "op": "eq", "v": 20e6}),
    ("avg_volume_30d * price", {"s": "m", "op": "ne", "v": 20e6}),
    ("(gross_margin - op_margin) / gross_margin", {"s": "m", "op": "gte", "v": 0.5}),
    ("gross_margin / op_margin", {"s": "m", "op": "gt", "v": 1}),           # CCC divides by zero: no match
    ("gross_margin - op_margin * 2", {"s": "m", "op": "gte", "v": 0}),
    ("- op_margin + 10", {"s": "m", "op": "gt", "v": 0}),                  # unary minus pushed as 0 - x
    ("price * (1 / 2)", {"s": "m", "op": "eq", "v": 50}),                 # a literal-only subterm stays float
    ("price + 1.5k / 1k", {"s": "m", "op": "between", "v": [11.5, 51.5]}),
    ("price", {"all": [{"s": "m", "op": "gt", "v": 5}, {"s": "m", "op": "lte", "v": 50}]}),
]


def _check_pushdown(mod):
    for expr, where in PUSH_CASES:
        pushed, why = mod.pushdown_filter({"expr": expr, "name": "m"}, where)
        assert why is None, (expr, why)
        assert all(f["key"] == "arith" for f in pushed)
        assert _screen(pushed) == _local(expr, where, mod), (expr, where)


def test_pushdown_equals_evaluating_then_filtering(screener_db):
    _check_pushdown(M)
    # the fixture really distinguishes the operators at the boundary
    assert _local("avg_volume_30d * price", {"s": "m", "op": "gt", "v": 20e6}) != \
        _local("avg_volume_30d * price", {"s": "m", "op": "gte", "v": 20e6})


def test_pushdown_shape_under_the_flag(monkeypatch):
    from api.services.screener import grammar
    monkeypatch.setenv(grammar.V2_FLAG, "1")
    pushed, why = M.pushdown_filter({"expr": "- price * 2", "name": "m"}, {"s": "m", "op": "lt", "v": 3})
    assert why is None
    assert pushed == [{"key": "arith", "op": "lt",
                       "lhs": {"o": "*", "a": {"o": "-", "a": {"n": 0.0}, "b": {"f": "price"}}, "b": {"n": 2.0}},
                       "rhs": {"n": 3.0}}]


@pytest.mark.parametrize("expr,where,unknown,why", [
    ("price * 2", {"any": [{"s": "m", "op": "gt", "v": 1}]}, "drop", "only over the metric"),
    ("price * 2", {"not": {"s": "m", "op": "gt", "v": 1}}, "drop", "only over the metric"),
    ("price * 2", {"s": "price", "op": "gt", "v": 1}, "drop", "only over the metric"),
    ("price * 2", {"s": "m", "op": "gt", "v": 1}, "keep", "drops unknown"),
    ("price * 2", {"s": "m", "op": "unknown"}, "drop", "can't compare"),
    ("price * sector", {"s": "m", "op": "gt", "v": 1}, "drop", "not a screener number"),
])
def test_what_is_not_pushed_down_is_evaluated_locally(monkeypatch, expr, where, unknown, why):
    from api.services.screener import grammar
    monkeypatch.setenv(grammar.V2_FLAG, "1")
    pushed, reason = M.pushdown_filter({"expr": expr, "name": "m"}, where, unknown)
    assert pushed is None and why in reason


def test_pushdown_is_off_with_the_screener_switch_and_a_sort_is_always_local(monkeypatch):
    from api.services.screener import grammar
    monkeypatch.delenv(grammar.V2_FLAG, raising=False)
    assert M.pushdown_filter({"expr": "price * 2", "name": "m"}, {"s": "m", "op": "gt", "v": 1})[0] is None
    monkeypatch.setenv(grammar.V2_FLAG, "1")
    assert M.pushdown_sort({"expr": "price * 2", "name": "m"})[0] is None


# ── plans: D2, typing, census, sockets, logs, digests ────────────────────────────────────────────────────────────

METRIC_NODE = {"id": "n1", "op": "metric", "in": {"t": SPY_CLOSE}, "args": {"expr": "close * 2 - close", "name": "m"}}


def _study(nodes, turn, summary=None):
    plan = {"v": 1, "nodes": nodes, "show": {"tables": [f"$n{len(nodes)}"], **({"summary": summary} if summary else {})}}
    norm, why = P.validate(plan)
    assert why is None, why
    res = X.run(norm, user_id=7, turn_id=turn)
    assert all(n["status"] == "ok" for n in res["nodes"]), res["nodes"]
    return norm, res


def test_a_metric_over_a_series_is_a_series_and_keeps_every_row(world):
    norm, res = _study([METRIC_NODE, {"id": "n2", "op": "stats", "in": {"t": "$n1"}, "args": {"of": "m"}}],
                       "t-series", summary="metric.v1")
    t = res["tables"]["n1"]
    assert t.type == "series" and res["nodes"][0]["handle"]["type"] == "series"
    assert all(r["m"] == pytest.approx(r["close"]) for r in t.rows)
    text = present.for_member(res, norm, res["tables"])["answer"]["text"]
    assert text and not re.search(r"\{|\}", "\n".join(text))
    # the plan types the output like its input: a series can't be ranked (rank takes tables)
    bad = {"v": 1, "nodes": [METRIC_NODE, {"id": "n2", "op": "rank", "in": {"t": "$n1"}, "args": {"by": "m"}}],
           "show": {"tables": ["$n2"]}}
    assert P.validate(bad)[1]["code"] == "type_mismatch"


def test_d2_another_user_cannot_read_a_metric_handle(world):
    _n, res = _study([METRIC_NODE], "t-d2m")
    ref = res["nodes"][0]["handle"]["ref"]
    assert STORE.get(7, ref) is not None
    assert STORE.get(8, ref) is None and STORE.describe(8, ref) is None
    assert STORE.get(8, ref.replace("t-d2m", "t-d2x")) is None
    assert STORE.describe(7, ref, for_model=True) == {"type": "series"}


def test_d3_a_metric_handle_is_none_at_beta(world):
    _n, res = _study([METRIC_NODE], "t-d3m")
    assert res["nodes"][0]["handle"]["level"] == "none"


def test_zero_sockets_value_free_logs_and_deterministic_digests(world, monkeypatch, caplog):
    attempts = []
    monkeypatch.setattr(socket.socket, "connect", lambda *a, **k: attempts.append(1))
    monkeypatch.setattr(socket, "create_connection", lambda *a, **k: attempts.append(1))
    caplog.set_level(logging.DEBUG)
    a = _study([METRIC_NODE], "t-det-a")[1]
    b = _study([METRIC_NODE], "t-det-b")[1]
    assert attempts == [] and a["provider_calls"] == 0
    assert a["nodes"][0]["handle"]["digest"] == b["nodes"][0]["handle"]["digest"]
    for rec in caplog.records:
        if rec.name.startswith("uct_agent.study"):
            assert re.fullmatch(r"uct_agent\.study op=[a-z_.]+ status=[a-z]+ ms=\d+", rec.getMessage())


def test_d1_the_census_covers_expr_and_the_metric_operator():
    from tests.test_uct_agent_study_catalog import _census, _study_files
    files = {p.name: p for p in _study_files()}
    for name in ("expr.py", "metric.py"):
        p = files[name]
        assert _census(p, p.read_text(encoding="utf-8")) == [], name
    p = files["expr.py"]
    mutant = p.read_text(encoding="utf-8").replace("import math\n", "import math\nfrom api.services.uct_agent.turn import LOCAL_RESULT_NOTE\n", 1)
    assert mutant != p.read_text(encoding="utf-8") and _census(p, mutant)


def test_no_code_execution_in_expr():
    src = inspect.getsource(E)
    for banned in ("eval(", "exec(", "getattr(", "__import__", "compile(", "import re\n"):
        assert banned not in src, banned


def test_template_is_draft_and_its_placeholders_are_metric_counts():
    tm = present.templates()["metric.v1"]
    assert tm["requires"] == ["metric"]
    src = inspect.getsource(M)
    for line in tm["lines"]:
        assert not re.search(r"\d", re.sub(r"\{[a-z_.0-9]+\}", "", line)), line
        for op, name in re.findall(r"\{([a-z_]+)(?:\.[1-9])?\.([a-z_]+)\}", line):
            if op == "metric":
                assert f'"{name}"' in src or f"{name}=" in src or name in ("null_input", "div_by_zero", "non_finite"), name


def _summary(rows, expr):
    res = _run(_t(rows), expr)
    node = {"id": "n1", "op": "metric", "status": "ok", "counts": res.counts, "args": {"expr": expr, "name": "m"}}
    return present.summary("metric.v1", [node], {"n1": res.table})


def test_metric_v1_count_lines_print_only_when_the_count_is_not_zero():
    clean = _summary([{"symbol": "AAA", "a": 6.0, "b": 3.0, "c": 1.0}], "a / b")
    assert clean == ["Added the metric m to each row.", "1 rows have a value."]
    assert not any("divided by zero" in x or "no value" in x or "too large" in x for x in clean)
    mixed = _summary([{"symbol": "AAA", "a": 6.0, "b": 3.0, "c": 1.0}, {"symbol": "BBB", "a": 6.0, "b": 0.0, "c": 1.0},
                      {"symbol": "CCC", "a": 1e308, "b": 1e-308, "c": 1.0}], "a / b")
    assert mixed == ["Added the metric m to each row.", "1 rows have a value.", "2 rows have no value.",
                     "1 rows divided by zero, so their metric is empty.",
                     "1 rows gave a number too large to show, so their metric is empty."]
    none_ok = _summary([{"symbol": "AAA", "a": None, "b": 3.0, "c": 1.0}], "a / b")
    assert none_ok == ["Added the metric m to each row.", "1 rows have no value."]
    assert not any(re.search(r"0", x) for x in clean + mixed + none_ok)


# ── mutants ──────────────────────────────────────────────────────────────────────────────────────────────────────

def _expr_mutant(src: str):
    import sys
    import types
    mod = types.ModuleType("expr_mutant")                      # a real module: its dataclass needs sys.modules
    sys.modules["expr_mutant"] = mod
    try:
        exec(compile(src, "expr_mutant.py", "exec"), mod.__dict__)  # noqa: S102 — a test mutant of our own module
    finally:
        sys.modules.pop("expr_mutant", None)
    return mod


def _metric_mutant(src: str):
    body = src[: src.index("register_op(OpSpec(")]               # the mutant runs unregistered
    ns: dict = {"__name__": "metric_mutant"}
    exec(compile(body, "metric_mutant.py", "exec"), ns)  # noqa: S102 — a test mutant of our own module
    return type("M", (), {k: staticmethod(v) if callable(v) and not isinstance(v, type) else v for k, v in ns.items()})


def _check_precedence(e):
    v, _ = e.evaluate(e.parse("a + b * c").ast, {"a": 1, "b": 2, "c": 3})
    assert v == 7.0
    v, _ = e.evaluate(e.parse("a * b - c").ast, {"a": 2, "b": 3, "c": 4})
    assert v == 2.0


def _check_div_zero(e):
    assert e.evaluate(e.parse("a / b").ast, {"a": 1, "b": 0}) == (None, e.DIV_ZERO)


def _check_node_bound(e):
    assert e.parse(_nodes_text(1)).nodes == 20
    try:
        e.parse(_nodes_text(2))
    except e.ExprError:
        return
    raise AssertionError("21 nodes were accepted")


EXPR_MUTANTS = [
    ("+ binds tighter than *", 'ADD_OPS, MUL_OPS = ("+", "-"), ("*", "/")', 'ADD_OPS, MUL_OPS = ("*", "/"), ("+", "-")',
     _check_precedence),
    ("divide by zero gives 0", "return None, DIV_ZERO", "return 0.0, None", _check_div_zero),
    ("node bound one too strict", "if self.nodes > MAX_NODES:", "if self.nodes >= MAX_NODES:", _check_node_bound),
    ("node bound one too loose", "if self.nodes > MAX_NODES:", "if self.nodes > MAX_NODES + 1:", _check_node_bound),
    ("units: an undeclared column is compatible with a unit", "if {ka, kb} == {UNIT, UNDECLARED}:", "if False:",
     _check_units),
    ("units: a compound side is compatible", "if COMPOUND in (ka, kb):", "if False:", _check_units),
    ("units: a product of a unit and a column is undeclared", "        return COMPOUND, None\n",
     "        return UNDECLARED, None\n", _check_units),
]


@pytest.mark.parametrize("name,old,new,check", EXPR_MUTANTS, ids=[m[0] for m in EXPR_MUTANTS])
def test_each_expr_mutant_is_caught(name, old, new, check):
    src = inspect.getsource(E)
    assert src.count(old) == 1, name
    check(_expr_mutant(src))                                     # the unmutated copy passes
    with pytest.raises((AssertionError, TypeError, KeyError, ValueError)):
        check(_expr_mutant(src.replace(old, new)))


def _check_taint_values(mod):
    old = policy.AI_USE.get(SRC_A)
    policy.AI_USE[SRC_A] = "values"
    try:
        _check_taint(mod)
    finally:
        if old is None:
            policy.AI_USE.pop(SRC_A, None)
        else:
            policy.AI_USE[SRC_A] = old


METRIC_MUTANTS = [
    ("taint becomes least restrictive", "return min(sources, key=_strictness)", "return max(sources, key=_strictness)",
     _check_taint_values),
    ("push-down gte sent as gt", '"gte": "gte"', '"gte": "gt"', _check_pushdown),
    ("push-down lt sent as lte", '"lt": "lt"', '"lt": "lte"', _check_pushdown),
    ("push-down unary minus as plus", '{"o": "-", "a": {"n": 0.0}', '{"o": "+", "a": {"n": 0.0}', _check_pushdown),
]


@pytest.mark.parametrize("name,old,new,check", METRIC_MUTANTS, ids=[m[0] for m in METRIC_MUTANTS])
def test_each_metric_mutant_is_caught(name, old, new, check, screener_db):
    src = inspect.getsource(M)
    assert src.count(old) == 1, name
    check(_metric_mutant(src))
    with pytest.raises((AssertionError, TypeError, KeyError, ValueError)):
        check(_metric_mutant(src.replace(old, new)))
