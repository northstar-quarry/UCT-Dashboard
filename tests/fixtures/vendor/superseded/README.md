# Readings TradingView no longer gives

True readings of their day, kept as evidence and graded by nothing. A file comes here only when the same script, read again, gives another
answer; the newer reading is the fixture.

| Reading | Read again as | What changed |
|---|---|---|
| `vw-call-site-history-{rddt,spy}-1d-2026-10-01` | `harness/hist-check-18-rddt-1d-2026-12-22` | the same rule, rows C01, C02, H04 and D01; every other row reads the same in both |
| `vw-cond-window-extremes-{rddt,spy}-1d-2026-10-02` | `harness/hist-check-9-rddt-1d-2026-12-22` | `ta.highest` / `ta.lowest` in a block that skips bars: then a ring of n + 1 cells, now the last n runs (`docs/pine/evidence/2026-12-22-history-per-run/EVIDENCE.md`) |
