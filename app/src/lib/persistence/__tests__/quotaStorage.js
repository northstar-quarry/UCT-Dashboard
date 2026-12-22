// A localStorage fake with a QUOTA, for the full-store rails (2026-12-22). Counts key + value chars like the browsers
// do, and throws what Chrome throws when a write does not fit (name QuotaExceededError, legacy code 22).

export function quotaError() {
  const e = new Error('The quota has been exceeded.')
  e.name = 'QuotaExceededError'
  e.code = 22
  return e
}

export function quotaStorage(limit) {
  const m = new Map()
  let used = 0
  let keys = null            // key(i) snapshot, dropped on every change
  const s = {
    get length() { return m.size },
    key(i) { if (!keys) keys = [...m.keys()]; return i >= 0 && i < keys.length ? keys[i] : null },
    getItem(k) { k = String(k); return m.has(k) ? m.get(k) : null },
    setItem(k, v) {
      k = String(k); v = String(v)
      const prev = m.has(k) ? k.length + m.get(k).length : 0
      if (used - prev + k.length + v.length > limit) throw quotaError()
      if (!m.has(k)) keys = null
      m.set(k, v)
      used += k.length + v.length - prev
    },
    removeItem(k) {
      k = String(k)
      if (!m.has(k)) return
      used -= k.length + m.get(k).length
      m.delete(k)
      keys = null
    },
    clear() { m.clear(); used = 0; keys = null },
    get used() { return used },
    snapshot() { return new Map(m) },
  }
  return s
}

/** Fill `ls` to the brim: `n` entries per ticker prefix (oldest first by `t`), then pad with tmeta until a write fails. */
export function fillWithTickerCaches(ls, { n = 300, t0 = Date.now() - 60 * 60 * 1000 } = {}) {
  const meta = (i) => JSON.stringify({ t: t0 + i, d: { name: `Company ${i}`, sector: 'Technology', industry: 'Semis', theme: null, exchange: 'XNAS' } })
  const ipo = (i) => JSON.stringify({ t: t0 + i, d: { list_date: '2001-01-01', first_trade_final: true } })
  for (let i = 0; i < n; i += 1) { ls.setItem(`tmeta:S${i}`, meta(i)); ls.setItem(`tipo:S${i}`, ipo(i)) }
  for (let i = n; ; i += 1) {
    try { ls.setItem(`tmeta:S${i}`, meta(i)) } catch { break }
  }
  // the last few chars: one-char pads until not even that fits
  for (let i = 0; i < 500; i += 1) { try { ls.setItem(`tmeta:P${i}`, JSON.stringify({ t: t0, d: { name: 'x' } })) } catch { break } }
  return ls
}
