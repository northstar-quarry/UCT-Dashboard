# trend-lines-supports-and-resistances: its drawings are the run's, and they are TradingView's (2026-12-18)

Ask (owner, in session): the script was killed at the engine-115 snapshot regen (newly admitted by `method-def`, its
drawings not carried). Find every wall and make it draw, or say why not.

## 1. The answer

At engine 118 the runtime lane builds the whole script, the member door mints its RUN HALF, and on two captures taken
2026-12-18 with the x table the run's drawings equal TradingView's field by field:

| capture | plots | objects v2 | x |
|---|---|---|---|
| `trend-lines-supports-and-resistances-rddt-1d-2026-12-18` | MATCH | MATCH, 64 graded fields | 16 of 16, exact bar |
| `trend-lines-supports-and-resistances-spy-1d-2026-12-18` | MATCH | MATCH, 69 graded fields | 15 of 15, exact bar |

The two older captures (2026-09-28 RDDT, 2026-10-03 SPY: no x table) grade MATCH runtime-on as well; they are history
and admit nothing.

## 2. The walls, in the order they were met

| wall | engine | what changed | witness |
|---|---|---|---|
| `for [i, v] in f(...)`: the walked collection is a call's result | 116 | read once into the loop's own list | probe `vw-forin-call-result`, RDDT and SPY: MATCH |
| a function whose body holds `for i = a to b` had no type | 116 | the loop line is not a binding of `i` | the same probe (`f` fills a list in a loop) |
| `x = c ? na : line.new(...)` in a function body | 117 | ELSE arm line / box, and such a declaration in a function body | probe `vw-else-arm-draw-objects`, RDDT and SPY: MATCH |
| the arm's arguments read a record's field and `array.get(str.split(...), 0)` | 118 | a field read and a read-only collection call are reads | this script's captures |
| `id.mainLine.get_x1()`: a drawing member on a field path | 118 | the run reads it; it was handed to the columnar resolver (`pine:builtin`) | this script's captures |
| `extend = "r"` (Pine's own value of `extend.right`, built from a setting's first letter) | 118 | recorded as `right`, as TradingView records it | line #2 of both captures: vendor `right` |

`array.slice` storage sharing (probe `vw-forin-call-slice-arg`) was expected to be a wall and is not one for this script:
its slices are read and dropped before the sliced list is written again on a later bar.

## 3. Why a record on the allowlist, and what it admits

The host object program carries none of the script's six drawing steps (they sit in loops it cannot read), so there is
nothing of the host's for the run half's object rail to compare: `run-half:no-comparable-objects`. Such a run half is drawn
only on recorded evidence (`runHalfRailSeam.js`, `runtime_definitions.run_half_entry_admits`): two distinct captures, each
MATCH with objects v2 MATCH and the runtime pane on. The record in `api/data/pine_runtime_allowlist.json` is that evidence.
Every capability the script uses is admitted.

## 4. DRAW-1, and the production lane

The production snapshot is graded with the runtime DARK, so this script grades DIVERGE there: its plots are the host's and
its drawings are withheld by name. A kill would take the run half away and leave exactly that picture. The DRAW-1 scan
frees it by a named rule (`DRAW1_RUN_HALF_EXEMPT_SLUGS`: an admitting run-half record AND every committed runtime-on capture
MATCH), with controls; owner ruling in session.

## 5. How the captures were taken

The session-owned rig (`batch_capture.py run --channel chrome`, layout `B8PyGuX3`, signed in already), 2026-12-18:
2/2 CAPTURED, each `cleanup.ok`, compiled script redacted, promoted with packet `176bed3022b6`.
