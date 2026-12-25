// app/src/components/chart/engine/runtime/collectionResults.js
//
// ─── WHAT EVERY ARRAY / MATRIX / MAP MEMBER HANDS BACK (engine 132) ─────────
//
// ONE list, read by the front end for both spellings (`matrix.copy(m)` and `m.copy()`), for a chained
// call (`m.copy().get(0, 0)`) and inside a user function. A member with no entry has no known result, so
// what is read off it is refused by name: `collectionResults.test.js` fails until it is listed here.
//
//   element   one element of the collection      self      a collection of the receiver's own type
//   number / bool / text                         numbers   an array of numbers
//   elements  an array of the elements           keys      an array of the map's keys
//   matrix    a matrix of numbers                product   `matrix.mult`: an array for an array, else a matrix
//   made      built by the call itself: its type comes from the call's `<T>` or its arguments
//   nothing   a statement
const list = (result, family, names) => names.split(' ').map((n) => [`${family}.${n}`, result])

export const COLLECTION_RESULT = Object.freeze(Object.fromEntries([
  ...list('made', 'array', 'new new_float new_int new_bool new_string new_color new_box new_line new_label new_linefill new_table from'),
  ['str.split', 'made'],
  ...list('element', 'array', 'get first last shift pop remove'),
  ...list('self', 'array', 'copy concat slice'),
  ...list('numbers', 'array', 'sort_indices abs standardize'),
  ...list('number', 'array', 'size indexof lastindexof max min sum avg range variance stdev covariance median mode '
    + 'percentile_nearest_rank percentile_linear_interpolation percentrank binary_search binary_search_leftmost binary_search_rightmost'),
  ...list('bool', 'array', 'includes every some'),
  ...list('text', 'array', 'join'),
  ...list('nothing', 'array', 'set push clear unshift fill insert reverse sort'),

  ...list('made', 'map', 'new'),
  ...list('element', 'map', 'get put remove'),
  ...list('self', 'map', 'copy'),
  ...list('keys', 'map', 'keys'),
  ...list('elements', 'map', 'values'),
  ...list('number', 'map', 'size'),
  ...list('bool', 'map', 'contains'),
  ...list('nothing', 'map', 'put_all clear'),

  ...list('made', 'matrix', 'new'),
  ...list('element', 'matrix', 'get'),
  ...list('self', 'matrix', 'copy submatrix transpose concat'),
  ...list('elements', 'matrix', 'row col remove_row remove_col'),
  ...list('matrix', 'matrix', 'sum diff pow kron inv pinv eigenvectors'),
  ...list('product', 'matrix', 'mult'),
  ...list('numbers', 'matrix', 'eigenvalues'),
  ...list('number', 'matrix', 'rows columns elements_count min max avg median mode det trace rank'),
  ...list('bool', 'matrix', 'is_square is_identity is_diagonal is_antidiagonal is_symmetric is_antisymmetric '
    + 'is_triangular is_stochastic is_binary is_zero'),
  ...list('nothing', 'matrix', 'set fill add_row add_col reverse swap_rows swap_columns reshape sort'),
]))
