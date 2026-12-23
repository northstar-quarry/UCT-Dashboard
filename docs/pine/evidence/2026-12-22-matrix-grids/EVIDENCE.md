# Engine 132: every `matrix.*` operation (2026-12-22)

## 1. The readings, and how each grades

NYSE:RDDT 1D, 692 bars from the listing, read on TradingView on 2026-12-22. Graded by the vendor harness on the
runtime-on lane at its own tolerance (relative 1e-9); the rows are in `runs/runtime-on.json` and `runs/production.json`.
The production lane has the bar-by-bar pane off, so it refuses all of them there, as it does every script that needs the pane.

| capture | what it reads | runtime-on |
|---|---|---|
| `grid-check-1-rddt-1d-2026-12-22` | the first 19 operations in ordinary use | MATCH, 31 plots |
| `grid-check-2-rddt-1d-2026-12-22` | the rest, `for row in m`, `for [i, row] in m` | MATCH, 43 plots |
| `grid-check-3-rddt-1d-2026-12-22` | `na` cells, empty matrices, left-out arguments, defaults | MATCH, 26 plots |
| `vw-w6-forin-matrix-rddt-1d-2026-11-16` | `for row in m` | MATCH, 4 plots (refused before) |
| `one-sided-gaussian-…-loxx-rddt-1d-2026-11-14` | a community script that uses a matrix | MATCH, as before |

The same script's SPY reading (`…-spy-1d-2026-11-17`) is INCONCLUSIVE, as in the committed snapshot: its chart does not
start at the listing.

`runtime/__tests__/matrixOperations.test.js` asks for more than the harness does: the same double on every bar of every
plot, except `A27` (`array.stdev`, not a matrix operation, 6e-12 apart).

## 2. Which algorithm

The textbook formulas agree with TradingView only to the last digit or two. These agree on every bit of all 692 bars:

| operation | algorithm | a formula that is not exact |
|---|---|---|
| `det`, `inv` | LU with row pivoting | cofactors: 367 of 692 bars for the 3×3 determinant |
| `pinv` | `Aᵀ · (A · Aᵀ)⁻¹` through the same LU | singular values: 4 of 692 |
| `eigenvalues`, `eigenvectors` | symmetric: three diagonals (Householder), then implicit QL, largest first | |

TradingView answers that the identity matrix is antisymmetric (B38). That is reproduced.

## 3. What still stops by name

The list is the header of `runtime/matrices.js`; the questions are in `docs/pine/capture-queue-2026-12-22-matrix.md`.
The two that a script is most likely to meet: `eigenvalues` / `eigenvectors` of a matrix that is not symmetric, and
`eigenvectors` past 2×2, where the sign of each vector is a convention read on a 2×2 only.

## 4. Admission: not done here

`collections:matrix` is written in `api/data/pine_runtime_allowlist.json` with its evidence and `admitted: false`, so a
matrix script is still held for members. `tools/pine_coverage/stamp_admission.py` stamps a row only when the committed
runtime-on snapshot was graded at today's engine; that snapshot is at 118, and regrading it needs the library store and the
licence-held captures, which this machine does not have. On one that does:

1. `python tools/vendor_harness/regenerate_snapshots.py --store <dir>`
2. in the row: `"status": "conformant"`, `"admitted": true`
3. `python tools/pine_coverage/stamp_admission.py collections:matrix`
4. in `tests/test_pine_capability_admission.py`: the admitted list, `UNADMITTED_CAP`, and `test_C1_a_matrix_or_map_script_is_withheld`
5. for the assistant: a line for `collections:matrix` in `pine_authoring.CAPABILITY_WORDS` with its value case
   (`tools/value_record.py`; `tests/test_value_cases_capabilities.py` asks for both), then regenerate its reference
   (`WRITE_ASSISTANT_PINE_REFERENCE=1`, `assistantPineReference.test.js`), which then lists every `matrix.*` name

On the way: the gate counted our own `Grid Check` probes as community scripts. They are now named as ours
(`rollout_gate.PINE_PROBE_PREFIXES`).
