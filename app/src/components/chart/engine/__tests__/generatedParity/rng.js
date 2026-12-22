// The one random source of the generated-script hunt (mulberry32): a seed IS the script, on every machine.
export function rngOf(seed) {
  let s = seed >>> 0
  const next = () => {
    s = (s + 0x6D2B79F5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1))
  const pick = (xs) => xs[Math.floor(next() * xs.length)]
  const chance = (p) => next() < p
  /** one of `{key: weight}` */
  const weighted = (table) => {
    const rows = Object.entries(table)
    let at = next() * rows.reduce((n, [, w]) => n + w, 0)
    for (const [k, w] of rows) { at -= w; if (at < 0) return k }
    return rows[rows.length - 1][0]
  }
  return { next, int, pick, chance, weighted }
}
