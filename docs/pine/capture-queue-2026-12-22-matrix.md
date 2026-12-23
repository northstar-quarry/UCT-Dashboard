# Capture queue: engine 132 (`matrix.*`), 2026-12-22

What still stops the run by name because no TradingView reading settles it. One line that errors stops the whole script,
so the rows marked "alone" go on a chart one at a time, and the error text is the reading.

| id | question | engine today |
|---|---|---|
| Q-MX-1 | `eigenvectors` of a symmetric 3×3 and 4×4, and of a 2×2 whose off-diagonal is negative: which way does each vector point? | 2×2 served, larger stops |
| Q-MX-2 | `eigenvalues` / `eigenvectors` of a matrix that is not symmetric: the order, and what complex ones give | stops |
| Q-MX-3 | `sort` where two different rows hold the same value in the column, both directions | stops |
| Q-MX-4 | `na` cells in `mult`, `diff`, `inv`, `trace`, `rank`, `mode`, `pow`, `kron`, `sort`, and `sum` with an `na` number | stops |
| Q-MX-5 | `pinv` and `rank` of a matrix with dependent rows; `inv` of a nearly singular one | `rank` served unless rounding decides; the others stop |
| Q-MX-6 | `is_antisymmetric` of `[[1, 2], [-2, 1]]`; `is_stochastic` where only the rows, or only the columns, add up to 1 | stops |
| Q-MX-7 | a matrix changed while `for row in m` walks it (a cell, a row added), and a write to `row`: does it reach the matrix? | refused at build |
| Q-MX-8 | `pow(0)`; `min` of a matrix of `na`; an empty matrix in each reduction; a zero-length `row` / `col`; an empty `submatrix` or `fill` | stops |
| Q-MX-9 (alone) | the error text for: an index outside the matrix, `add_col` of the wrong size, `det` of a 2×3, sizes that do not fit in `mult`, `sum`, `concat`, `reshape`; `matrix.new<float>(na, 2)` | stops |
