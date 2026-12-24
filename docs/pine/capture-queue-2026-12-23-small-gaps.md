# Capture queue: small gaps, 2026-12-23

Six scripts of our own for a daily chart (RDDT). All answered: the first five served in engine 144, the last in engine 146.

## Answered: `hist-check-106` (v5), `-107` (v6), `-108` (v6), `-109` (v5), `-130` (v5), all `-rddt-1d-2026-12-23.json`

| lines | reading |
|---|---|
| 106 a1-a4, a9 | `ta.pivothigh` / `ta.pivotlow` with no bars on one side: at least as high (low) as the bars before, strictly beyond the bars after |
| 106 a7, a8 | their arguments by name, in any order |
| 106 d1-d4 | v5: a `switch` or an `if` with no other arm is `na` on the bars nothing matches, a true / false, an object, a colour and a text alike |
| 107 | a list in a record's field called as a statement; a drawing in one arm of `?:`, kept, thrown away or in a function |
| 108 | a line that is only `cond ? x : y` is thrown away whole, whatever its arms do, unless it is the last line of a block whose value it is. A plain call on a line of its own runs |
| 109 a1-a6, a10-a13, a15-a19 | v5: a comparison with a missing side is `na`: written out, named, through a `switch`, an `if`, a choice, a list and a function, a bar later, compared again, and `NaN` in print |
| 109 a7-a9, a20 | `not` of it is true; `and`, `or` and a test read it as false |
| 109 a14 | a crossing whose own bar has a missing side is `na`; after a missing bar it goes by the last pair known (engine 142) |
| 109 a21 | the first bar, whose bar before is missing: `na` |
| 130 a1-a6 | a function's loop reads the past of a global at its counter, in a block of the loop and past a `break` |
| 130 b1-b5 | called on some bars only, it reads what the earlier calls found, a bar without a call holding the last one's, also for a global given its value once |

Refused by name: a pivot with no bar on either side; `ta.linreg` read ahead of the bar (106 b3).

## Answered: `hist-check-132` (v6), `hist-check-132-rddt-1d-2026-12-23.json`

`tools/visual_conformance/probes/hist-check-132.pine`, NYSE:RDDT 1D from the listing, no settings: every plot, line and label.
A drawing in one arm of `?:` given to a name with `:=` inside a function, on a test that changes from bar to bar: it is made on
exactly the bars its arm is taken (a1: the bars that close above their open), whether a name of the function or its parameter
decides (a2), one drawing or the other where both arms make one, inside an `if` too (a3). 1 line and 32 labels at the last bar.
It answers Q-A6-1 (`capture-queue-2026-11-20-a6-arm-draw.md`).
