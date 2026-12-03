# UCT Agent dataset catalog: contract (S0) and core (S1)

- **Status:** S1 implemented, DARK. Nothing is armed. Arming is an owner act after AUDIT's T2 GO (AUDIT D7).
- **Design:** `DATA-RESEARCH-DESIGN-2026-11-28` §1, §K and §6. AUDIT signed it in principle on 2026-11-28, with conditions D1–D8 and answers Q-A1–Q-A5.
- **Code:** `api/services/uct_agent/study/` (`catalog.py`, `policy.py`, `kinds.py`, `datasets/*.py`, `source_map.json`).
- **Tests:** `tests/test_uct_agent_study_catalog.py`.
- **Inventory baseline:** `tests/fixtures/study_inventory_2026_11_28.json`, the 162 rows of `DATA-INVENTORY-2026-11-28`, parsed (no values).

No market value appears in this document.

---

## 1. Principles

| # | Rule |
|---|---|
| C-1 | **Derived, not hand-written.** A dataset's fields come from the source's own describe function: the screener `field_catalog()`, `breadth_metrics`, `series_adapters`, the econ registry, `gateway.describe()`. A field added at the source is listed the day it ships. The one hand-kept mapping is `source_map.json` (screener category → source), which is meant to be replaced by a `source` tag on the screener's `FILTERS`. |
| C-2 | **Pure.** `describe()` and `index_text()` read no data store and call no provider. They are functions of the registry and of the arming env. The conformance suite patches every data function to raise and blocks the network to prove it. |
| C-3 | **Schema, never values.** The catalog states keys, labels, types, units, domains, start years, cadence and freshness semantics. It never states a value, a row count or a result date. |
| C-4 | **One door.** `policy.project_for_model` is the only builder of model-facing study output (AUDIT D1, an AST census). |
| C-5 | **Default-deny (IC-7).** Every `ai_use` entry is `none`, and a missing entry is `none`. A handle at `none` projects to `{type}` only. |
| C-6 | **Dark and admin-only.** The kind is dark per kind, and the study switch admits only allowlisted user ids (§6). |
| C-7 | **No new vendor on the request path.** `provider_calls` is 0. Loaders are held-only readers, resolved by dotted path and never called by the catalog. |

## 2. Registering a dataset

### 2.1 The one step

A new dataset is **one `register(...)` call**. It needs no model change and no prompt edit.

1. Write `api/services/uct_agent/study/datasets/<family>.py` with `register(reg)`, which calls `reg.register(DatasetSpec(...))`.
   - `fields` must be a callable over the source's existing describe function.
   - `history` must be a callable over code constants, never a store.
   - `loader` is the dotted path of a held-only reader.
2. Add the module to `catalog.DATASET_REGISTRARS`.
3. Regenerate the pinned index: `python -m api.services.uct_agent.study.catalog --write-index`. The diff of `tests/fixtures/study_catalog_index.txt` is what AUDIT reviews.

### 2.2 What the conformance suite checks

It runs automatically over every registered dataset:

- `describe` succeeds with every loader patched to raise;
- the network is blocked and 0 calls are attempted;
- the freshness `md1` class and `basis` are valid;
- a licensing row exists, or every field is `display: false`;
- the gates resolve to registered kinds or known flags;
- the loader path resolves to a callable;
- no field is a hidden key, and no field is RS kin (pending O-2);
- field keys are unique;
- inventory rows are valid;
- the authored text (title, cadence, source name, family) contains no digit. A registration that breaks this raises.

### 2.3 Adding a gateway kind

A kind added to the gateway shows up as a `card:<kind>` dataset automatically. Only the index pin moves.

## 3. Field and dataset metadata

### 3.1 `DatasetSpec`

| Attribute | Meaning |
|---|---|
| `id` | `family.name`, for example `breadth.daily`. Cards are `card:<kind>`. |
| `family`, `title` | Digit-free text, at most 80 chars. |
| `grain` | One of:<br>• `series`: one value per session per key<br>• `panel`: per symbol per session<br>• `table`: rows with no time axis beyond `as_of`<br>• `events`: dated records<br>• `card`: an existing gateway kind, for display only |
| `keys` | `({"name": "universe", "enum": (...)},)` or `({"name": "symbol", "type": "ticker"},)` |
| `fields` | A callable that returns a list of `FieldSpec`, **derived** |
| `alignment` | `session`, `as_of`, `snapshot` or `none` |
| `history` | A callable that returns `{"since_year": int \| None, "since_year_by_key": {key: int}}` from code constants. `None` means "not stated". |
| `cadence` | Digit-free text, for example "end of day; finalized the evening after each session" |
| `freshness` | `{"md1": live \| delayed \| periodic \| historical, "basis": live \| delayed \| intraday \| provisional \| final \| historical}` |
| `source` | `(vendor, data_class)`. It feeds `provider_licensing_class` and `policy.AI_USE`. |
| `member_source_name` | The product name the member already sees, for example "UCT breadth". No vendor is named (T-46). |
| `gate` | Inherited arming. Every token must be open:<br>• `kind:<name>`: listed, plus its own isolation entry if the kind is isolated<br>• `scan`: `UCT_AGENT_SCAN`<br>• `flag:<ENV>` (`=1`)<br>• `envin:<ENV>=a\|b` (case-folded, trimmed)<br>• `enveq:<ENV>=a\|b` (the raw value exactly; unset is closed): for a dataset whose loader reads the raw env value itself, e.g. `fundamental.pit`'s `FUNDAMENTALS_PIT_SOURCE`<br>An unknown token is closed. |
| `loader` | The dotted path of a held-only reader. The executor (S2a) resolves it; the catalog never does. |
| `ops` | The operators that accept the dataset (design §2.3) |
| `inventory_rows` | The inventory rows this dataset covers, for the completeness report |
| `member_only` | True for the card of a model-isolated kind |

### 3.2 `FieldSpec`

| Attribute | Meaning |
|---|---|
| `key` | The source's own key |
| `label` | The source's own label |
| `type` | `number`, `percent`, `count`, `ratio`, `date`, `enum`, `bool` or `text` |
| `unit` | From the source: breadth `unit`, screener `unit`, econ `units.display` |
| `domain` | Where the source states one: breadth / series domains (`pct_0_100`, `signed`, `nonneg`, `ratio`, `any`) |
| `group` | The source's own grouping: the screener category, the econ category |
| `source` | An optional per-field `(vendor, data_class)` override |
| `params` | Parameter names only, for example `("period",)`. Bounds stay in the validator. |
| `live` | The intraday overlay updates this field during the session (`filters.live_field_keys()`) |
| `since_year` | A per-field start year (econ `history_start`) |

### 3.3 Freshness semantics

`md1` is the MD-1 class. `basis` is what "today" means for the dataset: `final` for breadth (the sealed watermark) and for the snapshot (the latest build). Per-dataset "today" resolution is S2b.

### 3.4 Licensing class

`display` is true only for class A or LA, per field (design §6.2). Two dataset-level words are not classes:
- `inherited`: a card inherits its kind's licensing;
- `per_field`: the screener snapshot is licensed per field through `source_map.json`.

Econ series use the econ registry's own rail: GREEN (public domain) is A, and anything else is U.

### 3.5 `ai_use`, per source and per field

`policy.AI_USE[(vendor, data_class) | ("uct", family)]` is `none`, `shape` or `values`.
- **The two fundamentals pairs, `("fmp", "fundamentals")` and `("sec_edgar", "fundamentals")`, are now `values` (ADR-005's amendment of 2026-11-29, each with AI authority: `catalog.ai_authority`); every other entry is `none`. A missing entry is `none`.**
- A field's `model` is stamped by `project_for_model` from its source. Builders cannot set it.
- A handle's level is the minimum over every field, filter and sort that shaped it (D3; executor S2a).
- The levels map to the browser's frozen `MODEL_PROJECTIONS`: `none` → `none`, `shape` → `shape`, `values` → `full`.
- Changing an entry needs the new ADR (ADR-005 §Gates 3) and a licensing-register row. It is an owner act, never a developer edit.

## 4. `catalog.describe` (wire)

### 4.1 Request

`POST /api/agent/data {kind: "catalog.describe", params: {ids?: [≤3 dataset ids], match?: "<word>"}, turn_id, purpose}`

- `match` is a case-folded substring filter on field key and label. It is at most 40 chars, from letters, digits, spaces and `_ % . -`. It filters a list and never interprets.
- A malformed request is refused **before admission**, so it costs no read (`catalog.check_request`).

### 4.2 Response

An MD-1 envelope:
- `status: ok`, `freshness: periodic`, `as_of: null`, with the note "Schema only: dataset and field descriptions, no market values.";
- `source: uct-study-catalog`, `provider_calls: 0`;
- not `isolated`.

`data` is `project_for_model("catalog.describe", catalog.describe(ids, match))`:
- **With no ids:** `{datasets: [{id, grain, title, available}], truncated?}`.
- **With ids:** `{datasets: [{id, family, title, grain, keys, alignment, cadence, freshness{md1, basis}, since_year, since_year_by_key?, available, member_source, licensing, ops, member_only?, fields: [{key, label, type, display, model, unit?, domain?, group?, enum?, params?, live?, since_year?}]}], truncated?}`.
- **With an unknown id:** `{refusal: "unknown dataset", nearest: [≤3 ids]}`.

### 4.3 Limits and keys

- The output is capped at `MAX_DESCRIBE_CHARS` = `turn_v2.MAX_RESULT_CHARS` (2,000). Trailing fields are dropped first and `truncated: true` is set. No count of what was dropped is given.
- Keys outside `policy.SCHEMA_KEYS` are dropped (default-deny on shape).
- The output names no infrastructure: no path, host, env-var name, `.py` / `.db` / `.json`, or URL.

### 4.4 The compact index (Tier 0)

`catalog.index_text()` gives one line per queryable dataset and one line per card family. It carries no availability, so it is a pure function of the registry. It is pinned byte for byte, at about 2.8 KB, under the design's budget of about 1,200 tokens.

Nothing sends the index to the model yet. That is S4 (the v1 plan hint) and S9 (the v2 `catalog__describe` tool).

## 5. The number rule (AUDIT Q-A3) and its interpretation

The conformance test asserts that describe and index output contain no number except the following:

- **(a) Start years.** Integers 1900–2100 in `since_year` / `since_year_by_key`.
- **(b) The member's own thresholds.** These are not applicable to describe: it takes none, and `match` is never echoed into `data`.
- **(c) `latest_finalized` dates.** None in S1: the catalog reads no watermark.
- **(d) Numerals inside a source registry's own identifiers and labels.** For example `pct_above_50sma`, "% of Stocks Above 50-Day MA", the econ symbol `USCPI`, or the card `card:uct20.list`. These are definitional parameters of a field (a moving-average length), not data.
  - The test admits a digit-bearing string only if it is **byte-equal to a string the code registry supplies**, and only in an identifier or label role.
  - Free-text roles (title, cadence, source name, family, licensing, basis) must be digit-free.
  - Float values are never admitted.

**(d) is an interpretation and needs AUDIT's ruling.** The alternative, no digits at all, would remove the field names the planner must write.

**Purity** is tested in three ways:
- five invented data worlds give byte-identical output;
- every loader patched to raise still lets describe succeed;
- changing one label in an invented registry changes the output only at that label.

## 6. Arming (owner acts only, D7)

| Gate | Effect |
|---|---|
| `UCT_AGENT_DATA=1` plus `catalog.describe` in `UCT_AGENT_DATA_KINDS` | The gateway serves the kind. With either missing, it is refused. |
| `UCT_AGENT_STUDY=1`, the caller's **role `admin`**, **and** the caller's user id in `UCT_AGENT_STUDY_USERS` | The study switch. The router passes the role, and the gateway hands it to `catalog.*` / `study.*` kinds only. Unset or empty `UCT_AGENT_STUDY_USERS` admits no one; there is no wildcard; ids match exactly; a listed id that is not an admin is refused. It holds whatever `UCT_AGENT_MEMBERS_ENABLED` says. |
| `UCT_AGENT_STUDY_DATASETS` (required to run anything) | The study dataset ACCESS LIST: what describe lists AND what study.run / study.explain may read (`catalog.dataset_refusal`). Fails closed: unset or empty admits NO dataset; unknown names admit nothing. |
| The route door `require_admin_dark` | Unchanged. |

**Licensing recorded per kind:** `study.kinds.KIND_LICENSING["catalog.describe"]` is `("uct", "schema")`, class A. The output is UCT's own schema text.

## 7. The S1 catalog

| Dataset | Grain | Derived from | Source → class | Inherited gate | Inventory rows | Fields |
|---|---|---|---|---|---|---|
| `breadth.daily` | series | `breadth_reads.SLICE1_*`, `breadth_metrics.get`, `breadth_universes.HISTORY_FLOOR` | (massive, derived_analytics) LA | (the breadth door) | 58, 66 | 26 |
| `price.daily` | panel | `series_adapters._TECH`, plus the loader's open / close | (massive, bars) LA | `kind:bars.daily` | 1 | 9 |
| `screener.snapshot` | table | `filters.field_catalog()` minus hidden keys, `agent_omit` and `relative_strength` (O-2); `live_field_keys()` | per field (`source_map.json`) | `kind:screen.run`, `scan` | 128, 23 | 176 |
| `earnings.dates` | events | the snapshot's earnings-calendar fields | (fmp, earnings) LA | `kind:screen.run`, `scan` | 28 | 3 |
| `cot.positioning` | series | `research_catalog()["cot"]` (the market_indicators registry) | (cftc, cot) LA | `kind:cot.positioning` | 103 | 1 |
| `econ.series` | series | `research_catalog()["econ"]` over the econ registry plus `publish.servable` | econ rail: GREEN → A | `kind:econ.latest`, `ECON_SERVING_SOURCE` | 110 | 136 |
| `fundamental.pit` | series | `fundamentals_pit.catalog`, `formula_eligible` only | (sec_edgar, fundamentals) A | `FUNDAMENTALS_PIT_ENABLED` | 21 | 0 (none eligible yet) |
| `market_cap.pit` | series | `series_adapters` mcap | (sec_edgar, fundamentals) A | `MCAP_PIT_ENABLED`, `MCAP_PIT_SOURCE` | 22 | 1 |
| `card:<kind>` × 91 | card | `gateway.describe()` | the kind's own | `kind:<name>` | (via the kinds named in each row) | — |

**Coverage against the 162-row inventory** (pinned in the test):
- 10 rows are queryable datasets;
- 77 more are reachable as cards (87 in all);
- 75 are uncovered: 70 are N(none), which have no Agent access today, and 5 are P rows with no kind (session stats, live UCT breadth, intraday NH/NL, member watchlists, prebuilt lists).
- Every A-vis and A-iso row is covered.

## 8. Open items

- **Q-A3 (d) needs AUDIT's ruling** (§5).
- **`source_map.json` needs AUDIT's signature.** `sector` and `industry` map to Finviz, which has no licensing row (U), so they are `display: false` until a row exists. This is the honest default, and it is flagged.
- **Price history start** is not stated until `bars_fetch` exports its floor as a constant. The pre-Massive era stays excluded pending O-5.
- **The 2026-11-28 register entry** ("AI use of vendor numbers: yes", T-14 / N-16, recorded for the indicator platform) does not move `AI_USE`. AUDIT's verdict of the same day keeps every study source at `none` until the new ADR and per-source register rows exist. **This is an owner/AUDIT question (O-3).**
- **The pinned index** includes the screener and gateway registries. A Screener or Terminal-wave PR that adds a field or kind changes it, and must regenerate the pin. That is intended, so the index diff is reviewed.

---

## 9. S2a: the study executor and `study.run` (dark)

**Code:** `study/{plan,exec,store,present,where}.py`, `study/ops/{__init__,table}.py`, `study/templates.json`, plus `gateway.charge`. **Tests:** `tests/test_uct_agent_study_exec.py`.

### 9.1 The kind

- `study.run <plan>` is **model-isolated** (ADR-005).
  - It is dormant unless `UCT_AGENT_ISOLATED=1` and it has its own `UCT_AGENT_ISOLATED_KINDS` entry.
  - It is served for purpose `answer` only, and the gateway stamps every envelope and row `isolated`.
- It is gated by the same study switch as `catalog.describe` (§6).
- Its data is `present.for_member(...)`: the member answer.
  - The D1 census admits that builder **only** inside the fn of a kind registered `model_isolated=True`.
  - Everything else still goes through `project_for_model`.
- The browser isolation handshake (`app/src/agent/__fixtures__/program/isolation.json`) lists it.

### 9.2 The plan

`{v: 1, nodes: [{id, op, in: {name: "$nK"}, args}], show: {tables: ["$nK"], summary: <template id>}}`

It is validated **before admission**, so a refused plan spends no read. The validator checks:
- the version, and a size of at most 8 KB;
- 1–12 steps, with ids `n1`–`n99`, unique;
- each operator is registered, and each step's input names match its operator;
- references point to earlier steps (so the plan is acyclic), and handle types match;
- operator arguments are well formed;
- at most 8 dataset loads and at most 2 scan steps;
- `show` names steps of the plan, and the template is known with its required operators present.

Field rules:
- A hidden field is refused with the F-16 sentence.
- A `relative_strength` field is refused while `policy.RS_SORT_FIELD` is unset (AUDIT D6). It fails closed.
- `request_note(plan)` is the value-free replay line: operator names only.

### 9.3 The table operators (null-aware, deterministic)

| Operator | What it does with unknowns |
|---|---|
| `rank` | Places nulls `last` / `first` / `drop` and counts them. It refuses "not a ranking" below `rankable_min`. Ties keep input order. |
| `filter` | Drops unknowns by default, and counts them. |
| `exclude` | **Keeps** unknowns by default, and counts them (AUDIT H-a). |
| `top` | Takes first-N of a **ranked** table only, giving a `tickerList`. It notes when it returns fewer than asked. |
| `join` | Left spine on `date` or `symbol`. Missing cells stay empty and are counted. Duplicate keys are refused. |

- The condition grammar is three-valued (`where.py`): unknown never becomes false.
- The internal cap is 2,000 rows, so ranking happens over the full set (AUDIT H-b). Shown pages are 50 rows (60 for events).

### 9.4 Execution

**Budgets:**
- each scan step is charged through `gateway.charge(user_id, turn_id, scans=1)`. That is one counter shared with `screen.*` (Q-A4), with `MAX_STUDY_SCANS_PER_TURN = 2`;
- 2.5 s per step and 6 s per plan;
- 2 concurrent studies; a third is refused as busy;
- 0 provider calls.

**Outcomes** use M1's vocabulary:
- `done/answered`;
- `refused/dependency`, with code `empty` for an empty input;
- `refused/limit`;
- `refused/rail`;
- `unsupported/data-unavailable`, with code `deadline` or `failed`.

`digest` is the sha256 of the rows. Logs are value-free.

### 9.5 Store and templates

**Store:** keyed by `(user, turn, node)`. It is in memory only, with a 10-minute TTL, 64 entries and about 32 MB. Another user's ref finds nothing (D2). `describe(for_model=True)` is the IC-7 projection.

**Templates:** `templates.json` is **DRAFT, UNSIGNED**. AUDIT signs it for correctness and the owner signs the member copy (Q-A5) before arming. A line with an unresolved placeholder is dropped.

### 9.6 Not in S2a

Source operators (`read`, `find`, `values_at`, `compare`: S2b; `scan.*`: S5). The tests use a test-only source operator. Until S2b lands, no real plan has data to run on.

---

## 10. S2b: series operators, "today", and freshness labels (dark)

**Code:** `study/{series,today,conditions}.py`, `study/ops/series_ops.py`. `market_intel/event_study.py` is **not** touched: its alignment rules are copied into `conditions.align` and pinned by a parity test. **Tests:** `tests/test_uct_agent_study_series.py`.

### 10.1 Series inputs

A step's input may be an inline series reference:

```
{ds, key, field | [≤4 fields], params?: {n}}
```

The validator checks it against the catalog:
- the dataset is registered and **armed** (for example, `price.daily` inherits `bars.daily`);
- the key is the dataset's own (`universe` ∈ us / nyse / nasdaq, or a valid ticker);
- every field is the dataset's own and displayable;
- a period is given exactly where a field takes one.

The ≤8 load budget counts distinct (dataset, key, field, period) loads across the plan. Each one is loaded once per run.

### 10.2 Loading

Loading goes through the engines that already exist, never a provider:
- `series_adapters`: breadth through `breadth_reads.sealed_series`, finalized only; technicals such as `day_pct` through the bars store;
- `price_reads.daily_closes` / `daily_open_close` for close and open.

Every field read is **bounded**:
- `LOAD_TIMEOUT_S` = 2.5 s gives `unavailable/warming`. The timeout stops the **wait**, not the read: a slow read finishes on its worker thread and its answer is discarded.
- `MAX_ROWS` = 10,000, applied **after** the era cut, so a deep history is cut and stated, never refused.

**Gap days:** a one-session change (`day_pct`, `gap_pct`) counts only when the previous **stored** session is the previous **NYSE** session. After a session missing from the store, the next session's change would span more than one session. It is therefore unknown, never an event, and the answer carries a note.

**Thresholds** are compared at 8 decimal places, so a move built as exactly −5% qualifies under `lte −5`.

### 10.3 "Today" (`today.py`)

The model never computes a date. The tokens are:
- `today`;
- `-NM`, `-NW`, `-NS`: months, weeks or sessions back, snapped on or before;
- `YYYY-MM-DD`;
- windows `{from, to}` or `{around, tol: "NS"}`.

What "today" means per dataset:
- **price.daily:** the latest **completed** session. A developing bar is dropped, and that is stated.
- **breadth.daily:** the sealed watermark.

Every table carries, per dataset: `today`, `basis: final`, `behind` (completed sessions it trails by) and `stale` (past `MAX_BEHIND_SESSIONS`: price 1, breadth 2). The answer opens with:

> Dates: today is {today_et}. {source}: final · {date}[, k sessions behind][, stale].

**Eras:** price history before 2003-09-10 is cut (O-5's default), and that is stated.

### 10.4 Operators

| Operator | What it does |
|---|---|
| `read` | A series over a window. With `want: current`, it **states** that a live reading is not offered; it never substitutes one. |
| `find` | Occurrences over 1–4 single-field series: AND / OR / NOT, three-valued.<br>• Alignment is event_study's own. An unknown session never qualifies and ends a run, and gaps are counted. Crossings need the previous observation known. The span is where every input is known, and it is stated.<br>• `episodes` first / all, `cooldown "NS"` (kept events at least N sessions apart), `last` / `first` N.<br>• `select: nearest(<token>)`. With `on_empty: anchor`, it uses the anchor date and says the premise was not met. |
| `values_at` | Snaps on or before, within `max_gap`. Dates before a history starts, or after the dataset's latest session, are counted and noted. |
| `compare` | Now vs `then`, a token or `$nK.selected`, per field: change, change %, and the percentile of now within the history **up to now**.<br>• `then_date` names the session the value **is from**; `then_requested` names the one asked for, with a note when they differ.<br>• Missing values are stated. |
| `forward` (needed for example 1) | event_study's definitions: return = exit / entry − 1; `days` = the first session on or after entry + N calendar days.<br>• Incomplete and missing values are excluded **and counted**. An entry or exit on a session missing from the store is missing, and noted.<br>• An optional all-session baseline median.<br>• A small-sample note when n < 10. |

### 10.5 Example 1, on invented fixtures

The plan in §2.6 validates and runs to a member answer: the dates line, the sources, the two tables and the `compare_then_events.v1` summary. The template is draft and unsigned.

The model gets a handle `{type}` only; the kind is isolated and answer-only. The premise-not-met path is stated.

`MAX_BEHIND_SESSIONS`: price 1, breadth 2, COT 10, econ 66.

**D5** is a set of generated vectors over every series dataset (COT and econ included):
- stale labelled / fresh not labelled;
- range gaps stated;
- a requested basis not substituted;
- a developing bar dropped;
- a slow store bounded;
- the era cut;
- no universe substitution.

## 11. S3: outcome operators (dark)

`study/ops/outcomes.py`. Pure and deterministic, with no vendor or network call. Inputs are handles from S2b's source operators.

| Operator | What it does |
|---|---|
| `backward` | The change **into** each event over N sessions, calendar days or calendar months: the session N before, or the last session **on or before** the event date minus N days or months (months clamp to the month's end). A start before the history is counted as `before_history`, and a missing start or event value as `missing`. Nothing is snapped or interpolated. |
| `stats` | Over one to six columns: n, mean, median, min, max, quantiles (linear interpolation between order statistics), sample stdev, hits with a 95% Wilson interval (`knowledge/stats.py`), and the best and worst dates (ties: the later date is best, the earlier worst). Below 10 values it carries a small-sample flag. Unknown cells are counted. With `baseline: true` it adds the baseline rows an `event_study` step kept. |
| `event_study` | event_study's per-event study over a `find` step's events. It uses a copy of the engine's definitions, because the study layer imports nothing from `event_study.py`: entry at the event close or the next close; sessions, days or months horizons; incomplete and missing values excluded **and counted**; no-entry-close events excluded and counted; `non_overlapping`; `last` by date only; an all-session baseline over the span where the condition is known. **Its per-event rows are kept for the member:** date, entry, entry close, the condition's columns, and each horizon's exit date, outcome and return. |

- **Differential test:** `event_study`, its `stats`, and S2b's `forward` equal `market_intel.event_study.run` on shared horizons (sessions and months), using invented stores. Events, entries, exits, outcomes, returns, exclusion counts, per-horizon n, positives, median, mean, best and worst, and the baseline n and median all match.
- **D3:** every output carries its inputs' sources. `stats` stamps its figures with the summarised column's source, or none (default-deny).
- **Templates:** `event_study.v1`, `stats.v1` and `backward_then_forward.v1`. All are draft and unsigned: AUDIT and the owner sign them before arming (Q-A5).

## 12. S7: similarity (`similar`) and the `analogs.breadth` preset (dark)

`study/ops/similar.py`, `study/datasets/analogs.py`. Pure and deterministic, with no vendor or network call. **Tests:** `tests/test_uct_agent_study_similar.py`.

| Piece | What it does |
|---|---|
| `similar` | The `top_n` (≤ 10) sessions most like a reference (`ref: today` or a date token) over 1–16 measures from datasets that list `similar` (today: `breadth.daily`), in up to four feature inputs (the plan's eight-load budget still applies). Distance is **the engine's**: `breadth_analogues._normalized_distance` over `_compute_stats` (z-scored, population deviation floored at 0.01), copied verbatim into `study/ops/similar_math.py` with the engine blob sha (AUDIT S7, option c) and drift-tested against the live engine (source text and bit-equal arithmetic), so a Breadth-side change goes red on Agent CI; `weights` (by measure name, default 1) are carried by scaling each measure's deviation, which equals sqrt(Σ w·z² / Σ w). A session missing more than 40% of the measures is skipped and counted (`_extract_vector`'s rule); otherwise a pair uses the measures both sessions have. Candidates are the `lookback` (≤ 4,700) sessions ending at the reference, each at least `min_gap` (default 10) sessions before the reference; picks are taken by distance (ties: the earlier session) at least `min_gap` apart. Output: `date, distance` (+ forward columns). |
| forward columns | An optional one-field `fwd` input with `horizons` (and `kind`, `entry`): S2b's `forward` over the analog dates, unchanged. A window ending after the last stored value is incomplete ("too recent to measure"), a missing value missing; both counted. |
| `analogs.breadth` | `preset: "analogs.breadth"`: the Breadth Monitor's sixteen weighted measures. For `ref: today` it serves **only what `breadth_analogues_held` holds** (dates, distances, order as held; never a search). Other dates, gaps, lookbacks or weights are refused. Gate `kind:market.analogs` (off, O-8). Source `("uct", "breadth_analogues")`: class U (no display row) and ai_use `none`, so it shows nothing until both are decided. |

- **Parity:** the op over invented Breadth Monitor rows equals `find_analogues` on the same rows (dates, rounded distances, order; the arithmetic bit for bit), and the preset equals `held_analogues()`. Stated difference: the engine skips only the newest five sessions, so it may return a session 5–9 sessions before today; `similar` never returns one inside `min_gap`.
- **Sessions, not stored rows:** `min_gap` and `lookback` count NYSE sessions (the engine counts stored rows); when the window has sessions with no stored measure, the dates line says "N sessions missing from the store in this window".
- **D3:** the output carries every input's sources; `distance` the most restrictive feature source; forward columns the outcome's.
- **Template:** `similar.v1`, draft and unsigned.

## 13. S6: custom metrics (dark)

`study/expr.py` and `study/ops/metric.py`. Pure and deterministic, with no vendor or network call and no code execution.

- **`metric`** takes a table, events or a series (a step or an inline series reference) and returns the same handle type with one new column: `{"expr": "(price - sma50) / price", "name": "ext"}`. The plan validator types the output like its input, so a series metric feeds `stats` but not `rank`.
- **Grammar:** fields of the input, numbers (with `k` / `m` / `b` / `t`), `+ - * /`, unary minus and parentheses. The lexer is `study/expr_lex.py`, a verbatim copy of the screener grammar's `_TOKEN`, `Tok`, `SUFFIX`, `MAX_TEXT` and `_plain_number`. Its header names the origin file and its git blob, and a drift test compares each piece with the live module. No study module imports a private `screener.grammar._*` name, and an AST test enforces that. The grammar's `tokenize` gate, which refuses arithmetic while the screener's FT-029 v2 flag is off, is not applied (AUDIT S6 approved this). At most 20 AST nodes, depth 8, and a name of up to 40 characters (`[a-z][a-z0-9_]*`, not already a column). Functions (`abs`, `log`, `sma`, `zscore`, `pct_change`, `rank_pct`) are refused in this version.
- **Fields:** a hidden field gets the F-16 sentence, from the plan validator (`hidden_field`) and again at run time. An unknown field lists the close names. A column that is not a number is refused.
- **Units (AUDIT S6), under `+` and `-`:**
  - Two different declared units are refused (a percent and a price).
  - A column with **no declared unit** beside a unit-bearing side is **refused**, with a sentence naming the column (`price + volume`, `pct_change + eps * 2`).
  - A **compound** side is refused beside any column (`price + price * shares`). A compound side is a product or ratio that involves a unit, so it is not one unit.
  - A number scales any side, and columns without a declared unit combine with each other.
  - A metric that reads an undeclared column states this rule in the answer's notes.
  - The census test lists every numeric column across the queryable datasets with no declared unit, and the decision for each: 67 screener.snapshot fields, 2 earnings.dates fields and 1 analogs.breadth field (`vix`, added at integration with S7). A new undeclared column fails the census until it is listed.
- **Nulls:** an unknown input gives null, and nulls propagate. Division by zero and a non-finite result give null. All three are counted (`null_input`, `div_by_zero`, `non_finite`, and the total `null`) and each one adds a note. Nothing is filled.
- **D3:** the new column's source is the most restrictive of the columns it reads: the lowest `AI_USE` level, then the least displayable licensing class. A column with no stated source makes it unknown, which is default-deny. The table's sources gain every source the metric read.
- **rank / filter / exclude / top** use the column by name (`rank by: <name>`).
- **Push-down:** on the screener table, `metric.pushdown_filter` turns a filter over the metric into the screener's own `{key: "arith"}` leaves (`between` becomes two leaves, `-x` becomes `0 - x`, and numbers are sent as floats). It is only done when the screener's arithmetic switch is on, for a filter that drops unknown rows, over the metric column alone (a leaf or an `all`), with fields that are screener range fields. Anything else, every `exclude` included, is evaluated over the fetched rows. A sort is always local, because the screener sorts by a field key only. The test runs the real query path over a fixture screener.db: the pushed-down rows equal the metric evaluated and then filtered.
- **Known divergence (infinity):** when an intermediate value overflows to infinity, SQLite compares the infinity, while the study gives null and counts it as `non_finite`. Only the study-local path can produce that null, so a pushed-down filter could match a row there that the local path leaves out. It needs values near 1e308, and no test fixture reaches it.
- **Template:** `metric.v1`, which is a draft and unsigned. Each count line reads a `*_note` count that is set only when the count is not 0, so a zero count prints nothing.
