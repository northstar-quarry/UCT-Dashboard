# UCT Agent data access and research: design (2026-11-28)

**Status:** DESIGN ONLY, for AUDIT review before any code. Nothing is committed. No product code exists.
**Code read at:** `origin/master` 3b60a798e0 (detached worktree `C:/w/pl-datadesign`). `api/services/uct_agent`, `api/services/market_intel`, `api/services/screener`, `app/src/agent` and `docs/agent` are unchanged since c6eece4d5d, so every line number in the inventory and the arch notes still holds.
**Implements against:** `C:/w/M1-DESIGN-2026-11-28.md` sha256 `8d6bdc06eeaff91f2f7a43b0f9c9de1143c2fa2c8d85ae9a5dc0c92e7bf9970b`, signed in `C:/UCT_Migration/uct-audit-checkpoint-2026-11-06/M1-design-signature-2026-11-28.md` ("data types frozen, with the provider, operators and store owned by the data worker").
**Inputs:** `C:/w/DATA-INVENTORY-2026-11-28.md` (162 datasets; cited as "inv row N") and `C:/w/DATA-ACCESS-ARCH-NOTES-2026-11-28.md` ("arch §N").
**Owner authorization (11-28):** comprehensive read-only access to authorized market data; a centralized catalog and query layer; deterministic analysis; freshness labels with no silent stale substitution; licensing, permissions and admin-only preserved.

No market value appears in this document. Values in templates are `{placeholders}`. The thresholds are the members' own example words.

---

## 0. Decisions

### 0.1 Design decisions

| # | Decision |
|---|---|
| DR-1 | **The model plans; code answers.** The model emits one `study.run` op. Its args are a typed plan: a DAG of nodes naming datasets, fields, conditions, windows, operators and the presentation. The server executes it deterministically. The member gets the answer table(s) and a templated summary, headed by source, date range and freshness. **The model sees no value, no count and no result date.** It gets the v1 empty reply (`DATA_READ_ACTIONS`) or v2 `ISOLATED_NOTE`, and later turns replay a value-free request note. The beta examples need **no ADR-005 relaxation**. |
| DR-2 | **It works on planner v1**, the production default, in **one model call.** There is no tool loop and no read-back round. A plan is a static DAG with node references (`"$n4"`), so nothing in it depends on the model seeing a result. Planner v2 adds an on-demand `catalog__describe` tool (schema only). |
| DR-3 | **One catalog, derived, not hand-written.** Datasets are registered through `DATASET_REGISTRARS`, the same pattern as gateway `REGISTRARS`. Each `DatasetSpec` points at functions that already describe its fields (breadth_metrics, `field_catalog`, series_adapters, the econ registry, the market_indicators registry). Licensing comes from `provider_licensing_class`. **A new dataset is one `register(...)` call.** The index and the describe output are generated. No prompt is hand-edited and no model change is made. |
| DR-4 | **Two new gateway kinds in a new registrar module**, `api/services/uct_agent/study/kinds.py`, added to `REGISTRARS` (one line in `gateway.py`). `catalog.describe` is schema only and **not** isolated. `study.run` has `model_isolated=True` and is served for purpose `answer` only. The `catalog.` and `study.` prefixes are unused today. Nothing is added to `marketdata/kinds.py`. |
| DR-5 | **Server-side execution with a server result store.** Every row stays on the server (memory only, 10-minute TTL). The browser receives only the display page and puts it in M1's `ResultStore`. Tickers move between steps **by handle reference** (`from: {study: "$n5"}`), never typed by the model. |
| DR-6 | **Reuse the engines; write only what is missing.** Reused: `series_adapters`, `breadth_reads.sealed_series`, `price_reads`, `event_study.run` (with its per-event rows kept for the member), the screener (`query.run_scan` / `preview_count` / `coverage_for`, `refine.compose`, `grammar.compile_text` / `explain` / `tokenize`), `breadth_analogues` and its held reader, `breadth_current`, `session_calendar`, and the Wilson interval in `knowledge/stats.py`. New: a condition evaluator with OR / NOT / cooldown, using event_study's alignment rules; forward change over any series; value-at-dates and compare; null-aware rank / filter / top; a joiner; an expression evaluator; a generic analog search; fixed templates. |
| DR-7 | **Freshness on every handle.** Each handle carries the MD-1 freshness class plus a `basis`: `live`, `delayed`, `intraday`, `provisional`, `final` or `historical`. Every answer says what "today" resolved to **per dataset**. When a source cannot give the basis asked for, the answer says so. Nothing is substituted: not another dataset, not another universe, not another basis, and no forward fill beyond a series' declared staleness. |
| DR-8 | **Per-step budgets inside one admission.** One `study.run` is one gateway read. Inside it: at most 12 nodes, 8 dataset loads and 2 scan executions; 0 provider calls; a 2.5 s limit per node and a 6 s deadline overall. The per-turn "1 scan" rule becomes a per-plan scan budget, charged to the gateway's turn counter through one new gateway function (§3.6). |
| DR-9 | **Licensing per source and per field.** Member display requires class A or LA in `provider_licensing_class` (plus era rules, e.g. pre-2003 yfinance bars are X). Model visibility comes from a **new `ai_use` policy table** keyed by the same `(vendor, data_class)` plus UCT-derived family keys. **Every entry is `none` today.** One function, `policy.project_for_model`, is the only door to anything model-facing. Changing one entry is the per-source switch (§K.2). |
| DR-10 | **Admin-only, twice.** The route door (`require_admin_dark`) applies, plus `UCT_AGENT_STUDY=1`, which is honoured only for `role == 'admin'` (with an optional `UCT_AGENT_STUDY_USERS` allowlist) **whatever `UCT_AGENT_MEMBERS_ENABLED` says**. This mirrors M1 S10. Each dataset also **inherits the arming of the kind or flag whose store it reads**. For example, the analogs dataset is off while `market.analogs` is off. |
| DR-11 | **Value-free logs and ledger.** Server logs carry node op names, status codes, refusal codes and milliseconds. They carry no row counts, no result dates and no values. The browser ledger carries M1's closed schema (counts, ids, offsets). |
| DR-12 | **Scanning.** Name lookup on the server; explain without running; compose onto the saved spec; null-aware exclusions; internal paging, so ranking never happens on a 50-row truncation; NL create and edit through the grammar compiler, a confirm card and an optimistic PUT. The RS field is **not** resolved here (owner decision O-2). |
| DR-13 | **M1 fit.** The design fits M1's frozen types with **eight additive changes** to `ledger/types.js` (§5.3). None of them changes behaviour when the ledger is off. |
| DR-14 | **Coordination.** The integrator keeps the Terminal panel kinds (`kinds.py`, `terminalDataWave*.js`, `turn.LOCAL_ONLY_ACTIONS`). The study worker owns `study/` and the dataset registrations. Series-shaped stores that the panels also read (inv rows 69, 75, 76) become **datasets** owned by the study worker. The panels stay with the integrator. |

### 0.2 Owner decisions needed (details in §10)

| # | Decision | Needed for |
|---|---|---|
| O-1 | Arm `catalog.describe` and `study.run` for admin (per kind, D9), plus `UCT_AGENT_STUDY` | Any end-to-end run |
| O-2 | **RS for "rank by relative strength"** in member-only results: `rs_rating_ibd` (today's F-16 hole), `rs_rank` for member display only, or a public alternative only. Also whether to close the hole in `screen.run` | Example 2 |
| O-3 | Which sources, if any, to clear for model reasoning, and at which tier (`shape` or `values`). Needs a new ADR plus licensing-register rows | Post-beta |
| O-4 | Which freshness labels members see: the five, plus "provisional close" shown as its own label | Beta copy |
| O-5 | Whether pre-2003 price history (yfinance graft, T-71 X) is excluded from research (proposed default) | Event history depth |
| O-6 | The default breadth universe when none is named (proposed: US, stated in the header). Whether the UCT-universe Monitor rows (inv rows 57, 64) become a dataset | Example 1 copy |
| O-7 | **Worker capacity.** M1 uses all 3 box slots. Mid-December for both examples needs 3 dedicated data workers (§9) | Schedule |
| O-8 | Whether the off wave 13/14 stores (analogs, period change, econ) stay off. Their datasets inherit that decision | S7, S10 |
| O-9 | Whether the Agent may **overwrite a saved screen's criteria** (behind a confirm card and Undo). Today that is not offered, and the server keeps no revision | S8 |
| O-10 | Whether study stays admin-only through the Jan 1 beta | Rollout |

---

## K. The isolation constraint: model-blind now, a per-source switch later

### K.1 What the model sees, per layer (beta: every source `none`)

| Thing | Model sees |
|---|---|
| Catalog index and `catalog.describe` | Dataset ids, field keys, labels, units, types, enums, operators, history start **year**, cadence text and availability (`available` or `not available`). **Never a value.** History start dates and latest-finalized dates are metadata (the `breadth_reads.latest_finalized` precedent, arch §4). |
| Its own plan | Everything it wrote, including the member's thresholds and windows |
| `study.run` outcome, same turn | v1: nothing (empty reply, the card leads). v2: `ISOLATED_NOTE` only. No counts, no dates. |
| Later turns | `LOCAL_RESULT_NOTE` plus `study.request_note(plan)`, which is rebuilt only from the validated plan (the `event_study.request_note` pattern) |
| Workspace receipts that follow (`widget.addCharts`) | The receipt as today, which names the opened tickers (see Q-A1) |
| Session memory | The tickers of a `tickerList` handle, in order, so "open the third one" works (ADR-005 L7: tickers, never values) |

### K.2 The per-source policy switch

`study/policy.py` holds one table, `AI_USE: dict[(vendor, data_class) | ("uct", family), Level]`, with `Level ∈ {none, shape, values}`. Each entry carries a `register_row` and an ADR reference, the same shape as `LicensingClassEntry`.

- A field's level is the minimum of its source entry and any field override. A handle's level is the minimum over every field, row filter and sort key that shaped it. A ranking by an isolated field taints the ranked list.
- `project_for_model(handle, level)` is the only function that builds model-facing text for a study result. `turn_v2.step_result_text` and `turn.outcome_for_model` call it for `study.run` (S9). At `none` it returns exactly today's `ISOLATED_NOTE` / `LOCAL_RESULT_NOTE`, byte-identical, and that is pinned by test.
- The kind stays `model_isolated=True` while any of its datasets is at `none`. A study whose every input is at `shape` or above is served for purpose `research` only after the new ADR is approved. Until then the gateway refuses it, as today.

**What each tier unlocks, with no rewrite:**

| Tier | The model additionally gets | What becomes possible |
|---|---|---|
| `none` (beta) | nothing | Everything in §2 and §3, answered by code and templates |
| `shape` | row counts, column names, result **dates**, ordinal positions, status words ("premise met", "fewer than requested"), coverage gaps | Follow-ups that refer to results ("what happened after the second one?", "widen it to ten"); plans that branch on a count; the model's reply can say "five events found" in its own words |
| `values` | the display page (at most 2,000 chars, at most 50 rows), formatted with units | Free-form interpretation: "is this worse than 2020?", explaining a comparison, choosing which results matter, narrative summaries, ranking by a judgment no field holds |

**Candidate order for clearing** (an owner decision, not a recommendation to clear any):
1. Public-domain A rows: CFTC COT T-82/T-105, Treasury T-95, SEC-derived counts T-83/T-96.
2. UCT-derived breadth (T-11 display is LA; AI use is T-14).
3. Massive prices (T-14).
4. FMP (T-44 U: no AI clause).

Each step needs the ADR that ADR-005 §Gates 3 requires, plus its register row.

### K.3 What the model-blind approach cannot do (honest list)

- **No free-form interpretation.** "Is this bullish?", "why did breadth fall?" and "which of these looks most like now?" get only what a template can state: levels, differences, directions, ranks, counts, percentiles and sample-size notes.
- **No result-dependent planning** unless the branch is a code rule declared in the plan (`on_empty`, `min_events` with automatic widening, `select: nearest`). The model cannot look at a result and decide what to compute next.
- **No conversational reference to values or counts.** The model cannot say "three, not five", and a follow-up like "was the 2020 one the worst?" must be re-planned as a new computation.
- **No self-correction from results.** If the model picks a wrong field, it cannot notice from the output. The validator catches only structural errors. Semantic errors (for example, breadth measure X where the member meant Y) show up on the member's card, which always states the measures used.
- **Mechanical summaries.** Templates are fixed and AUDIT-signed. They read plainly and cannot adapt their tone or emphasis.
- **Premise checks only where code can define them.** "When SPY was down 5%" is checkable. "When everyone was panicking" is not, and is refused with the available measures listed.

---

## 1. The dataset catalog

### 1.1 Registry shape (`api/services/uct_agent/study/catalog.py`)

```python
@dataclass(frozen=True)
class FieldSpec:
    key: str                  # the source's own key (metric id, screener filter key, series indicator)
    label: str                # from the source registry, never written here
    type: str                 # number | percent | count | ratio | date | enum | bool
    unit: str | None          # from the source (breadth_metrics unit, field_catalog unit, econ units)
    domain: str | None        # pct | signed | nonneg | ratio | any (breadth_metrics / series_adapters domains)
    source: tuple[str, str] | None = None   # (vendor, data_class) override of the dataset's source
    hidden: bool = False      # scan/hidden.py hidden keys: never listed, never readable
    enum: tuple | None = None

@dataclass(frozen=True)
class DatasetSpec:
    id: str                   # "breadth.daily", "price.daily", "screener.snapshot" …
    family: str               # one of the inventory's 13 families
    title: str                # value-free, at most 80 chars
    grain: str                # series | panel | table | events | card
    keys: tuple               # ({"name": "universe", "enum": (...)}, ) | ({"name": "symbol", "type": "ticker"}, )
    fields: Callable[[], list[FieldSpec]]   # DERIVED: calls the source's own describe function
    alignment: str            # session | as_of   (series_adapters semantics)
    history: Callable[[dict], dict]          # value-free coverage {first, last, eras:[{from,to,licence}]}, from availability metadata
    cadence: str              # human text, e.g. "end of day; finalized the evening after each session"
    freshness: dict           # {"md1": "periodic", "basis": <rule id>, "watermark": <callable>, "max_staleness_sessions": n}
    source: tuple[str, str]   # (vendor, data_class) → provider_licensing_class + policy.AI_USE
    member_source_name: str   # the product-facing source string the member already sees (e.g. "UCT breadth"); T-46 attribution kept
    gate: tuple[str, ...]     # inherited arming: "kind:market.analogs", "flag:AGENT_BREADTH_CURRENT", "env:ECON_SERVING_SOURCE"
    loader: str               # dotted path; read-only, held-only, no provider call (conformance-tested)
    ops: frozenset            # the operators that accept it
    limits: dict              # {"max_keys": 4, "max_sessions": 4700, …}
```

- `grain`:
  - **series**: one value per session per key;
  - **panel**: per symbol per session, e.g. bars and technicals;
  - **table**: rows with no time axis beyond `as_of`, e.g. the screener snapshot;
  - **events**: dated records;
  - **card**: an existing gateway kind, listed for discovery and **display only**, run by its own capability.
- **Registration.** `DATASET_REGISTRARS = ("api.services.uct_agent.study.datasets.breadth", ".price", ".screener", …)` is loaded once, exactly like `gateway.registry()`. A missing module registers nothing. A duplicate id raises.

### 1.2 Where each dataset's description comes from (nothing hand-listed except one mapping)

| Dataset id | Grain | Derived from | Source → licensing | Inherits arming |
|---|---|---|---|---|
| `breadth.daily` (US / NYSE / Nasdaq) | series | `breadth_reads.SLICE1_UNIVERSES`, `SLICE1_METRICS`, `breadth_metrics.get()` (name, unit, domain), `METRIC_GUIDE`; coverage `breadth_reads._coverage` | (massive, derived_analytics) T-11 LA; AI T-14 → `none` | the `/api/agent/breadth` door + `UCT_AGENT_STUDY` |
| `breadth.current` | series (one point) | the existing kind `breadth.current` and `breadth_current` statuses | same | `kind:breadth.current`, `flag:AGENT_BREADTH_CURRENT` |
| `price.daily` | panel | `price_reads.daily_closes` / `daily_open_close`; derived fields = `series_adapters._TECH` (rsi, pct_from_sma, bb_pct_b, macd_hist, gap_pct, pct_from_high, **day_pct**) | (massive, bars) LA; era before 2003-09-10 = yfinance X (O-5); AI T-14 → `none` | `kind:bars.daily` |
| `screener.snapshot` | table | `filters.field_catalog()` minus `scan.hidden` keys minus `agent_omit`; `live_field_keys()` marks the intraday-overlay fields | **one AUDIT-signed map** `category → (vendor, data_class)` (16 categories; the most restrictive source per category, with field overrides). Proposal to the Screener workstream: a `source` tag on `FILTERS`, after which the map is derived and deleted | `kind:screen.run` + `UCT_AGENT_SCAN` |
| `earnings.dates` | events (beta: the snapshot fields `next_earnings_date`, `earnings_session`) | `field_catalog` events category | (fmp, earnings) LA; AI T-44 → `none` | `kind:screen.run` |
| `cot.positioning` | series, `as_of` | `series_adapters` cot + `market_indicators.registry` COT markets | (cftc, cot) A; AI `none` until O-3 | `kind:cot.positioning` |
| `econ.series` | series, `as_of`, PIT | `research_catalog()["econ"]` over `econ/registry/series.json` + `publish.servable` | `econ/licensing.py` per series | `kind:econ.latest` (off, O-8) + `env:ECON_SERVING_SOURCE` |
| `fundamental.pit`, `market_cap.pit` | series | `series_adapters` | SEC A | dark flags (listed as not available) |
| `analogs.breadth` (preset) | table | `breadth_analogues.ANALOGUE_METRICS` + `breadth_analogues_held` | UCT Monitor (inv row 57) | `kind:market.analogs` (off, O-8) |
| `indicators.market`, `vol.cboe`, `sentiment.history` (S10) | series | `market_indicators/registry.py` SERIES (families breadth, mcclellan, sentiment, volatility, positioning) | per registry source; (unregistered, sentiment) LA | per registry status (`published` only) |
| every gateway kind (cards) | card | `gateway.describe()` (its first production caller) | the kind's own | the kind's own arming |

Saved screens, watchlists, journals and other auth.db tables are **not datasets** (§6.3).

### 1.3 Model visibility per field

`describe` returns, per field: `key`, `label`, `type`, `unit`, `domain`, `enum`, `display: true|false` (licence A/LA and era allowed) and `model: none|shape|values` (from `policy.AI_USE`). Hidden fields are absent, and a plan naming one is refused with the existing F-16 sentence (`refine.refusal_for`). Schema is not a value. The screener catalog hint already gives the model these fields today.

### 1.4 Discovery without the catalog in context

**Tier 0: the compact index.** It is generated by `catalog.index_text()` and kept under about 1,200 tokens. It sits in the `study.run` capability hint, which is sent only when routing selects that capability (inside the 60-capability cap). It has one line per queryable dataset, for example:

```
breadth.daily · series · keys universe{us,nyse,nasdaq} · 26 measures (pct_above_Nsma, new_52w_*, net_new_high_low, adv_decline, …) · since 2008 · final, D+1 evening · ops read find values_at compare forward stats similar
price.daily · panel · key symbol · close, open, day_pct, gap_pct, rsi(n), pct_from_sma(n), pct_from_high(n), bb_pct_b(n), macd_hist · since 2003-09 · final, completed sessions · ops read find values_at compare forward stats event_study
screener.snapshot · table · ~200 fields in 13 categories (describe for keys) · latest snapshot only · final nightly + intraday overlay · ops scan rank filter exclude top metric
```

Cards appear as one line per family ("options: 9 panels; describe options for names"). The index also carries the plan grammar summary and the six node-reference rules.

**Tier 1: describe, schema only.** `catalog.describe {ids: [≤3], match?: "<words>"}` returns the field schema for those datasets, optionally narrowed by a case-folded substring match on key and label (not a phrase reader: it filters a list, it never interprets). It is capped at 2,000 chars, `MAX_RESULT_CHARS`.
- **v2:** a server-executed tool `catalog__describe`, dispatched in `_prepare` like `research__web`, but free (no metering beyond tokens) and **not** blocking later changes. It is not isolated: its output is a pure function of the registry, which is the conformance test.
- **v1:** there is no in-turn describe. If a plan names an unknown field, the validator refuses it value-free with the nearest keys (difflib, the `grammar.py` pattern). The default is a clarify card to the member that lists the nearest available measures. An optional one-call repair (`UCT_AGENT_STUDY_REPAIR=1`, default off, metered under the $0.25 cap) re-asks the model with the refusal text only.

### 1.5 Adding a dataset

1. Write `study/datasets/<family>.py` with `register(reg)` calling `reg.register(DatasetSpec(...))`. Its `fields` and `history` point at the source's existing describe and availability functions. Its `loader` is a held-only reader.
2. Add the module to `DATASET_REGISTRARS`.
3. The **conformance suite runs every registered dataset automatically**:
   - `describe` with every loader patched to raise must succeed, which proves describe reads no data;
   - the loader runs with the network blocked (0 provider calls, held-only);
   - the freshness rule and watermark exist;
   - a licensing row exists, else `display: false`;
   - the gates resolve to known kinds and flags;
   - no field duplicates a hidden key.
4. The index regenerates. Its sha256 is pinned in a fixture, so AUDIT sees the index diff in the PR. No prompt text, schema or model setting is edited by hand.

---

## 2. The query and compute layer

### 2.1 The plan (wire format, `study.run` params)

```jsonc
{
  "v": 1,
  "nodes": [ { "id": "n1", "op": "<operator>", "in": { "<name>": "<$nodeRef | seriesRef>" }, "args": { … } } ],
  "show":  { "tables": ["$n3", "$n7"], "summary": "<template id>" }
}
```

- **seriesRef:** `{ "ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma" }`, or `{ "ds": "price.daily", "key": {"symbol": "SPY"}, "field": "day_pct" }` with `params: {"n": 50}` where a field takes a period.
- **Dates are never computed by the model.** Relative tokens are resolved by code on the NYSE calendar (`session_calendar`):
  - `today`: per dataset, its latest basis-eligible session (§4);
  - `-1M`, `-3W`, `-10S`: calendar months, weeks or sessions back from `today`, snapped to the session on or before;
  - `{ "around": "-1M", "tol": "7S" }`: a window of that many sessions either side;
  - absolute `YYYY-MM-DD`, also snapped.
- **Validation** (pure, before admission, so it spends nothing):
  - node ids are unique; references are acyclic and point to earlier nodes; input types match;
  - datasets are armed and fields are displayable;
  - no field is hidden;
  - limits: ≤12 nodes, ≤8 distinct dataset loads, ≤2 scan nodes, ≤4 keys per read, ≤6 condition leaves, depth ≤3, ≤6 horizons, plan ≤8 KB;
  - the template id is known and its required inputs are present.
- `study.request_note(plan)` is the value-free one-line note used for history replay. It is rebuilt from the validated plan only.

### 2.2 Result handles

A handle is `rs:<turn_id>:<node_id>` (M1's `rs:<row>:<step>` format; the row id is the turn id). Its types are M1's: `series`, `table`, `tickerList`, `scalar`, plus `events` (see IC-2).

The server store, `study/store.py`, is a per-process LRU. It is keyed `(user_id, turn_id, node_id)`, kept 10 minutes, capped at 32 MB, held **in memory only, never written or logged**, and cleared on process restart. The envelope carries for each node:

```
{id, op, status, outcome, cause, handle: {type, ref, columns:[{key,type,unit}], rowCount, page:{rows, of}},
 verification: {source, as_of, basis, today: {dataset: session}, range, coverage, notes[]}}
```

It also carries `answer: {header, text, tables}` for the member.

### 2.3 Operators

All operators are deterministic. None calls a model or the network.

| Op | Inputs → output | Arguments | Bounds (cost / latency) | Row cap (internal / shown) |
|---|---|---|---|---|
| `read` (data-provider step) | seriesRef ×≤4 → `series`, or a table query → `table` | `window {from,to}`, `want: final\|current\|any` | one cached load each; series cache-first (`build_breadth_bars`, bars_sqlite); ≤400 ms warm, ≤2.5 s cold | 4,700 sessions / 60 |
| `find` (occurrences) | condition over ≤4 series → `events` (`date, run_len, values…`) | `cond` (§2.4), `window`, `episodes: first\|all`, `cooldown: "NS"`, `last: N≤60`, `first: N`, `select: nearest(<date>)`, `on_empty: anchor\|stop` | O(sessions × leaves); ≤150 ms over 20 y | all / 60 |
| `values_at` | series × (`events` \| dates) → `table` | `snap: on_or_before`, `max_gap: "3S"` (never more than the series' `max_staleness`) | O(dates) | 60 / 60 |
| `compare` | series × {`today`, date \| window} → `table` (`field, now, then, change, change_pct, now_pctile?`) | `then: <date\|$ref>`, `window_stat: mean\|median\|last`, `pctile: bool` (percentile of now within the history) | O(fields) | 4 fields × 2 |
| `forward` / `backward` | series (price or any) × `events` → `table` (one row per event and horizon) | `horizons: [{sessions}\|{days}\|{months}]≤6`, `entry: event_close\|next_close`, `kind: return\|change\|level`, `baseline: bool` | uses event_study's definitions (exit/entry − 1, incomplete and missing windows excluded **and counted**, no interpolation); `days` = the first session on or after entry + N calendar days (the `months` rule); ≤300 ms | 60 / 60 |
| `stats` | `table` column or `series` window → `table` | `n, mean, median, min, max, stdev, pct_positive, p10/p90`, Wilson interval on rates (`knowledge/stats.py`), `small_sample` flag at n < 10 (event_study's `SMALL_SAMPLE`) | O(n) | 1 row per group |
| `rank` | `table` → `table` (+ `rank` column) | `by: field\|metric`, `dir`, `nulls: last\|first\|drop`, `rankable_min: 0.8` (refused as "not a ranking" when more than 20% of the key is null; the `compose.js:232` rule generalised) | O(n log n) | 2,000 / 50 |
| `filter` / `exclude` | `table` → `table` | `where` (the condition grammar over columns), `unknown: keep\|drop\|only` (exclusion default **keep, and count**; inclusion default drop, and count) | O(n) | 2,000 / 50 |
| `top` | `table` → `tickerList` | `n ≤ 12` for charts, ≤1,000 for watchlists (the consumers' own caps) | O(n) | n |
| `join` | 2–4 `table` / `events` on `date` or `symbol` → `table` | `how: left` (the left side is the spine; missing cells stay empty and are counted, never filled) | O(n) | 60 / 60 |
| `metric` (custom) | `table` or `series` → adds a column | `expr` (§2.5), `name` (≤40 chars) | ≤20 AST nodes, depth ≤8 | — |
| `similar` (analogs) | features (≤16 series) × reference date → `table` (`date, distance, fwd…`) | `ref: today\|date`, `top_n ≤10`, `min_gap: "10S"`, `lookback`, `weights?`; preset `analogs.breadth` = `breadth_analogues` weights, served **held-only** for ref `today` (parity-tested against `breadth_analogues_held`) | z-scored weighted Euclidean (the `breadth_analogues._normalized_distance` definition); ≤500 ms over 4,700 sessions | 10 / 10 |
| `event_study` | condition + outcome symbol → `table` (per event) + `table` (per horizon) + baseline | exactly `event_study.validate`'s request (ops below / above / cross_*, `{all:[2–3]}`, sessions / months, episodes, `last`, `non_overlapping`) with `allowed_kinds` from the catalog | `event_study.run`, its own 5 s deadline, `price_through` = the latest settled session; **its `events` list is kept for the member** (the Agent envelope dropped it, inv §15(a)) | 60 / 60 |
| `scan.*` | §3 | | | |
| `present` | handles → member answer | `summary: <template id>` | pure | — |

**Caching.**
- **Series cache:** keyed `(dataset, key, field, params, watermark)`, LRU of 64 entries. It is invalidated by the watermark moving, never by time alone.
- **Plan cache:** keyed `(sha256(canonical plan), every input watermark, user_id when a scan node reads the member's saved screen)`, 10-minute TTL. It is what makes the re-run at apply (§3.5) cheap.
- Both are in memory only.

**Deadlines.** At 2.5 s a node is `unavailable/warming`, its dependents are `refused/dependency`, and what is done is still shown (the `event_study.run` pattern). The whole plan stops at 6 s. Two worker threads (the `mi-event-study` pool size); a third concurrent study is refused as busy, never queued.

**Determinism.** The same plan with the same watermarks gives the same rows. `sha256(rows)` is the handle's `digest`, which the browser ledger keeps as `rowsMatchHandle` evidence.

### 2.4 The condition language (`find`, `filter`, `exclude`)

```
cond  := {"all": [cond…]} | {"any": [cond…]} | {"not": cond} | leaf
leaf  := {"s": seriesRef | column, "op": lt|lte|gt|gte|eq|between|cross_above|cross_below|within|unknown,
          "v": number | [lo, hi] | seriesRef | dateWindow, "transform"?: level | change | pct_change(n) | zscore(n)}
```

- **Alignment:** event_study's `_align` rules. Session series are dated by session. `as_of` series step forward from their publication date, with no look-ahead, and become a gap past `max_staleness_days`. A crossing needs both sessions known. An unknown session never qualifies and ends a run.
  - **One source of truth:** `study/conditions.py` imports `event_study._align` through a one-line public alias added to `event_study.py` (`align = _align`; MI's file, additive). It is not copied.
- **AND / OR across datasets** align on the NYSE calendar. The study span is where every series is known, and the answer says so (event_study's note).
- **Episodes:** `first` keeps the first session of each qualifying run; `all` keeps every session. `cooldown: "NS"` drops an event within N sessions after the previous kept event, so consecutive −5% days in one selloff count once. `last` and `first` select by **date only**, never by outcome (`event_study.MAX_LAST`'s rule).
- `lte` / `gte` exist here (`breadth_events` has `at_or_below`). `event_study` keeps its strict ops. A plan that sends `lte` to an `event_study` node is refused with "use find + forward".

### 2.5 Custom metrics (no code execution)

- **Tokens:** `screener.grammar.tokenize` (fields, numbers with k / m / b suffixes, `+ - * /`, parentheses). The parser is a small recursive-descent parser in `study/expr.py` that builds an AST. It has no `eval`, no attribute access, no strings, no loops and no regex.
- **Functions** (a closed list): `abs`, `min`, `max`, `log` (a positive argument, else null), `pct_change(x, n)`, `sma(x, n)`, `zscore(x, n)`, `rank_pct(x)`; `n` is an integer literal ≤ 504.
- **Semantics:** division by zero and log of a non-positive number give **null** (the grammar's rule), and nulls propagate. Both sides must have compatible units. A percent plus a price is refused.
- **On the screener table** a pure-arithmetic metric used as a filter or sort is pushed down as the existing `{key: "arith"}` leaf, so the screener evaluates it. Otherwise it is evaluated over the fetched rows.

### 2.6 Example 1, written as a plan

> "How does today's breadth compare to a month ago, when SPY was down 5% in a day? When were the last five times that happened, and what happened over the following 30 days?"

```jsonc
{"v":1,"nodes":[
 {"id":"n1","op":"find","in":{"x":{"ds":"price.daily","key":{"symbol":"SPY"},"field":"day_pct"}},
  "args":{"cond":{"s":"x","op":"lte","v":-5},"window":{"around":"-1M","tol":"7S"},"episodes":"first",
          "select":"nearest(-1M)","on_empty":"anchor"}},
 {"id":"n2","op":"compare","in":{"b":{"ds":"breadth.daily","key":{"universe":"us"},
          "field":["pct_above_50sma","pct_above_200sma","net_new_high_low","adv_decline"]}},
  "args":{"now":"today","then":"$n1.selected","pctile":true}},
 {"id":"n3","op":"find","in":{"x":{"ds":"price.daily","key":{"symbol":"SPY"},"field":"day_pct"}},
  "args":{"cond":{"s":"x","op":"lte","v":-5},"episodes":"first","cooldown":"10S","last":5}},
 {"id":"n4","op":"forward","in":{"s":{"ds":"price.daily","key":{"symbol":"SPY"},"field":"close"},"at":"$n3"},
  "args":{"horizons":[{"days":30}],"kind":"return","entry":"event_close","baseline":true}},
 {"id":"n5","op":"forward","in":{"s":"$n2.b","at":"$n3"},"args":{"horizons":[{"days":30}],"kind":"change"}},
 {"id":"n6","op":"join","in":{"a":"$n3","b":"$n4","c":"$n5"},"args":{"on":"date"}},
 {"id":"n7","op":"stats","in":{"t":"$n4"},"args":{"of":"return","with_baseline":true}}],
 "show":{"tables":["$n2","$n6","$n7"],"summary":"compare_then_events.v1"}}
```

- 7 nodes, 5 dataset loads (SPY closes are shared through the series cache, plus 4 breadth measures), 0 scans.
- "Today's breadth" gets the default measure panel when none is named. That panel is the catalog preset `breadth.overview`, a data preset, not a word list, and AUDIT-signed. The default universe is US (O-6).
- `on_empty: anchor`: if SPY had no −5% day in the window, the comparison uses the date one month ago, and the summary says the premise was not met. It never moves to a different date silently.
- Breadth history starts in 2008 (US, Nasdaq) or 2009 (NYSE). An event before that gets empty breadth cells, which are counted and stated.

**Member answer** (`compare_then_events.v1`; placeholders only):

> Dates: today is {today_et}. SPY uses closes through {spy.today} (completed sessions). US breadth is finalized through {breadth.today} ({k} session(s) behind; breadth finalizes the evening after each session).
> SPY closed down {n1.value} on {n1.date}. That is the drop of 5% or more nearest to a month ago ({n1.count_in_window} in {n1.window}).
> US breadth on {breadth.today} vs {n1.date}: {for each measure: label, now vs then, higher/lower by change}. {now_pctile sentence}
> The last {n3.rows} times SPY closed down 5% or more (the first day of each run, at least 10 sessions apart): {n3.dates}. 30 calendar days later, SPY was higher {pos} of {n} times (median {median}; every session in the same span: median {baseline.median}). {small-sample note}
> Source: UCT price history and UCT breadth (US universe). Descriptive, not predictive.

The tables follow: today vs then, one row per event (date, SPY move, SPY after 30 days, each breadth measure then and 30 days later), and the stats.

### 2.7 Example 2, written as a plan (§3 gives the scan nodes)

> "Run my momentum scan, rank the results by relative strength, exclude stocks with earnings this week, and open charts for the top four."

```jsonc
ops: [
 {"action":"study.run","as":"s","args":{"v":1,"nodes":[
   {"id":"n1","op":"scan.find","args":{"name":"momentum","scope":"mine+starters"}},
   {"id":"n2","op":"scan.run","in":{"screen":"$n1"},
    "args":{"compose":{"sort":{"key":"<RS_FIELD>","dir":"desc"}},"columns":["<RS_FIELD>","next_earnings_date"],"internal_rows":2000}},
   {"id":"n3","op":"exclude","in":{"t":"$n2"},
    "args":{"where":{"s":"next_earnings_date","op":"within","v":"this_week"},"unknown":"keep"}},
   {"id":"n4","op":"rank","in":{"t":"$n3"},"args":{"by":"<RS_FIELD>","dir":"desc","nulls":"last"}},
   {"id":"n5","op":"top","in":{"t":"$n4"},"args":{"n":4}}],
   "show":{"tables":["$n4"],"summary":"scan_rank_exclude.v1"}}},
 {"action":"widget.addCharts","args":{"from":{"study":"$s.n5"},"top":4}}]
```

- 5 nodes, **1 scan execution** (n2), 0 provider calls.
- `<RS_FIELD>` is the single policy constant `study.policy.RS_SORT_FIELD`. It is unset until O-2 is decided, and while it is unset a plan naming RS is refused with the F-16 sentence and the public alternative (`refine.ALT_STRENGTH`).
- "This week" is the ET trading week that contains `today`. On a weekend or holiday it is the next trading week, and the header says so.

**Member answer** (`scan_rank_exclude.v1`):

> Ran your screen "{n1.name}" on the snapshot of {snapshot_date} ({live overlay note}): {n2.total} matches. Excluded {n3.excluded} with earnings {week.from}–{week.to}. Kept {n3.unknown} with no known earnings date. Ranked by {rs.label} ({n4.null} without a value are listed last). Top four: {n5.tickers}.

Then the existing `addCharts` receipt.

---

## 3. Scanning

| Capability | Node | How | Model-visible |
|---|---|---|---|
| **Find by name** | `scan.find {name, scope: mine\|starters\|mine+starters}` → a scalar `saved_id` | Server port of the browser's match (`screener.js:1313-1328`: exact, then normalized, then fuzzy with its threshold) over `scan/sources.read_saved(user_id)` + the starters in `saved_screens.py:400-662`. **Parity** comes from shared vectors in `app/src/agent/contract/studyScanNames.contract.json` (pytest and vitest; the `ledger.contract.json` pattern). Ambiguous: an ask, listing the member's matching names. A miss: a clarify, listing the real names. **No scan budget spent** | names (the member's own words; already in context, ≤40) |
| **Explain without running** | `scan.explain {screen}` → `table` of criteria lines | `grammar.explain` for `logic` trees, plus a server port of `describeFilter` / `specParts` (`screener.js:276-315`) for flat filters, with parity vectors. Reads the spec only, runs no SQL | **yes**: criteria are the member's own thresholds, not market data (the `request_note` precedent). This is the one study output a model may see at `none`. It is served by the non-isolated `catalog.describe`-class path (`study.explain` kind, S5) |
| **Run** | `scan.run {screen \| spec \| text, compose?, columns, internal_rows ≤2000}` → `table` | `sources.resolve`, then `spec.validate` (the hidden-key refusal before admission), then `query.run_scan` paged internally (`page_size` up to 500, at most 4 pages). Coverage receipt from `coverage_for`. `as_of` from `screen._provenance_fields`. Shown rows ≤50 | none |
| **Refine** | `compose` on `scan.run`, then `rank` / `filter` / `exclude` / `top` / `metric` | `refine.compose(saved_spec, delta)` for anything the screener can express (sort, rank ≤8 criteria, added filters, logic), so the SQL does it in one execution. Null-aware exclusion and cross-dataset filters run as compute nodes over the internal rows | none |
| **Create** | `scan.compile {text}` → spec, then the browser's `screener.saveAs` | `grammar.compile_text` (deterministic, ≤600 chars) → `spec.validate` → `preview_count` for the card. Confirm card: the `explain` lines plus the match count, then the existing POST | the compiled criteria (member words) |
| **Edit** (O-9) | `scan.compile` + a new `savedScreens.js` patch `{edit: {id, fromName, fromSpecHash, spec}}` | **Optimistic:** re-read the list right before the PUT. Refuse "changed since I read it" when `sha256(spec)` differs (the server keeps no revision). `PUT /api/screener/saved-screens/{id} {spec}` is already accepted server-side (`routers/screener.py:1213`). Confirm card with a before → after explain diff. **Undo** re-PUTs the previous spec under the same check. Starters are copy-only ("save as a copy") | the compiled criteria |
| **Chain into charts and watchlists** | `top` → `tickerList` | `widget.addCharts {from: {study: "$s.n5"}, top ≤12}` and `watchlist.add {from: …, top ≤1000}`. The browser resolves the handle from `ResultStore` (§3.5). `memory.noteResults` gets the tickers | tickers by reference (L7) |

### 3.1 Null-aware filters

- **Corrected 2026-11-29 (H-a finding, AUDIT-noted).** The screener's `none` group KEEPS blanks: `api/services/screener/logic.py:105-114` is two-valued with `COALESCE`, so a NULL passes "none of", as `not_in` does (`query.py:1107-1120`). What drops NULL rows is a FLAT range clause (`col > ?`, `filters.py:1251-1255`). A ticker with no known earnings date therefore vanished silently from "exclude earnings this week" when the exclusion was sent as `days_to_earnings gt N`.
- So an exclusion with `unknown: keep` may run as the engine's own `none` group (the H-a hotfix, `api/services/uct_agent/scan/unknowns.py`), or as an `exclude` compute node over the internal rows. Either way, the unknowns are counted and stated, never dropped silently.
- The summary states both counts, excluded and kept-unknown.
- `within: "this_week"` compares `next_earnings_date` (an absolute date), not `days_to_earnings`, which counts from the snapshot and can be a day off (inv §15(b) step 4).

### 3.2 Ranking before truncation

Today `screen.run` returns at most 50 rows. A rank or exclusion over those 50 would be wrong whenever the scan matches more. `scan.run` pages internally (≤2,000 rows), and `rank` / `exclude` / `top` see the full match set. Only the shown page is capped at 50.

### 3.3 One-scan-per-turn → per-step budgets

`gateway.MAX_SCANS_PER_TURN = 1` stays for the `screen.*` kinds. A study plan may hold up to 2 `scan.run` nodes. Each one is charged to the same gateway turn record through one new function, `gateway.charge(user_id, turn_id, scans=1)`, which returns false when the turn's scan allowance is spent. So "list my screens, then run one" no longer needs two scan reads: `scan.find` is a lookup, not a scan. Each scan node is its own M1 `read` step with its own outcome. The per-turn total stays bounded and visible in one place.

### 3.4 RS: flagged, not resolved (O-2)

- `rs_rank` and `rs_return` are hidden (`scan/hidden.py:37`, F-16), and "rank by RS" phrases are refused (`HIDDEN_PHRASES`).
- `rs_rating_ibd` and `rs_rating_1m..12m` are **not hidden**. Under `RS_RANK_IBD_ENABLED`, `rs_rating_ibd` is the same number as `rs_rank` (`filters.py:2206`).
- "Rank the results by relative strength" matches no hidden phrase. A planner choosing `rs_rating_ibd` would succeed today.
- RS fields may be NULL while RS_V2 / RS_HISTORY are dark, and then `rank` refuses through `rankable_min`.
- This design reads one constant, `RS_SORT_FIELD`. It does not pick a value. The beta's Example 2 is blocked on O-2.

### 3.5 Results into workspace actions

`compose.js resolveRefs` gains one source kind, `{study: "$alias.node"}`:
- If the handle is in `ResultStore`, from this turn, at most 10 minutes old, and its dataset watermarks are unchanged (from `handle.meta`), use its ticker order.
- Otherwise **re-run the plan** (a plan-cache hit when nothing moved). This is the same "re-run fresh at apply" discipline the screen path keeps.
- An empty handle means the consumer step is `refused/dependency(empty)` (M1 PR3).
- First-N of an unrankable order is refused (`compose.js:232`).

---

## 4. Freshness and "today"

### 4.1 Labels

| `basis` | Meaning | Member sees | MD-1 class |
|---|---|---|---|
| `live` | within seconds, in session | "live" | live |
| `delayed` | a known delay | "delayed {n} min" | delayed |
| `intraday` | a session still in progress (`breadth_current` intraday; the screener live overlay) | "intraday · {time} ET" | periodic |
| `provisional` | after the close, before finalization (`breadth_current` provisional) | "provisional close · {date}" (O-4: owner's five labels plus this one; it is never shown as final) | periodic |
| `final` | the latest completed or sealed session, standing in for "today" | "final · {date}" | periodic / historical |
| `historical` | an explicitly past date or window | "{date}" / "{from}–{to}" | historical |

### 4.2 What "today" resolves to, per dataset

| Dataset | `today` (want: final, the default for compare and history) | `want: current` | Notes |
|---|---|---|---|
| `price.daily` | The latest **completed** session in bars_sqlite. During the session that is D−1. After the close it is D, once the EOD bar is stored | Not offered in beta (live quotes are a separate kind) | Today's developing bar is never used (the `bars.daily` rule) |
| `breadth.daily` | `breadth_reads.latest_finalized(universe)`. A session finalizes the evening of D+1, so during D it is D−2 until that evening's watermark, then D−1 | `breadth.current` reading, only when `AGENT_BREADTH_CURRENT` is on **and** the plan says `want: current`. It is shown as an **extra labelled row** beside the final one, never in its place | `breadth_reads` drops sessions after the watermark (owner D5) |
| `screener.snapshot` | The snapshot session (`describe_rows`); nightly 03:00 ET | The live overlay fields (`live_field_keys()`) say "intraday" per column | A snapshot more than 1 session behind is labelled stale |
| `earnings.dates` | The snapshot's FMP 84-day window | — | "No known date" is a counted state, not a negative |
| `cot.positioning` | The latest report published by `today` (Tuesday data, Friday release; `as_of` alignment) | — | Stale after 14 days (`COT_MAX_STALENESS_DAYS`) |
| `econ.series` | The latest vintage released by `today` (PIT) | — | — |

### 4.3 Rules

1. **Every answer opens with a dates line** naming `today_et` and each dataset's `today` session and basis. When two datasets disagree (SPY through D−1, breadth through D−2), both dates are printed. Compare tables align on dates where both exist. No cell is padded.
2. **No silent stale substitution.**
   - A source more than `max_staleness_sessions` behind is `partial` with a "stale" label.
   - A requested basis that is unavailable is stated ("live breadth isn't available; this is the final close of {date}"), reusing `breadth_now.NOT_CURRENT`.
   - Another dataset, universe or symbol is **never** substituted (the UCT universe is refused, not swapped to US). An `as_of` series is never carried forward past its staleness limit.
3. **Ranges** are checked against coverage (`rangeCovered`). The uncovered part is stated, for example "breadth before 2008 not available: 2 of 5 events have no breadth".
4. **Eras.** A licensing era a field may not show (pre-2003 yfinance, O-5) is cut from the range and stated, never mixed silently.

---

## 5. Plugging into M1

### 5.1 Mapping

| Plan element | M1 step | Notes |
|---|---|---|
| The `study.run` op | parent step, `kind: 'answer'`, span from the op's step source (M1-D7) | Its outcome is `done/answered` if any table is shown; `refused/*` or `unsupported/data-unavailable` if none |
| `read`, `scan.find`, `scan.run` nodes | `kind: 'read'`, through the `study` DataProvider | `DataVerification` from the node's verification block |
| `find`, `values_at`, `compare`, `forward`, `stats`, `rank`, `filter`, `exclude`, `top`, `join`, `metric`, `similar`, `event_study` | `kind: 'compute'` | Executed on the server (IC-1) |
| `present` | part of the parent `answer` step | |
| `in: {"$nK"}` references | `depends_on: [{step: nK, field: 'result'}]` | One to one |
| `widget.addCharts {from: {study}}` | `kind: 'write'`, `depends_on: [{step: 's.n5', field: 'result', projection: {top: 4}}]` | M1's existing `compose.js` wrap (§1.6) |

### 5.2 Accounting and verification

- **Outcomes** use M1's four with existing causes:
  - an empty `find` is `done/answered` with `rowCount: 0`, and its consumers are `refused/dependency` (cause `empty`);
  - a budget refusal is `refused/limit`;
  - a node past its deadline is `unsupported/data-unavailable`;
  - a hidden field is `refused/policy`.
- **`DataVerification.checks`:**
  - `statusOk`;
  - `freshnessMeets`: the basis delivered against the basis requested;
  - `rangeCovered`: the requested window against coverage;
  - `rowsMatchHandle`: the page row count against `handle.page.rows`, and the digest present.
- **Ledger off:** everything works and nothing is accounted. The two examples **do not need M1 merged.**
- **Ledger `shadow` / `on`:** the provider seeds the child steps under the parent (IC-5).

### 5.3 Interface changes needed in `ledger/types.js` (additive; each needs AUDIT's signature as an amendment to the frozen file)

| # | Change | Why |
|---|---|---|
| IC-1 | `DataProvider.stepKind: 'read' \| 'query'` → add `'compute'` | Server-executed operators are compute steps, not browser `ComputeOp`s. The data is too large to ship to the browser ("no dumping") |
| IC-2 | `HandleType` add `'events'` (dated rows: `date`, `run_len`, condition values) | `find` output. Without it, events would be `table`, losing the date-spine typing `join` / `forward` check |
| IC-3 | `DataProvider.runPlan?(plan: object, ctx): Promise<Record<StepId, { handle: OutputHandle \| null, envelope: DataVerification, refusal?: string }>>`, optional | One HTTP request executes the DAG. One `read()` per node would be 5–8 round trips and 5–8 gateway reads against the limit of 8 |
| IC-4 | `OutputHandle.residency?: 'browser' \| 'server'`, `page?: { rows: number, of: number }`, `digest?: string` | The full rows live in the server store. `ResultStore.put` holds the shown page |
| IC-5 | `Step.parent?: StepId`, `StepSeed.parent?: StepId`; `SpanSource` add `'plan'`; children inherit the parent's span; `row.schema.json` gains the two closed enum values | One op (`study.run`) gives N accounted steps. Today one op maps to one step through `STEP_TAG` |
| IC-6 | `DataVerification.basis?: 'live' \| 'delayed' \| 'intraday' \| 'provisional' \| 'final' \| 'historical'` and `today?: Record<string, string>` (dataset → session date) | The owner's labels and the "today" statement. `freshness` stays MD-1's class |
| IC-7 | `ResultStore.describe(ref, { forModel: true })` returns the policy projection (`policy.project_for_model`): at `none`, `{ type }` only, with **no `rowCount` and no columns** | M1 §1.6 says describe is "the only thing a model may see" and includes `rowCount`. For isolated sources that conflicts with ADR-005 and `ISOLATED_NOTE` (no counts). The projection must gate it |
| IC-8 | `DepRef.field` keeps `'result'`; add an optional `projection.column?: string` (e.g. `'date'`) | A consumer step that needs one column of a handle (the dates of `$n3`) without the whole row |

If AUDIT prefers no amendment before PR1 merges, IC-1, IC-3 and IC-4 can sit in the study adapter (`app/src/agent/study/ledgerProvider.js`) behind a local type. IC-5 and IC-7 cannot: they change the row schema and the model boundary, so they need the amendment.

---

## 6. Security

### 6.1 Access
- Admin-only twice (DR-10). A test proves a member with `UCT_AGENT_MEMBERS_ENABLED=1` and `UCT_AGENT_STUDY=1` is refused (the M1 S10 shape).
- Kind arming is per kind (D9). Dataset arming is inherited (DR-10) plus `UCT_AGENT_STUDY_DATASETS` (a comma list that fails closed and only narrows).
- **ADR-005 layers for `study.run`:**
  - L1 purpose gate (answer only);
  - L2 `isolated: true` stamped recursively by the gateway;
  - L3 the caller allowlist gains `capabilities/study.js` only;
  - L4 `study.run` in `turn.LOCAL_ONLY_ACTIONS` and `DATA_READ_ACTIONS` (2 lines);
  - L5 / L6 unchanged (the marker);
  - L7 memory gets tickers only.
  - `catalog.describe` and `study.explain` are not isolated. Their conformance test is that their output is a pure function of the registry and the member's own spec.

### 6.2 Licensing per source and field
- **Display** requires A or LA, per field, and per era.
- **The model** gets `none` (DR-9).
- **Member-facing source names** reuse the product names already shown ("UCT breadth", "UCT Screener", "UCT price history"). Vendors are not named (T-46 attribution stays its own row).
- **Never on any study path:** composite publication (T-12 R), the UCT Exposure Rating, and other R / U / X sources.

### 6.3 No member data, credentials or infrastructure
- Catalog builders import no auth module and read no `auth.db` table.
- Saved screens are read only through `scan/sources.read_saved(user_id)` for the requesting member plus the starters. Other members' public screens are excluded.
- Watchlists are not a study input in beta. They stay consumers, through `from`.
- `describe` output carries no file path, host, environment-variable name or service name. The test is a scan of the output for `/`, `\`, `_ENV`, `UCT_`, `http`.

### 6.4 Logs, ledger, telemetry
- Server: `uct_agent.study op=find status=ok ms=…` and nothing else.
  - A log-capture test runs Examples 1 and 2 against invented fixture series and asserts that no fixture number, date or ticker appears in any log record.
- Browser: M1 closed schema only.
- No result is persisted server-side (an in-memory store).

### 6.5 Budgets
- Per plan: DR-8.
- Per turn: the gateway's read and scan counters (§3.3).
- Per member: the existing request budget and `DAILY_CAP`.
- CPU: 2 threads, a third study refused as busy.
- Cost: the executor makes **no model call ($0)**. The planning call carries the index (about 1,200 tokens, inside the cached prefix as one variant). The optional repair call is off by default and counts against the $0.25 cap (`budget.worst_case_usd`).
- Untrusted input: the expression and condition grammars are bounded (node count, depth, no regex, no strings). Plan size is ≤8 KB.

---

## 7. Coordination with the integrator's Terminal data waves

| Topic | Rule |
|---|---|
| Files | The study worker never edits `marketdata/kinds.py`, `terminalDataWave*.js` or the wave rows in `turn.LOCAL_ONLY_ACTIONS`. It adds its own registrar (`study/kinds.py`) to `REGISTRARS` (one line, agent-lead review) and its own two `turn.py` lines in a separate hunk |
| Names | `catalog.*` and `study.*` only. The integrator keeps `market.*`, `options.*`, `stock.*` and the rest |
| Reuse direction | The study layer may wrap any held-only reader (`*_held.py`, `held_reads.KeyedHeld`) as a dataset loader. It never calls a wave kind through the gateway (the purpose would be `research`, which isolated kinds refuse) |
| Arming | Datasets inherit the wave kind's owner decision (O-8). A store that is off for a wave kind is off for study |
| Next targets (inv §14 point 2) | **Study worker:** inv rows 75 (market indicators), 76 (Cboe vol) and 69 (sentiment history) as **series datasets** (S10a). They are the condition inputs research needs. **Integrator:** rows 79 (flow tape), 95 (vol surface) and 115 (Trade Exchange News) as panel kinds. The study layer does not touch them in beta. Either side asks first before taking a row from the other's list |
| Shared reconciliation | The PROD_KINDS / RESUME discrepancy (inv §14) is the integrator's. Study gates read the live env, never PROD_KINDS |
| Open ask | The 11-27 gap audit (A1-A3) and the "UCT data language" plan behind PR #3103 are not on master. The integrator is asked for both before S10 |

---

## 8. Increments (small dark PRs, each with its own AUDIT T2)

All are off by default: `UCT_AGENT_STUDY` is unset and the kinds are unlisted, so `/api/agent/config` and the turn bytes equal master, and that is pinned by test in every PR.

| PR | Content | Files (new / touched) | Depends on | T2 focus |
|---|---|---|---|---|
| **S0 contract** | `ST-1-study.md`: plan grammar, node table, handle wire, envelope, template ids, `DatasetSpec`; the IC-1…IC-8 amendment text; parity-vector format | new `docs/agent/program/contracts/ST-1-study.md`; amendment note for `ledger/types.js` | M1 PR1 interface (signed) | completeness; IC sign-off |
| **S1 catalog core** | `DatasetSpec` registry; `policy.py` (`AI_USE` all `none`, `project_for_model`); datasets breadth.daily, price.daily, screener.snapshot, earnings.dates; generated index; `catalog.describe` kind; conformance suite | new `api/services/uct_agent/study/{__init__,catalog,policy,kinds}.py`, `study/datasets/{breadth,price,screener}.py`, `study/source_map.json` (category map); `marketdata/gateway.py` (+1 `REGISTRARS` entry); `tests/test_uct_agent_study_catalog.py` | S0 | no values in describe; hidden keys absent; licensing rows; off identity |
| **S2a executor core** | plan validator; executor; store; budgets and deadline; `gateway.charge`; `study.run` kind (isolated); `present` with templates; table ops `rank` / `filter` / `exclude` / `top` / `join` | new `study/{plan,exec,store,present}.py`, `study/templates.json`, `study/ops/table.py`; `gateway.py` (+`charge`) | S0 (S1 for real datasets; stub catalog until then) | determinism; budgets; isolation stamp; value-free logs; null-aware vectors |
| **S2b series ops** | `read`, `find` (condition language, episodes, cooldown, select, on_empty), `values_at`, `compare`; "today" resolution | new `study/conditions.py`, `study/ops/{read,find,values,compare}.py`, `study/today.py`; `market_intel/event_study.py` (+1 alias line) | S2a | alignment parity with event_study; stale and era vectors; premise-empty vectors |
| **S3 outcomes** | `forward` / `backward` (sessions / days / months), `stats` (Wilson), `event_study` node with per-event rows; template `compare_then_events.v1` | new `study/ops/{forward,stats,event}.py` | S2a (S2b for the Ex1 template) | the forward definitions equal event_study's on shared horizons (differential test); incomplete and missing counted |
| **S4 browser** | `study.run` capability (localOnly) and card (the existing local answer renderer); `{study}` source in `compose.js resolveRefs`; L3 allowlist; `turn.py` LOCAL_ONLY / DATA_READ (+2); the study DataProvider adapter (NOOP when the ledger is off); v1 plan hint = index | new `app/src/agent/capabilities/study.js`, `app/src/agent/study/{provider,ledgerProvider,handleRefs}.js`; `compose.js` (1 hunk; M1 PR2a owns the file, so rebase order is agreed); `turn.py` (+2); the isolation allowlist file | S0 wire (fixtures); M1 PR1 merged for `ledgerProvider` | L3 / L5 rails; off identity; `from`-handle top-N; re-run at apply |
| **S5 scan nodes** | `scan.find` (parity vectors), `scan.explain` (+ the non-isolated `study.explain` kind), `scan.run` (internal paging, compose), the `this_week` window; template `scan_rank_exclude.v1` | new `study/ops/scan.py`, `app/src/agent/contract/studyScanNames.contract.json`; uses `scan/sources.py`, `refine.py`, `grammar.py` unchanged | S2a; **O-2** for RS | hidden refusal before admission; name-match parity; ranking over the full match set |
| **S6 custom metrics** | `metric` op; `expr.py` | new `study/expr.py`, `study/ops/metric.py` | S2a | grammar bounds; null semantics; arith push-down equality |
| **S7 similarity** | `similar` op; the `analogs.breadth` preset (held-only for today) | new `study/ops/similar.py`, `study/datasets/analogs.py` | S2b; **O-8** | parity with `breadth_analogues_held` |
| **S8 scan create / edit** | `scan.compile`; `savedScreens.js` edit patch with the optimistic hash and Undo; confirm card | new `study/ops/compile.py`; `capabilities/savedScreens.js` | S5; **O-9** | changed-since refusal; starters copy-only; Undo round trip |
| **S9 v2 + switch plumbing** | `catalog__describe` in `turn_v2._prepare`; `project_for_model` wired into `step_result_text` / `outcome_for_model` for `study.run` (byte-identical at `none`); optional v1 repair (off) | `turn_v2.py`, `turn.py` (study hunks only); `study/policy.py` | S1, S4 | byte identity at `none`; no new model call when off |
| **S10 dataset waves** | a: market indicators, Cboe vol, sentiment; b: COT, econ (gated); c: earnings calendar (inv row 27) | `study/datasets/*.py` only | S1 | conformance suite only |

**Parallel with M1 without file conflicts.** The study worker's shared-file hunks:
- `gateway.py`: S1 and S2a, agent-lead;
- `turn.py`: S4 and S9, two small hunks away from M1 PR2b's `envelope_schema` / `nl1_finish` lines;
- `compose.js`: S4, one hunk in `resolveRefs`, sequenced with M1 PR2a;
- `event_study.py`: S2b, one line.

Everything else is new files. `ledgerProvider.js` imports M1's `types.js` read-only.

---

## 9. Effort and the critical path

Realistic worker-days. They include the worker's own probes and a T2 rework buffer from history (P0.2 / deixis needed 2–4 rounds). AUDIT time is not counted.

| PR | Build + tests | T2 buffer | Total |
|---|---|---|---|
| S0 contract | 1–2 | 0–1 | **1–3** |
| S1 catalog core | 3–4 | 1–2 | **4–6** |
| S2a executor core | 5–6 | 2 | **7–8** |
| S2b series ops | 4–5 | 1–2 | **5–7** |
| S3 outcomes | 3–4 | 1–2 | **4–6** |
| S4 browser | 5–6 | 2–3 | **7–9** |
| S5 scan nodes | 4–5 | 2 | **6–7** |
| Integration, each example (admin dark, real browser, final-state check) | 1–2 ×2 | — | **2–4** |
| **To both examples** | | | **36–50** |
| S6 / S7 / S8 / S9 | 3–4 / 3–4 / 5–7 / 4–6 | incl. | **15–21** |
| S10 per family | 1–3 | incl. | — |

**Critical path to both examples.** Calendar dates assume workers run every day and AUDIT returns each T2 within a day. Day 1 is Mon Nov 30.

```
S0 (2) ─┬─ W1: S2a (7.5) ── S2b (6) ───────────────┐
        ├─ W2: S1 (5) ───── S3 (5, after S2a) ─────┼─ Ex1 integration (1.5)  → day ≈ 17
        └─ W3: S4 (8) ───── S5 (6.5, after S2a) ───┴─ Ex2 integration (1.5)  → day ≈ 18
```

| Staffing | Example 2 end-to-end (P50 / P80) | Example 1 end-to-end (P50 / P80) |
|---|---|---|
| **3 dedicated data workers** | Dec 17 / Dec 21 | Dec 16 / Dec 20 |
| 2 workers (W1: S2a → S2b → S3; W2: S1 → S4 → S5) | Dec 22 / Dec 27 | Dec 20 / Dec 24 |
| 1 slot shared with M1 | early January / mid-January | early January / mid-January |
| Best case, 3 workers, no rework round | ≈ Dec 12 | ≈ Dec 11 |

**Mid-December is reachable only with 3 dedicated data workers and no more than one rework round per PR.** M1 already fills the box's 3 slots (M1 §4), so this is owner decision O-7.

**Earliest single example:** Example 2 alone (S0, S2a, S4, S5, with the catalog stubbed for `screener.snapshot`) is about 15 days on 2 workers, ≈ Dec 14. Example 2 also needs O-2.

**What can slip without blocking the beta:** S6–S9 and S10. Neither example needs them. S9 is needed only when O-3 clears a source.

---

## 10. Owner decisions (details)

| # | Question | Options | Default if undecided |
|---|---|---|---|
| O-1 | Arm the new kinds | `UCT_AGENT_DATA_KINDS += catalog.describe, study.run, study.explain`; `UCT_AGENT_ISOLATED_KINDS += study.run`; `UCT_AGENT_STUDY=1`; optionally `UCT_AGENT_STUDY_USERS=<owner uid>` first | off: nothing runs |
| O-2 | RS for "rank by relative strength" | (a) `rs_rating_ibd`: visible today, but equal to the hidden `rs_rank` under `RS_RANK_IBD_ENABLED`, which is the F-16 hole; (b) `rs_rank` allowed **for member display inside study results only** (the model stays blind, which removes the original model-exposure reason for F-16 on this path); (c) only the public alternative (`chg_pct_3m`, `refine.ALT_STRENGTH`). **Separately:** close the hole in `screen.run` (hide `rs_rating_ibd` while the flag is on) or keep it | `RS_SORT_FIELD` unset: RS is refused with the F-16 sentence plus the alternative, and Example 2 does not complete |
| O-3 | Sources cleared for model reasoning | per source, per tier (`shape` / `values`), each with a register row and the new ADR (ADR-005 §Gates 3). Candidate order in §K.2 | all `none` |
| O-4 | Freshness labels | the five owner labels plus "provisional close" as its own label (proposed), or provisional shown as "intraday" | the proposed six |
| O-5 | Pre-2003 price history (yfinance, T-71 X) | exclude from research (proposed); or allow member display | excluded, and stated |
| O-6 | Default breadth universe; the UCT Monitor rows as a dataset | US, stated (proposed); add the UCT Monitor (inv rows 57, 64) as `breadth.uct` | US; UCT refused as today |
| O-7 | Worker capacity | raise the box limit to 5–6 for December; or sequence (the data layer lands early January) | sequence |
| O-8 | Off wave stores (analogs, period change, econ) | keep off (S7 and econ datasets inherit off); or arm per kind | off |
| O-9 | Overwriting saved-screen criteria | allow behind a confirm card, the optimistic check and Undo; or keep create / copy only | create / copy only |
| O-10 | Audience at the Jan 1 beta | admin-only; owner-only first; or members (needs a separate review of member budgets) | admin-only |

---

## 11. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| The v1 planner writes invalid plans (unknown fields, bad references) | Medium–high | A compact index with field names; nearest-key refusals; clarify by default; optional single repair; eval rows per operator family before arming |
| A templated summary misleads (e.g. a direction word on a tiny change) | Medium | Templates state numbers first, direction second, with an AUDIT-signed threshold table for "about the same"; small-sample notes; "descriptive, not predictive" |
| Breadth and price "today" disagree, and the member reads it as an error | Medium | A per-dataset dates line on every answer; aligned tables; tests per skew case |
| Re-run at apply moves the top-N because the snapshot or live overlay changed | Low–medium | Watermarks in `handle.meta`; a changed watermark means a re-run, and the receipt says "re-ranked on the newer snapshot" |
| Memory pressure on the web pod (series cache plus store) | Medium | 32 MB + 64-entry caps; 2 threads; busy refusal; no disk; memory measured in S2a's T2 |
| `compose.js` contention with M1 PR2a | Medium | One hunk; agreed rebase order; a census test that the `{study}` source carries `STEP_TAG` (`inheritStep`) |
| The ticker receipt reveals an isolated-derived ordering to the model (Q-A1) | Low | AUDIT ruling; fallback: the receipt replays "opened 4 charts from the study" without tickers |
| The category → source map is wrong for a mixed category | Medium | Most-restrictive mapping; field overrides; replaced by a screener `source` tag |
| The beta date | High | The Example 2 slice first; S6–S10 off the critical path; O-7 |

## 12. Questions for AUDIT

- **Q-A1.** Tickers selected by an isolated ranking (the top four by an isolated RS field), named in the `addCharts` receipt that the model sees in replay: is this allowed under L7 (tickers are references), or must the receipt replay without tickers?
- **Q-A2.** Is the IC-1…IC-8 amendment to the frozen `ledger/types.js` acceptable as additive, or must IC-5 / IC-7 wait for a PR1 follow-up?
- **Q-A3.** Are `scan.explain` output (the member's own criteria) and `catalog.describe` output (schema, coverage start dates, latest-finalized dates) model-visible under ADR-005 without a new ADR? This design assumes yes, on the `request_note` and `latest_finalized` precedents.
- **Q-A4.** Is `gateway.charge` (§3.3), which counts study scans in the gateway's turn record, preferred over an independent per-plan budget?
- **Q-A5.** Who signs `templates.json` and the `breadth.overview` preset: AUDIT alone, or AUDIT plus the owner?
