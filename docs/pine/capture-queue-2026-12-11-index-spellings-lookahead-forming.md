# Capture queue: Q-IDX-1 (index spellings) and Q-LAF-1 (lookahead_on, the forming bar), 2026-12-11

Owner of the queue: the TradingView rig. Builder: ENGINE. Requested by lane G's set-A eval gaps (dev evidence:
breadth-001, event_memory-005). ⛔ NOT RUN YET. Both rows are refused BY NAME in the engine until they are captured;
nothing is inferred.

## Q-IDX-1: `INDEX:SPX` / `INDEX:NDX` (probe `tools/visual_conformance/probes/vw-index-spellings.pine`)

Today the engine refuses `INDEX:SPX` and `INDEX:NDX` as `other-symbol:unspelled`: the only witnessed S&P spelling is
`SP:SPX` (`requestWitnesses.json`, rs-spx-daily-*-2026-11-15). The capture settles whether TradingView answers the
`INDEX:` spellings at all, and whether they equal `SP:SPX` / `NASDAQ:NDX` on every bar.

| capture | chart | why |
|---|---|---|
| `vw-index-spellings-spy-1d` | AMEX:SPY 1D, from the listing | the base case, decades of history |
| `vw-index-spellings-rddt-1d` | NYSE:RDDT 1D, from the listing | a short history, a second exchange |

Grading: I01 vs I02 and I03 vs I04 on every bar. Equal on every bar: the `INDEX:` spelling becomes a witness row that
reads the same series (one data edit). Different, or `na` (no such ticker): it stays refused, with that reason.

## Q-LAF-1: `lookahead_on`, the newest bar while it forms (probe `vw-lookahead-on-forming.pine`)

The runtime lane serves `lookahead_on` only where the host read the timeframe (a weekly / monthly period, witnessed on
`vw-request-htf-alignment-spy-1d-2026-10-02`). Every other look-ahead read is refused by name (`runtime:request`, "the
realtime half of this alignment is not measured yet", `pineRuntimeFrontend.js`), because what the newest bar shows
while it is still forming has never been captured. event_memory-005 uses the tuple form at `"D"` on a daily chart
(L04-L07).

| capture | chart | when |
|---|---|---|
| `vw-lookahead-on-forming-spy-1d-rth` | AMEX:SPY 1D | mid-session, the newest bar forming (`newestBarIsForming: true`) |
| `vw-lookahead-on-forming-spy-1d-close` | AMEX:SPY 1D | after the close, the same day |
| `vw-lookahead-on-forming-rddt-1d-rth` | NYSE:RDDT 1D | mid-session |

Keep the newest 30 bars in each capture. Grading: L01-L07 on every bar, and the newest bar mid-session against the same bar after
the close. The rule the two show is built for the forming bar. Until then the refusal stays.
