"""The dataset catalog (design §1, increment S1). Contract: docs/agent/DATA_CATALOG.md.

ONE CATALOG, DERIVED. Datasets are registered by the modules in `DATASET_REGISTRARS`, loaded once (the same pattern
as gateway `REGISTRARS`). Each `DatasetSpec.fields` is a callable over the source's OWN describe function (the
screener `field_catalog`, `breadth_metrics`, `series_adapters`, the econ registry, `gateway.describe()`), so a field
added at the source is listed here the day it ships. Licensing comes from `provider_licensing_class`; ai_use from
`policy.AI_USE`. A new dataset is one `register(...)` call in a registrar module: no prompt, schema or model edit.

PURE. Nothing here reads a data store or calls a provider: `describe()` / `index_text()` are functions of the
registry and the process env (arming) only. The conformance suite patches every loader to raise and blocks the
network to prove it. `loader` is a dotted path string, resolved by the executor (S2a), never imported here.

⛔ NO VALUES and no numbers we author. Titles, cadence and source names are checked digit-free at registration
(AUDIT Q-A3); numerals reach the output only inside a source registry's own keys and labels (definitional, e.g. a
moving-average length) and as `since_year` years. Model-facing output goes through `policy.project_for_model` only.
"""
from __future__ import annotations

import difflib
import importlib
import json
import os
import re
import threading
from dataclasses import dataclass
from typing import Any, Callable, Optional

DATASET_REGISTRARS = (
    "api.services.uct_agent.study.datasets.breadth",
    "api.services.uct_agent.study.datasets.price",
    "api.services.uct_agent.study.datasets.screener",
    "api.services.uct_agent.study.datasets.series",
    "api.services.uct_agent.study.datasets.fundamentals",
    "api.services.uct_agent.study.datasets.cards",
    "api.services.uct_agent.study.datasets.analogs",
)

GRAINS = ("series", "panel", "table", "events", "card")
ALIGNMENTS = ("session", "as_of", "snapshot", "none")
BASES = ("live", "delayed", "intraday", "provisional", "final", "historical")
MD1_FRESHNESS = ("live", "delayed", "periodic", "historical")
FIELD_TYPES = ("number", "percent", "count", "ratio", "date", "enum", "bool", "text")
OPS = frozenset({"read", "find", "values_at", "compare", "forward", "backward", "stats", "similar", "event_study", "scan", "rank",
                 "filter", "exclude", "top", "metric", "join", "show", "read_periods", "period_change",
                 "calendar_events"})
DISPLAY_CLASSES = ("A", "LA")
#: = turn_v2.MAX_RESULT_CHARS (pinned by test): the most a describe may put in front of the model
MAX_DESCRIBE_CHARS = 2000
MAX_IDS = 3
MAX_MATCH_CHARS = 40
#: THE study dataset allowlist (comma list of dataset ids): what describe lists AND what any study entry point may read
#: (`dataset_refusal`). FAILS CLOSED: unset or empty admits NOTHING; unknown names admit nothing.
DATASETS_ENV = "UCT_AGENT_STUDY_DATASETS"

_DIGIT = re.compile(r"\d")
_MATCH_OK = re.compile(r"^[A-Za-z0-9 _%.\-]{1,40}$")


@dataclass(frozen=True)
class FieldSpec:
    key: str                               # the source's own key
    label: str                             # the source's own label, never written here
    type: str                              # FIELD_TYPES
    unit: Optional[str] = None
    domain: Optional[str] = None
    source: Optional[tuple] = None         # (vendor, data_class) override of the dataset's source
    enum: Optional[tuple] = None
    params: Optional[tuple] = None         # parameter names (e.g. ("period",)); bounds stay in the validator
    live: bool = False                     # the intraday overlay can update it during the session
    since_year: Optional[int] = None       # per-field history start (econ), else the dataset's
    group: Optional[str] = None            # the source's own grouping (screener category, econ category)


@dataclass(frozen=True)
class DatasetSpec:
    id: str
    family: str
    title: str                             # value-free, digit-free, ≤ 80 chars
    grain: str
    keys: tuple                            # ({"name": "universe", "enum": (...)}, ) | ({"name": "symbol", "type": "ticker"}, )
    fields: Callable[[], list]             # DERIVED: calls the source's own describe function
    alignment: str
    history: Callable[[], dict]            # static {"since_year": int|None, "since_year_by_key": {k: int}}
    cadence: str                           # digit-free text
    freshness: dict                        # {"md1": MD1_FRESHNESS, "basis": BASES}
    source: tuple                          # (vendor, data_class) -> provider_licensing_class + policy.AI_USE
    member_source_name: str                # the product-facing name the member already sees (no vendor named)
    gate: tuple = ()                       # inherited arming: "kind:<name>", "scan", "flag:<ENV>", "envin:<ENV>=a|b", "enveq:<ENV>=a|b"
    loader: Optional[str] = None           # dotted path, held-only; resolved by the executor, never here
    ops: frozenset = frozenset()
    inventory_rows: tuple = ()             # DATA-INVENTORY-2026-11-28 row numbers this dataset covers
    member_only: bool = False              # served to the member only (a model-isolated kind's card)
    limits: Optional[dict] = None
    #: the source registry the fields are derived from (dotted path), named when the pinned index drifts
    derived_from: str = ""
    #: KNOWABILITY (2026-12-05): a session's value is published only AFTER that session's close (UCT breadth), so an
    #: outcome on data known at the close (price) can't start at that close: forward / event_study enter at the next
    #: session's close (ops/series_ops.entry_rule). REQUIRED for every non-card dataset (the knowability rail, G1):
    #: True or False, declared with its reason at the registration; None (undeclared) is refused by register()
    known_after_close: Optional[bool] = None


class CatalogRegistry:
    def __init__(self) -> None:
        self._ds: dict[str, DatasetSpec] = {}

    def register(self, spec: DatasetSpec) -> None:
        if spec.id in self._ds:
            raise ValueError(f"dataset {spec.id!r} is already registered")
        if spec.grain not in GRAINS:
            raise ValueError(f"dataset {spec.id!r} grain {spec.grain!r}")
        if spec.alignment not in ALIGNMENTS:
            raise ValueError(f"dataset {spec.id!r} alignment {spec.alignment!r}")
        if spec.freshness.get("md1") not in MD1_FRESHNESS or spec.freshness.get("basis") not in BASES:
            raise ValueError(f"dataset {spec.id!r} freshness {spec.freshness!r}")
        if not spec.ops <= OPS:
            raise ValueError(f"dataset {spec.id!r} unknown ops {sorted(spec.ops - OPS)}")
        for name in ("title", "cadence", "member_source_name", "family"):
            v = getattr(spec, name)
            if not isinstance(v, str) or not v or len(v) > 80 or _DIGIT.search(v):
                raise ValueError(f"dataset {spec.id!r} {name} must be digit-free text of 1-80 chars (AUDIT Q-A3)")
        if not (isinstance(spec.source, tuple) and len(spec.source) == 2):
            raise ValueError(f"dataset {spec.id!r} needs a (vendor, data_class) source")
        if not spec.derived_from:
            raise ValueError(f"dataset {spec.id!r} must name the registry it is derived_from")
        if not callable(spec.fields) or not callable(spec.history):
            raise ValueError(f"dataset {spec.id!r} fields and history must be callables")
        if spec.grain != "card" and not isinstance(spec.known_after_close, bool):
            raise ValueError(f"dataset {spec.id!r} must declare known_after_close (True or False): when a session's "
                             "value is known (the knowability rail)")
        self._ds[spec.id] = spec

    def get(self, ds_id: str) -> Optional[DatasetSpec]:
        return self._ds.get(ds_id)

    def ids(self) -> list[str]:
        return sorted(self._ds)


_registry: Optional[CatalogRegistry] = None
_lock = threading.Lock()


def registry() -> CatalogRegistry:
    global _registry
    with _lock:
        if _registry is None:
            r = CatalogRegistry()
            for mod in DATASET_REGISTRARS:
                try:
                    m = importlib.import_module(mod)
                except ModuleNotFoundError as e:
                    if e.name != mod:
                        raise
                    continue
                reg = getattr(m, "register", None)
                if callable(reg):
                    reg(r)
            _registry = r
        return _registry


def _reset_for_test(registry_: Optional[CatalogRegistry] = None) -> None:
    global _registry
    with _lock:
        _registry = registry_


# ── licensing, arming ────────────────────────────────────────────────────────────────────────────────────────────

#: sources whose licensing rail is NOT provider_licensing_class: the econ registry's own per-series class
#: (econ/licensing.py). Only a series the registry classes GREEN (US federal work, public domain) maps to
#: ("econ", "public_domain"); everything else is ("econ", "unclassified") and stays U.
#: Two catalog-level words are not classes: a card INHERITS its kind's own licensing and arming, and the screener
#: snapshot is licensed PER FIELD (source_map.json). Neither is displayable as a dataset-level class.
_OWN_RAIL = {("econ", "public_domain"): "A", ("uct", "card"): "inherited", ("uct", "screener"): "per_field"}


def licensing_class(source: Optional[tuple]) -> str:
    from api.services import provider_licensing_class as plc
    if not source or len(source) != 2:
        return "U"
    key = (str(source[0]), str(source[1]))
    if key[0] in ("econ", "uct"):
        return _OWN_RAIL.get(key, "U")
    return plc.licensing_class_for(*key)


#: PROXIES (owner live test 2026-12-03): a series that STANDS IN for something a member names. Declared here, per
#: (dataset, key name, key value), so every answer that reads one discloses it (present.proxy_lines), whatever the
#: question's words. Member-facing only: never part of `describe` (the model-facing schema stays digit-free).
PROXIES: dict = {
    ("price.daily", "symbol", "SPY"): {"stands_for": "S&P 500", "what": "S&P 500 ETF"},
    ("price.daily", "symbol", "QQQ"): {"stands_for": "Nasdaq-100", "what": "Nasdaq-100 ETF"},
    ("price.daily", "symbol", "DIA"): {"stands_for": "Dow Jones Industrial Average", "what": "Dow Jones Industrial Average ETF"},
    ("price.daily", "symbol", "IWM"): {"stands_for": "Russell 2000", "what": "Russell 2000 ETF"},
    ("price.daily", "symbol", "MDY"): {"stands_for": "S&P MidCap 400", "what": "S&P MidCap 400 ETF"},
}


#: RESEARCH QUALITY (owner bar 2026-12-03, C:/w/pl-notes/RESEARCH-QUALITY-1207.md): the research reads OUTSIDE study.run
#: whose answer is about ONE symbol's own prices. When the gateway's UCT_AGENT_PROXY_NOTES=1, an ok read of one of these
#: kinds for a DECLARED proxy symbol carries `proxy` = proxy_sentence(..), and the panel shows it as its own line. study.run
#: is not here: its answer already says it (present.proxy_lines). bars.daily is not here: it also answers plain quotes and
#: ranges of a symbol the member named, where "stand-in" would claim a substitution nobody made.
PROXY_DISCLOSED_KINDS = ("history.eventStudy", "seasonality.stock")


def proxy_sentence(p: dict) -> str:
    """The ONE member sentence for a declared proxy (study answers and gateway reads say it in the same words)."""
    return f"Using {p['symbol']} ({p['what']}) as the {p['stands_for']} stand-in."


def proxy_of(ds: Any, key: Any) -> Optional[dict]:
    """The proxy declaration of one series reference ({stands_for, what, symbol}), or None."""
    if not isinstance(key, dict):
        return None
    for name, value in key.items():
        if name == "symbol":
            # the loader normalises a ticker ("spy" is studied as SPY), so the disclosure must too (probe Q09)
            from api.services.market_intel import price_reads
            value = price_reads.normalize_symbol(value)
        p = PROXIES.get((ds, name, value))
        if p is not None:
            return {**p, "symbol": value}
    return None


def displayable(source: Optional[tuple]) -> bool:
    """Member display needs class A or LA (design §6.2). An unregistered pair is U: not displayable."""
    return licensing_class(source) in DISPLAY_CLASSES


#: member display order: A is shown more freely than LA; anything else (U, R, unregistered) is not displayable
DISPLAY_RANK = {"A": 2, "LA": 1}


def display_rank(source: Optional[tuple]) -> int:
    """How freely a source may be SHOWN TO THE MEMBER (2 = A, 1 = LA, 0 = not displayable). THE study package's one
    reader of the licensing class (AUDIT, #3213): every other study module asks here, and the model-facing level is
    decided by `policy.AI_USE` alone, never by this class."""
    return DISPLAY_RANK.get(licensing_class(source), 0)


#: what an AI-processing row and the source's own row must both read for a source to be AUTHORIZED for a model
AI_AUTHORITY_CLASSES = frozenset({"A", "LA"})


def ai_authority(source: Optional[tuple]) -> bool:
    """Is this study source AUTHORIZED to go above `none` in `policy.AI_USE`? (ADR-005, amendment 2026-11-29.)

    Both must hold: (1) the vendor's own AI-processing row, `(vendor, "ai_processing")` in provider_licensing_class,
    reads A or LA (the owner's licensing Option 2 rows: Massive T-14, FMP T-44, Finnhub T-54; SEC EDGAR T-83, public
    domain); (2) the source's own row reads A or LA, so a data class the register holds back (FMP `transcripts`, T-43
    / ESC-11, R; AlphaVantage `commodities`, T-59 / ESC-15, R) is never authorized by its vendor's AI row. UCT's own
    and econ sources have no AI row yet, so they are not authorized. A RAIL-TIME check: tests/test_uct_agent_study_
    catalog.py fails when an AI_USE entry above `none` is not authorized. The door (policy.py) never calls it: the
    model-facing level is decided by `policy.AI_USE` alone."""
    from api.services import provider_licensing_class as plc
    if not source or len(source) != 2:
        return False
    vendor = str(source[0])
    if vendor in ("econ", "uct"):
        return False
    return (plc.licensing_class_for(vendor, "ai_processing") in AI_AUTHORITY_CLASSES
            and licensing_class(source) in AI_AUTHORITY_CLASSES)


def gate_open(token: str) -> bool:
    """One inherited gate. Reads the live env only (never PROD_KINDS). An unknown token is CLOSED."""
    from api.services.uct_agent.marketdata import gateway as gw
    if token.startswith("kind:"):
        name = token[5:]
        k = gw.registry().get(name)
        if k is None or not gw.kind_enabled(name):
            return False
        return gw.isolated_enabled(name) if k.model_isolated else True
    if token == "scan":
        return gw.scan_enabled()
    if token.startswith("flag:"):
        return os.environ.get(token[5:], "").strip() == "1"
    if token.startswith("envin:") and "=" in token:
        name, allowed = token[6:].split("=", 1)
        return os.environ.get(name, "").strip().lower() in {a for a in allowed.split("|") if a}
    if token.startswith("enveq:") and "=" in token:
        # the RAW value, exactly (no strip, no case-fold; unset = closed): for a dataset whose loader compares the raw env value
        # itself, so the catalog never lists as available what that loader then refuses (fundamental.pit, AUDIT 11-29)
        name, allowed = token[6:].split("=", 1)
        raw = os.environ.get(name)
        return raw is not None and raw in {a for a in allowed.split("|") if a}
    return False


def available(spec: DatasetSpec) -> bool:
    return all(gate_open(t) for t in spec.gate)


def listed_ids() -> list[str]:
    """The registered dataset ids named in UCT_AGENT_STUDY_DATASETS, in registry order. Fails closed: unset or empty
    lists NOTHING (it is an access control, not a filter), and a name that is not registered admits nothing."""
    raw = os.environ.get(DATASETS_ENV)
    if raw is None or not raw.strip():
        return []
    allow = {p.strip() for p in raw.split(",") if p.strip()}
    return [i for i in registry().ids() if i in allow]


def dataset_refusal(ds: Any, *, gates: bool = True) -> Optional[str]:
    """THE ONE study dataset access check (every study entry point that reads a dataset reaches it: plan.validate's
    per-step `access_refusal` for study.run, kinds._explain for study.explain, `resolve` for every spec lookup, describe
    through `listed_ids`). None when `ds` is a registered dataset LISTED in UCT_AGENT_STUDY_DATASETS (and, with
    `gates`, whose own gates are open); else the member-facing reason (the sentence a gated dataset gets, so an
    unlisted dataset reads exactly like an unarmed one). `gates=False` is the list alone: the steps whose datasets'
    gates are enforced elsewhere (the scan ops' own switch at precharge) are not given new arming requirements here."""
    spec = registry().get(ds) if isinstance(ds, str) else None
    if spec is None:
        return "unknown dataset"
    if ds not in listed_ids() or (gates and not available(spec)):
        return f"{spec.member_source_name} isn't available for studies right now"
    return None


def after_close_sources(ds_ids) -> list:
    """The member-facing names of the LISTED datasets among `ds_ids` whose sessions are published after the close, in
    order, once each (KNOWABILITY, 2026-12-05). [] when none is."""
    out = []
    for d in ds_ids or ():
        spec = resolve(d)
        if spec is not None and spec.known_after_close and spec.member_source_name not in out:
            out.append(spec.member_source_name)
    return out


def resolve(ds: Any) -> Optional[DatasetSpec]:
    """THE ONLY way study code outside this module turns a dataset id into its spec (and so its loader): the spec when
    the dataset is LISTED (`dataset_refusal(ds, gates=False)` is None), else None. Gates stay where they were checked
    (series.check_ref, read_periods, analogs). The rail (tests/test_uct_agent_study_dataset_acl.py) walks the source and
    fails on any other use of the catalog `registry()`."""
    return registry().get(ds) if dataset_refusal(ds, gates=False) is None else None


# ── describe (pre-projection: fields carry a private `_source`, which project_for_model turns into `model`) ──────

def _field_view(spec: DatasetSpec, f: FieldSpec) -> dict:
    src = f.source or spec.source
    out = {"key": f.key, "label": f.label, "type": f.type, "display": displayable(src), "_source": src}
    if f.unit:
        out["unit"] = f.unit
    if f.domain:
        out["domain"] = f.domain
    if f.enum:
        out["enum"] = list(f.enum)
    if f.params:
        out["params"] = list(f.params)
    if f.group:
        out["group"] = f.group
    if f.live:
        out["live"] = True
    if f.since_year is not None:
        out["since_year"] = int(f.since_year)
    return out


def _fields(spec: DatasetSpec) -> list:
    return list(spec.fields() or [])


def _matches(f: FieldSpec, needle: Optional[str]) -> bool:
    if not needle:
        return True
    n = needle.casefold()
    return n in f.key.casefold() or n in f.label.casefold()


def dataset_view(spec: DatasetSpec, match: Optional[str] = None) -> dict:
    h = spec.history() or {}
    view = {
        "id": spec.id, "family": spec.family, "title": spec.title, "grain": spec.grain,
        "keys": [dict(k, enum=list(k["enum"])) if "enum" in k else dict(k) for k in spec.keys],
        "alignment": spec.alignment, "cadence": spec.cadence,
        "freshness": {"md1": spec.freshness["md1"], "basis": spec.freshness["basis"]},
        "since_year": h.get("since_year"), "available": available(spec), "member_source": spec.member_source_name,
        "licensing": licensing_class(spec.source), "ops": sorted(spec.ops),
        "fields": [_field_view(spec, f) for f in _fields(spec) if _matches(f, match)],
    }
    if h.get("since_year_by_key"):
        view["since_year_by_key"] = dict(h["since_year_by_key"])
    if spec.member_only:
        view["member_only"] = True
    return view


def _size(obj: Any) -> int:
    return len(json.dumps(obj, separators=(",", ":"), ensure_ascii=False, default=str))


def _fit(out: dict) -> dict:
    """Cap at MAX_DESCRIBE_CHARS by dropping trailing fields (then trailing datasets). Never a count of what fell."""
    while _size(out) > MAX_DESCRIBE_CHARS:
        out["truncated"] = True
        ds = out.get("datasets") or []
        with_fields = [d for d in ds if d.get("fields")]
        if with_fields:
            with_fields[-1]["fields"].pop()
        elif ds:
            ds.pop()
        else:
            break
    return out


def check_request(params: Any) -> Optional[str]:
    """Shape and bounds of a describe request (pure). None when well formed, else the member-facing reason."""
    if not isinstance(params, dict):
        return "the request must be an object"
    extra = set(params) - {"ids", "match"}
    if extra:
        return "describe takes only ids and match"
    ids = params.get("ids")
    if ids is not None:
        if not isinstance(ids, list) or not ids or len(ids) > MAX_IDS or not all(isinstance(i, str) and 0 < len(i) <= 40 for i in ids):
            return "ids must be a list of one to three dataset ids"
    m = params.get("match")
    if m is not None and (not isinstance(m, str) or not _MATCH_OK.match(m)):
        return "match must be a short word (letters, digits, spaces)"
    return None


def describe(ids: Optional[list] = None, match: Optional[str] = None) -> dict:
    """The schema for up to three datasets (fields narrowed by a case-folded substring `match` on key and label:
    a list filter, never an interpreter), or with no ids the dataset list. Pure; no values; capped."""
    listed = listed_ids()
    reg = registry()
    if not ids:
        return _fit({"datasets": [{"id": i, "grain": reg.get(i).grain, "title": reg.get(i).title,
                                   "available": available(reg.get(i))} for i in listed]})
    unknown = [i for i in ids if i not in listed or dataset_refusal(i, gates=False)]   # the one check (list only)
    if unknown:
        return {"refusal": "unknown dataset", "nearest": difflib.get_close_matches(unknown[0], listed, n=3, cutoff=0.5)}
    return _fit({"datasets": [dataset_view(reg.get(i), match) for i in ids]})


# ── the compact index (Tier 0, design §1.4): digit-free apart from the sources' own keys ─────────────────────────

INDEX_HEADER = "UCT datasets (schema only; describe a dataset for its fields)"
_INDEX_KEYS_SHOWN = 6


def index_text() -> str:
    """One line per queryable dataset; cards one line per kind family. No availability (that is env, not schema),
    so the text is a pure function of the registry and its sha256 is pinned (tests) for AUDIT to see each diff."""
    reg = registry()
    lines = [INDEX_HEADER]
    cards: dict[str, list] = {}
    for i in reg.ids():
        s = reg.get(i)
        if s.grain == "card":
            fam, _, rest = i[len("card:"):].partition(".")
            cards.setdefault(fam, []).append(rest or fam)
            continue
        keys = " ".join(k["name"] + ("{" + ",".join(k["enum"]) + "}" if "enum" in k and len(k["enum"]) <= 4 else "")
                        for k in s.keys)
        fkeys = [f.key for f in _fields(s)]
        shown = ", ".join(fkeys[:_INDEX_KEYS_SHOWN]) + (", …" if len(fkeys) > _INDEX_KEYS_SHOWN else "")
        lines.append(f"{i} · {s.grain} · keys {keys} · {shown or 'no fields yet'} · {s.freshness['basis']} · "
                     f"ops {' '.join(sorted(s.ops))}")
    for fam in sorted(cards):
        lines.append(f"cards {fam}: {', '.join(sorted(cards[fam]))}")
    return "\n".join(lines)


# ── coverage against the inventory (reporting) ───────────────────────────────────────────────────────────────────

def coverage(inventory_rows: list) -> dict:
    """Which inventory rows the catalog reaches: as a queryable dataset, as a card only, or not at all."""
    reg = registry()
    ds_rows: set = set()
    card_kinds: set = set()
    for i in reg.ids():
        s = reg.get(i)
        if s.grain == "card":
            card_kinds.add(i[len("card:"):])
        else:
            ds_rows.update(s.inventory_rows)
    queryable, card_only, uncovered = [], [], []
    for r in inventory_rows:
        if r["row"] in ds_rows:
            queryable.append(r["row"])
        elif set(r.get("kinds") or ()) & card_kinds:
            card_only.append(r["row"])
        else:
            uncovered.append(r["row"])
    return {"total": len(inventory_rows), "queryable": queryable, "card_only": card_only, "uncovered": uncovered}


def field_counts() -> dict:
    reg = registry()
    return {i: len(_fields(reg.get(i))) for i in reg.ids() if reg.get(i).grain != "card"}


def _index_line_id(line: str) -> str:
    if line == INDEX_HEADER:
        return "(header)"
    if line.startswith("cards "):
        return "card:" + line[len("cards "):].split(":", 1)[0]
    return line.split(" · ", 1)[0]


def index_drift(pinned: str) -> list:
    """[(index line id, the registry it is derived from)] for every line that differs from the pinned text."""
    reg = registry()
    now = index_text().split("\n")
    old = pinned.rstrip("\n").split("\n")
    ids = sorted({_index_line_id(x) for x in set(now) ^ set(old)})
    cards = next((reg.get(i).derived_from for i in reg.ids() if reg.get(i).grain == "card"), "the gateway kinds")
    out = []
    for i in ids:
        if i == "(header)":
            out.append((i, "api.services.uct_agent.study.catalog (the index format)"))
        elif i.startswith("card:"):
            out.append((i, cards))
        else:
            s = reg.get(i)
            out.append((i, s.derived_from if s else "a dataset that is no longer registered (DATASET_REGISTRARS)"))
    return out


WRITE_INDEX_CMD = "python -m api.services.uct_agent.study.catalog --write-index"


def index_drift_message(pinned: str) -> str:
    drift = index_drift(pinned)
    lines = [f"  {i}: derived from {src}" for i, src in drift] or ["  (whitespace or line order only)"]
    return ("The study catalog index drifted from tests/fixtures/study_catalog_index.txt:\n" + "\n".join(lines)
            + f"\nReview the change (it is what the planner will read), then run from the repo root:\n  {WRITE_INDEX_CMD}")


#: the pinned index text (tests compare it byte for byte, so AUDIT sees every index diff in the PR)
INDEX_PIN = "tests/fixtures/study_catalog_index.txt"

if __name__ == "__main__":      # python -m api.services.uct_agent.study.catalog --write-index
    import sys
    from pathlib import Path
    if "--write-index" in sys.argv:
        p = Path(__file__).resolve().parents[4] / INDEX_PIN
        p.write_text(index_text() + "\n", encoding="utf-8", newline="\n")
        print(f"wrote {INDEX_PIN}")
    else:
        print(index_text())
