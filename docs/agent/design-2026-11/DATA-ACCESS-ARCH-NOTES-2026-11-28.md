# UCT Agent data access: architecture facts and integration points (2026-11-28)

**Basis.** Read-only, master `c6eece4d5d` (worktree `C:/w/pl-data1128`). These notes state facts and name integration points. They do not propose a design.

## 1. How kinds are registered and served

**The gateway.** `api/services/uct_agent/marketdata/gateway.py`. Its contract is MD-1 v1.20 (`docs/agent/program/contracts/MD-1-market-data.md`).

**Registration**
- `REGISTRARS` (`gateway.py:70`) holds three modules, loaded once by `registry()` (:168): `marketdata/kinds.py` (85 kinds), `scan/kinds.py` (3) and `knowledge/kinds.py` (3), 91 in all.
- A missing module registers nothing. A new registrar is the documented way to add a family without editing the gateway (`gateway.py:4-8`).
- Each `Kind` (:118-132) carries name, fn, freshness, category (market / scan / knowledge), owner, `max_symbols`, description, a pure `validate`, and `model_isolated`.

**Read path**
- `read(kind, params, user_id, turn_id, purpose)` (:203).
- Gates, in order:
  1. `UCT_AGENT_DATA` must be 1.
  2. The purpose must be one of `answer` / `scan` / `research`.
  3. The kind must be in `UCT_AGENT_DATA_KINDS`.
  4. For an isolated kind: `UCT_AGENT_ISOLATED=1` and its own `UCT_AGENT_ISOLATED_KINDS` entry (:217). An isolated kind is then served for purpose `answer` only (:219).
  5. A scan kind needs `UCT_AGENT_SCAN` to be on.
  6. Symbol count, then `validate`. Both run before admission, so a refused request costs nothing.
- Per-turn budget (:63-65): 8 reads, **1 scan**, 20 provider calls. The read is admitted, then run, then the envelope is validated (`envelope.validate_envelope`).
- A read may be less fresh than its kind declares, never fresher.
- Isolated envelopes are stamped `isolated: true` recursively (`_stamp` :263-273).
- `describe()` (:276) lists kinds without values. It has no production caller.

**HTTP and browser**
- `POST /api/agent/data` (`api/routers/uct_agent.py:941`) calls `gateway.read`. The route is behind `require_admin_dark`: admin-only unless `UCT_AGENT_MEMBERS_ENABLED=1` (:102-107).
- `GET /api/agent/config` (:230) advertises `data_kinds`. The browser registers capabilities from that list.
- The browser reads only through `app/src/agent/marketdata/client.js` `readData(kind, params, {purpose, turnId})` (MD-1 §2). There are about 90 `readData('<kind>')` call sites across `app/src/agent/capabilities/*.js`, one capability per kind.
- **Breadth is not a gateway kind.** `breadth.show` and `breadth.history` call `/api/agent/breadth` and `/api/agent/breadth/history` (`uct_agent.py:957,1029`), which go to `market_intel.breadth_reads`, `breadth_events`, `breadth_select` and `breadth_now`. Dates only come from `/api/agent/breadth/dates` (:1065).

**The envelope.** Fields: contract, kind, status, freshness, as_of, fetched_at, delay_s, stale, source, coverage, data, notes, provider_calls (MD-1 §3).

## 2. How the model sees kinds

The model never calls a kind. It calls capabilities, and the browser executes them.

**Planner v1** (`turn.py`, the default). One structured-output call, with no tools (`turn.py:1-43`).
- The model returns `{disposition, reply, ops}`. The browser runs the ops, including data reads.
- `DATA_READ_ACTIONS` (`turn.py:1368`) are served with an **empty reply**, because the reply was written before anything was read. The card leads.
- So in v1 the model never reasons over a figure in the same turn, even for model-visible kinds.
- In later turns, non-local outcome rows replay their card text (`outcome_for_model` :1781, `history_messages` :1804).
- Routing caps the manifest at 60 capabilities per request (`MAX_CAPABILITIES` :122). The catalog has 288 (C:/w/ARCH-EVIDENCE-2026-11-28.md §6).

**Planner v2** (`turn_v2.py`, behind `UCT_AGENT_PLANNER=v2`). A tool-use loop: up to 6 rounds, at most 12 steps.
- Default "index" layout: an action index sits in the system prompt, plus `load_actions` (`turn_v2.py:224,264,279`).
- Each capability call is one step that the **browser** executes. Its outcome comes back as a `tool_result`.
- Text from `step_result_text` (:345) is capped at **`MAX_RESULT_CHARS=2000`** (:40).
- Production state of `UCT_AGENT_PLANNER` was not verified here. RESUME.md recorded it unset on 2026-11-03.

**The one server-executed tool today:** `research__web` (`_research_step` :776). It is metered, runs once per turn, and blocks any change after it in the same turn. It is the precedent for a server-side tool inside the v2 loop.

## 3. What "model-isolated" means for analysis

**The rule.** ADR-005 (`docs/agent/program/decisions/ADR-005-model-isolation.md:6-19`): raw values of isolated kinds never enter anything the model sees. That covers prompts, tool results, history, summaries, titles, memory and traces. Owner policy: "no relaxation until a separately reviewed interface is approved" (:3).

**Seven enforcement layers, L1-L7** (ADR-005 :24-30):
- L1, gateway purpose gate: `gateway.py:217-219`.
- L2, envelope marker: `gateway.py:263`.
- L3, caller allowlist rail.
- L4, `LOCAL_ONLY_ACTIONS` (`turn.py:1339`; about 70 capabilities) plus `is_local_row` / `outcome_for_model`. Replay is `LOCAL_RESULT_NOTE` (:1443) plus a value-free request note (`_local_requests` :1728).
- L5, browser serializer drop.
- L6, `strip_isolated_request` (`turn.py:2747`).
- L7, `memory.js` holds tickers and labels, never values.

**In v2.** A local-only or isolated step returns only `ISOLATED_NOTE` (`turn_v2.py:120,349-360`), so the model sees **no counts or dates either**. The `history_event_study.py` docstring says "request note and counts", but its value-free `summary` never reaches the model through either door.

**Why isolation is used.** Licensing. Member display is cleared (owner, 2026-11-22 and 2026-11-28). The AI rows are not: T-14 (Massive into Claude, R), N-16 (AI answers over vendor numbers, R) and T-44 (FMP, U) (`licensing-register.md:125-128,156-158`; `provider_licensing_class.py:24-35`).

**Consequence.** For isolated results the model can only plan lookups and write one figure-free line. It cannot compare, rank, select or explain. The model-visible kinds are quote, quotes, bars.daily, fundamentals, earnings and news.company, plus themes, screen.* and cot.positioning. Those carry Massive / FMP figures to the model today, even though T-14 / T-44 are not cleared. That tension sits in the record and is not resolved here.

**Existing value-free patterns** that a reviewed interface could reuse:
- `event_study.request_note` and `breadth_events.request_note` (validated args only).
- `history_event_study.summary_of` (counts, dates, sample sizes).
- The `screen.*` coverage receipt.
- The COT / flow_explain "facts module + grounding gate" (register T-82; recommended for N-16).

## 4. Where a dataset catalog and query / compute layer would plug in

**Catalog sources that already exist:**
- Kind registry plus `gateway.describe()` (`gateway.py:276`).
- Screener `field_catalog()` (`screener/filters.py:1605`; `/api/screener/fields` `routers/screener.py:189`).
- `series_adapters.research_catalog()` (`market_intel/series_adapters.py:472`).
- `market_indicators/registry.py`.
- Econ `services/econ/registry/series.json` (237 series).
- `pineDataCatalog.json` + `pine_data_catalog.py` (11 families with licence blocks).
- `breadth_reads.SLICE1_METRICS` (:34).
- `provider_licensing_class._TABLE`, the (vendor, data_class) → class mapping, which is the natural licence column for a catalog.

**Series and compute engines already written** (all read-only, no provider calls):
- `market_intel/series_adapters.ADAPTERS` (:436): uniform daily series for breadth, technical (rsi, sma distance, %B, MACD, gap, **day_pct**, pct_from_high), cot, econ, fundamental and market_cap.
- `market_intel/price_reads.daily_closes` / `daily_open_close`.
- `market_intel/event_study.run` (:584): conditions, `{all:[…]}`, horizons in sessions or months, `last`, baseline, per-event rows.
- `breadth_reads.sealed_series` (:252).
- Screener `query.run_scan` / `coverage_for` / `preview_count` (`query.py:2297,1986,2079`).
- `screener/grammar.compile_text` / `explain`.
- `scan/refine.compose` (:167).
- `screener/backtest.run_backtest` (:885).
- `breadth_reading.reading` (:407).
- `breadth_analogues.find_analogues` (:162).

**Held-only readers.** `*_held.py` and `held_reads.KeyedHeld` give "no work on the Agent path" access.

**Plug-in points:**
1. **As gateway kinds.** Add a new registrar module to `REGISTRARS` (`gateway.py:70`) with category `market` / `scan`, or a new category (`CATEGORIES` :72). Examples: `dataset.describe`, `dataset.query`, `stats.eventStudy`, `stats.forwardReturns`, `scan.explain`. This inherits the budget, `validate`-before-admission, the envelope and isolation.
   - **Constraints:** 8 reads per turn and 1 scan per turn (`gateway.py:63-64`). Today a composed query is either one kind doing the join server-side (precedent: `research.company` `rs1.py` reads other kinds with purpose `research`, `kinds.py:1056`), or several reads.
2. **As a server-executed v2 tool.** Like `research__web` (`turn_v2.py:_prepare` :618-635 dispatches by tool name before capability lookup). This would keep results server-side and return only an allowed projection to the model through `_tool_result`. v1 has no tool loop.
3. **As a browser capability over the gateway kind.** Today's pattern: a capability per kind with `localOnly` and `query: true`. It gives member display and the receipt card.
4. **Isolation boundary.** A query result's model-visible part has to pass `step_result_text` (v2) / `outcome_for_model` (v1). The value-free projection, if approved, belongs there, not in the adapter.

## 5. How results flow back into workspace actions

**Producer / consumer capabilities**
- `screener.run` / `screener.runSaved` declare `produces: SYMBOLS` (`app/src/agent/capabilities/screener.js:1197,1300`).
- Consumers: `widget.addCharts {from, top≤12}` (`capabilities/workspace.js:303-328`), and `watchlist.add {from, top≤1000}` with `watchlist.create as` (`capabilities/watchlist.js:534,720-748`).
- In v2, a step's `as` binds to `{source:'lastScreen'}`, and a later `{from: alias}` resolves to it (`app/src/agent/steps.js:82-115`). The screen is re-run fresh at apply (`compose.js:1-20`), so the model never retypes tickers. First-N of an unrankable sort is refused (`compose.js:232-234`).

**Session memory.** `memory.noteResults` (`app/src/agent/memory.js:70`, called at `useAgent.js:1382-1386`) keeps the tickers of any non-local answer table, in order ("open the third one"). It holds tickers, never values (ADR-005 L7).

**Literal-ticker consumers.** `chartGrid.set` / `multiChart.*` (`board.js:976`) take literal tickers only.

**Implication.** A new query kind whose rows are symbols can feed the same `produces: SYMBOLS` / `from` mechanism without the model seeing values. The ticker list is a reference, not a figure. That is how "open charts for the top 4" already works for screens.

## 6. Constraints

**Licensing**
- Member display is cleared for all sources (owner, 2026-11-28, register :105-128).
- AI use is not cleared: T-14 R, N-16 R, T-44 U, transcripts T-43 held, tweets T-65 U.
- A composite publication (T-12) is R.
- Public-domain series (CFTC, SEC, Treasury) are A.
- Asset-quote kinds gate on an A / LA row (`asset_quotes.py`). No licensed index, commodity or crypto source is wired.

**$0.25 per-turn cap** (`turn_v2.py:37`, `budget.py:72`)
- Checked before every round against `worst_case_usd` (`budget.py:250`): request bytes as tokens, all billed as cache-write, plus `max_tokens`.
- Every byte a tool result adds is re-sent in each later round, so large query results raise every following round's worst case.
- The research call counts against the same cap (`_research_step`).
- The daily cap is `UCT_AGENT_BUDGET_USD` ($15 for all members, pending, per RESUME.md:7). At most 2 model calls per question is cited in RESUME.md:7. v2 allows up to 6 rounds (`turn_v2.py:35`).
- The W2-A2 finding: one full-catalog round's worst case was about $0.22 on Haiku 4.5 (RESUME.md:82). The index layout exists for this reason.

**Latency**
- Production model call: p50 6.4 s / p95 11.2 s (n=127, pre-#813). Later evals: p50 2.5-3.0 s, p95 3.7-7.6 s.
- Server bookkeeping: about 40 ms p50. Execution and read-back dominate (C:/w/ARCH-EVIDENCE-2026-11-28.md §7; `docs/agent/LATENCY.md:59-92`).
- `breadth_reads` has a 2.5 s deadline. The v2 step timeout is 120 s (`turn_v2.py:42`).
- Every MD-1 kind is "held-only, never starts a build" on the Agent path. Event-study member answers are built in the background and held per evening (`event_study_member.py:498`), so a cold `stats.*` compute on the turn path is new latency.

**No market values in logs.** Every Agent breadth / data log line is status-only ("never a value", `uct_agent.py:1010,1047`). ADR-005 L7 covers traces and telemetry. MD-1 §6 rule 4 forbids raw provider payloads in `data` or logs. A query layer's logs must stay value-free in the same way.

**Shared-file contention.** The integrator edits `kinds.py` and `turn.LOCAL_ONLY_ACTIONS` every wave. A separate registrar module avoids that.
