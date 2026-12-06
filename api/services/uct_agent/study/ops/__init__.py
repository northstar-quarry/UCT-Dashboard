"""Study operators (design §2.3): the in-memory table model and the operator registry.

Every operator is DETERMINISTIC and PURE: no model call, no network, no store read (source operators, which load a
dataset through its held-only loader, arrive in S2b / S5 and register here the same way). An operator returns a
`Result`: a `Table` (or None) plus value-free `counts` the templates may print to the MEMBER, and `notes`.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable, Optional

#: M1 handle types (ledger/types.js HandleType) plus IC-2's `events`
HANDLE_TYPES = ("table", "events", "tickerList", "series", "scalar")
#: an input written inline as a series reference (study/series.py): up to four fields, or exactly one
SERIES_REF, SERIES_REF1 = "seriesRef", "seriesRef1"
#: ⛔ LINEAGE (AUDIT-1 ruling, 2026-11-29, the precondition for forwarding rows to a model). Every column carries the
#: sources of its inputs; every op that READS a column to filter, exclude, rank or take a first-N adds that column's
#: sources to its output table's `sources`, and `sources` flow to every descendant. A read column whose lineage is
#: UNKNOWN (no stated source) adds UNKNOWN_LINEAGE: it has no `policy.AI_USE` entry, so it counts as a `none` source.
#: The identity keys a row is named by (`symbol`, `date`) carry no value and add nothing.
UNKNOWN_LINEAGE = ("unknown", "lineage")
IDENTITY_KEYS = ("symbol", "date")


#: ⛔ TIMING (AUDIT-2 NO-GO, 2026-12-04): a column MEASURED AFTER its row's event session. Read from what each operator
#: already declares on the columns it makes: a measure looking forward (`direction: "after"`: forward, event_study),
#: event_study's exit and status (`role`), and `after_event: True`, stamped on a next-close entry and on every column
#: an operator derives from such a column (metric, rank). Copies (join, values carried along) keep the declaration.
AFTER_EVENT = {"after_event": True}


def after_event(col: Optional[dict]) -> bool:
    """True when `col` holds a value measured after its row's event session (see AFTER_EVENT)."""
    return bool(col) and (col.get("direction") == "after" or col.get("role") in ("exit", "status")
                          or col.get("after_event") is True)


def reads_nothing(a: dict) -> tuple:
    """`OpSpec.reads` for an op whose ARGS name no dataset (it reads only its inputs; an inline series reference is
    read by the plan validator itself, plan.datasets_of)."""
    return ()


def read_source(t: "Table", key: str) -> Optional[tuple]:
    """LINEAGE: the source a READ of `t`'s column `key` brings: its stated source, else UNKNOWN_LINEAGE (unsourced, or
    no such column at this step: fail closed). An identity key brings nothing (None)."""
    if key in IDENTITY_KEYS:
        return None
    c = t.column(key)
    return tuple(c["source"]) if c and c.get("source") else UNKNOWN_LINEAGE


def not_taken(a: dict, allowed, sentence: str) -> str:
    """An operator's "<op> takes ..." refusal, naming the arguments it was given that it does not take (2026-12-05: a
    refusal names exactly what to fix, so the planner's one repair round and the member can act on it)."""
    extra = sorted(str(k)[:24] for k in set(a) - set(allowed))
    return f"{sentence} (not {', '.join(extra[:4])})" if extra else sentence


def said(v) -> str:
    """A word the plan gave, quoted and bounded, for a refusal that names it (the model's own text, never a value read)."""
    return repr(str(v)[:24])


def one_source(srcs) -> tuple:
    """The source a column computed from several read sources carries: the one, when they agree; else UNKNOWN_LINEAGE
    (conservative: a mix is never stated as any one of them; the table's `sources` hold every one)."""
    s = {x for x in srcs if x is not None}
    return next(iter(s)) if len(s) == 1 else UNKNOWN_LINEAGE


@dataclass
class Table:
    type: str                                   # HANDLE_TYPES
    columns: list                               # [{"key", "type", "unit"?, "source"?: (vendor, data_class)}]
    rows: list                                  # [dict]; a missing or None cell is UNKNOWN, never filled
    ordered: bool = False                       # rows are in a ranked order (`top` takes first-N only then)
    sources: frozenset = frozenset()            # every (vendor, data_class) that SHAPED it (D3 taint)
    meta: dict = field(default_factory=dict)    # value-free provenance (dataset ids, as_of, basis)

    def keys(self) -> list:
        return [c["key"] for c in self.columns]

    def column(self, key: str) -> Optional[dict]:
        return next((c for c in self.columns if c["key"] == key), None)


@dataclass
class Result:
    table: Optional[Table] = None
    counts: dict = field(default_factory=dict)  # member-facing counts (excluded, kept_unknown, null, …)
    notes: list = field(default_factory=list)
    refusal: Optional[dict] = None              # {"code", "detail", "outcome", "cause"} when the op refused


class OpRefused(Exception):
    """An operator refusing its input (not a crash): carries the M1 outcome and cause."""

    def __init__(self, code: str, detail: str, outcome: str = "refused", cause: str = "rail", extra: Optional[dict] = None):
        super().__init__(detail)
        self.code, self.detail, self.outcome, self.cause = code, detail, outcome, cause
        #: value-free fields for the node record (S5: an `asked` step's {"ask": {"candidates": [names]}})
        self.extra = dict(extra or {})


@dataclass(frozen=True)
class OpSpec:
    name: str
    inputs: dict                                # input name -> tuple of accepted handle types; "*" = 2..4 of them
    out_type: str
    run: Callable[[dict, dict, dict], Result]   # (inputs: {name: Table}, args, ctx) -> Result
    check_args: Callable[[dict], Optional[str]] = lambda a: None   # pure; None when well formed
    loads: Callable[[dict], frozenset] = lambda node: frozenset()  # dataset ids this node loads (budget)
    scan: bool = False                          # charged to the gateway turn's scan allowance (gateway.charge)
    columns_used: Callable[[dict], tuple] = lambda a: ()           # column keys the args name (hidden / taint checks)
    n_inputs: tuple = (2, 4)                    # how many inputs a "*" operator takes
    check_node: Callable[[dict], Optional[str]] = lambda n: None   # pure, sees the whole node (inputs + args)
    #: earlier steps the ARGS refer to, as (node id, attribute) — e.g. compare's then: "$n1.selected"
    arg_refs: Callable[[dict], tuple] = lambda a: ()
    #: S5: input names that may be left out (scan.run takes `screen` OR a spec / text in its args)
    optional: frozenset = frozenset()
    #: S5: a check run AFTER admission but BEFORE a scan step is charged (inputs, args, ctx) -> None, or raises
    #: OpRefused. A saved screen's own spec is known only here, so its hidden or relative-strength criteria are
    #: refused without spending the turn's scan.
    precharge: Optional[Callable[[dict, dict, dict], None]] = None
    #: when set, the output handle type is that INPUT's type (metric: a table, events or series in, the same out)
    same_type_as: Optional[str] = None
    #: ACCESS (UCT_AGENT_STUDY_DATASETS): the dataset ids this node's ARGS read (pure; tolerant of malformed args).
    #: plan.validate passes each, and every inline series reference, through catalog.dataset_refusal. Every builtin op
    #: MUST declare it (`reads_nothing` when its args name no dataset): None is UNCLASSIFIED and the rail test fails.
    reads: Optional[Callable[[dict], tuple]] = None
    #: DATES (study/bounds.py, live 2026-12-03): False for a step that reads today's snapshot only (scan.*), which a
    #: plan-level `dates` bound cannot limit; a plan with dates and no dated step is refused (plan.validate).
    dated: bool = True
    #: input names whose SERIES rows exec cuts to the plan's dates before the step runs (an aggregate over a series:
    #: stats). Every other series input is measured whole (look-back / look-forward), never cut.
    bound_inputs: tuple = ()


OPS: dict = {}


def register_op(spec: OpSpec) -> None:
    if spec.name in OPS:
        raise ValueError(f"operator {spec.name!r} is already registered")
    if spec.out_type not in HANDLE_TYPES:
        raise ValueError(f"operator {spec.name!r} out_type {spec.out_type!r}")
    OPS[spec.name] = spec


def _load_builtin() -> None:
    from api.services.uct_agent.study.ops import table  # noqa: F401  (registers rank / filter / exclude / top / join)
    from api.services.uct_agent.study.ops import series_ops  # noqa: F401  (read / find / values_at / compare / forward)
    from api.services.uct_agent.study.ops import outcomes  # noqa: F401  (backward / stats / event_study)
    from api.services.uct_agent.study.ops import periods  # noqa: F401  (read_periods / period_change)
    from api.services.uct_agent.study.ops import scan  # noqa: F401  (scan.find / scan.explain / scan.run, S5)
    from api.services.uct_agent.study.ops import similar  # noqa: F401  (similar, the analogs.breadth preset)
    from api.services.uct_agent.study.ops import metric  # noqa: F401  (metric)
    from api.services.uct_agent.study.ops import calendar  # noqa: F401  (calendar_events, P3 seasonality)


_load_builtin()
