// app/src/components/chart/builder/editor/nearestName.js
//
// The name a misspelled one is closest to, for every "Did you mean" the Code tab says.

/** Edits between two short names (insert, delete, replace), stopping early past `max`. */
function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i]
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = row
  }
  return prev[b.length]
}

/** The name nearest to `name` among `names`, or null: within two edits, and always fewer than the name has letters (any
 *  one-letter name is one edit from every other). */
export function nearest(name, names) {
  const low = name.toLowerCase()
  let best = null
  let bestD = Math.min(3, low.length)
  for (const n of names) {
    const d = distance(low, n.toLowerCase(), 2)
    if (d < bestD) { best = n; bestD = d }
  }
  return best
}
