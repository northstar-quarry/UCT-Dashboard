/**
 * DEV-ONLY (Breadth demo data). A small seeded PRNG so every synthetic series is
 * identical on every load: mulberry32 for uniforms, Box-Muller for normals.
 */

/** A deterministic uniform [0, 1) generator. */
export function mulberry32(seed) {
  let a = seed >>> 0
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A string → 32-bit seed (FNV-1a), so each symbol / key gets its own stream. */
export function hashSeed(str) {
  let h = 0x811C9DC5
  const s = String(str)
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** { uniform(), normal(), pick(arr) } over one seeded stream. */
export function rng(seed) {
  const u = mulberry32(typeof seed === 'number' ? seed : hashSeed(seed))
  let spare = null
  const normal = () => {
    if (spare != null) { const s = spare; spare = null; return s }
    let a = 0
    let b = 0
    while (a === 0) a = u()
    while (b === 0) b = u()
    const m = Math.sqrt(-2 * Math.log(a))
    spare = m * Math.sin(2 * Math.PI * b)
    return m * Math.cos(2 * Math.PI * b)
  }
  return { uniform: u, normal, pick: (arr) => arr[Math.floor(u() * arr.length)] }
}

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
export const sigmoid = (x) => 1 / (1 + Math.exp(-x))
export const round = (v, d = 0) => {
  if (v == null || !Number.isFinite(v)) return null
  const f = 10 ** d
  return Math.round(v * f) / f
}
