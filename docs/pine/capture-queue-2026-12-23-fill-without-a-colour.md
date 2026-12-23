# Capture queue: a fill without a colour, 2026-12-23

ANSWERED the same day for every version of Pine; not served yet (the colour unit). 14 collected scripts write `fill(a, b)` and
name no colour, and the bar-by-bar run refuses it by name (U19 in `pine-presentation-spec.md`). The answers are the study's own
defaults (`study.filledAreaDefaults` in the captures), the same for two plots, two levels and a fill with a title.

| version | colour | transparency | with `transp = 40` | evidence |
|---|---|---|---|---|
| v6 | `#2962ff` | none (solid) | | `hist-check-80-rddt-1d-2026-12-22.json` |
| v5 | `#2962ff` | 0 | | read on the page (AMEX:SPY 60), no capture file |
| v4 | `#2196F3` | 90 | same colour, 40 | `hist-check-81-rddt-1d-2026-12-22.json` |
| v3 | `#3BB3E4` | 90 | same colour, 40 | read on the page (AMEX:SPY 60), no capture file |
| v2 | `#3BB3E4` | 90 | same colour, 40 | `hist-check-82-rddt-1d-2026-12-22.json` |
| v1 (no version line) | `#3BB3E4` | 90 | same colour, 40 | read on the page (AMEX:SPY 60), no capture file |

The scripts are `tools/visual_conformance/probes/hist-check-{80,81,82}.pine`.
