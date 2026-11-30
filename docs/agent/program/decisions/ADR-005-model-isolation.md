# ADR-005 — Model isolation for UCT-derived data (breadth, ratings)

- **Status:** accepted 2026-11-01 (agent-lead). Owner policy: strict isolation, member-direct display only, with no relaxation until a separately reviewed interface is approved.
- **Raised by:** agent-md's finding on #596. The gateway's `model_isolated` refusal trusts a **caller-asserted** `purpose`, so on its own it is not proof (owner rule: "do not consider gateway-only refusal sufficient proof").

## The rule

Raw values of `model_isolated` kinds must never enter anything the model sees. Today those kinds are `breadth.current` (including the NH/NL measures) and `ratings`. The model must not see them in:
- prompts;
- tool results or op outcomes;
- conversation history or replay;
- summaries or titles;
- planner context;
- memory;
- traces or telemetry visible to the model;
- any alternate serialization.

They may only be shown to the member directly. Research, scan, and any composition that needs protected values are refused.

## Layers (defence in depth; no single layer is the proof)

| # | Layer | Mechanism | Owner | When |
|---|---|---|---|---|
| L1 | Gateway | **Dormant by default:** isolated kinds are refused server-side for every purpose unless armed **per kind** (2026-11-14, owner decision D9: no single switch may arm several features): the kind is listed in `UCT_AGENT_ISOLATED_KINDS` AND in `UCT_AGENT_DATA_KINDS`, with `UCT_AGENT_ISOLATED=1` as a master switch that can turn all of them off but arms none by itself (all default off; each kind's activation is a separate owner decision), so their security never rests on the browser-supplied `purpose`. When active: only `purpose: "answer"` (#588). | agent-lead | in place |
| L2 | Envelope marker | Envelopes of isolated kinds carry `isolated: true` (additive MD-1 field) | agent-lead (`gateway.py`) | before the first caller |
| L3 | Caller allowlist | Only an allowlisted capability module may call `readData` with an isolated kind. A static rail fails on any other caller. | agent-qa (rail), agent-lead (allowlist) | before the first caller |
| L4 | Local-result boundary (server) | Every action of an allowlisted capability is in `turn.LOCAL_ONLY_ACTIONS`, and its outcome rows are recorded `local: true`. History then replays only `LOCAL_RESULT_NOTE`, never the values (`turn.is_local_row` / `outcome_for_model`, as `breadth.show` does today). | agent-lead (`turn.py`) | with the first caller |
| L5 | Model-path refusal (browser) | The turn-request serializer (`agentClient`) drops any object marked `isolated: true` from `context`, `history` or `memory`, and records the drop (content-free). | agent-lead | before the first caller |
| L6 | Model-path refusal (server) | `turn.run_turn` refuses (or strips, fail closed) a request whose context or history carries the `isolated` marker. | agent-lead | before the first caller |
| L7 | Memory and traces | `memory.js` holds tickers and labels, never values. **Traces and telemetry** (`trace.js` turns, apply traces, `/api/agent/record` telemetry fields) carry phase names and kinds only, never values. The member's own stored transcript (the `/record` outcome text and views that restore their screen) MAY hold the values they were shown, and is railed **never replayed** to the model (L4). Ruling on QA F-13. | agent-lead + agent-qa (rails) | rails in place (#603) |

## Gates

1. **#596** (the kinds themselves) may be integrated once agent-qa proves that today's exposure is nil:
   - no non-test caller;
   - every model-visible serializer is railed against the marker / local-result boundary as **forward rails**, which fail when a caller is wired without L2–L7.
2. **The first capability that reads an isolated kind** is not integrated until L2–L7 are in place and QA's rails pass with that capability wired.
3. **Any relaxation** (for example a reviewed interface that gives the model derived, non-raw signals) needs a new ADR and the owner's explicit approval.

## Amendment 2026-11-29: the per-source licensing authority for AI processing (owner, licensing Option 2)

**Decision.** The owner chose licensing Option 2, typed in AUDIT's terminal. Verbatim, 2026-11-29:

> "I confirm that we have the necessary permissions for UCT Agent to access, process, and reason over our financial data using AI. I choose Option 2. Update the licensing register to reflect my authorization for the covered sources."

- **It is recorded as an owner answer, quoted and dated.** It appears in the licensing register's section of that date (`docs/terminal-research/09-security-licensing-cost/licensing-register.md`), and in `api/services/provider_licensing_class.py`'s `ai_processing` rows:

| Vendor | Register row | Class |
|---|---|---|
| Massive | T-14 | LA |
| FMP | T-44 | LA |
| Finnhub | T-54 | LA |

**What this amendment is.** It is the **per-source authority** that `api/services/uct_agent/study/policy.py` requires before any `AI_USE` entry leaves `none` ("the new ADR (ADR-005 §Gates 3) plus a licensing-register row first"). For a source whose vendor has an `ai_processing` row, this amendment and that row are the authority the change cites.

**What it does not change.**

1. **No switch moves here.** Every `AI_USE` entry stays `none` until its own PR. Each such PR:
   - changes **one source**;
   - cites this amendment and its register row;
   - keeps `project_for_model` the only model-facing door;
   - carries its own tests and AUDIT review.
2. **The rule above is unchanged for the model-isolated kinds** (`breadth.current`, including NH/NL, and `ratings`). Relaxing either one is still Gate 3's own decision for that kind, with L1–L7 in place.
3. **The Agent stays admin-only** until the owner authorizes otherwise.
4. **Not covered:**
   - copyrighted TEXT (register X-14a: transcripts T-43 / T-58, tweets T-65);
   - FMP call transcripts (T-43 / ESC-11);
   - the FRED terms via AlphaVantage commodities (T-59 / ESC-15).

   These are open owner questions, and their sources stay `none`.
5. **Member display, external publication and attribution** keep their own register rows, unchanged.

## Known findings (QA, #596 isolation proof)

- **F-11** (latent): `turn._row_actions` treats an answered row with no `actions` as `[]`, so it would be replayed. No browser path omits `actions` today. QA pins it as a strict known finding. A lead hardening PR after the release candidate will treat such rows as unreadable (fail closed).
- **F-12**: `stock.compare` shows the UCT composite rating from `/api/research/compare`, outside MD-1, so L3 can't see it. This is existing pre-program behaviour. The value sits only in the stored table, never in replayed outcome text, and that is railed end to end. Routing it through `ratings`, or making `stock.compare` local-only, changes live behaviour and needs an owner decision.

## Not done here

Purpose derived on the server, rather than asserted by the caller, can't prove isolation: the server can't see where a browser takes a value after `/api/agent/data`. L4–L6 put the guarantee on the model path instead.
