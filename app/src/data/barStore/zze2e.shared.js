// REVIEW SCRATCH (never merged): random member sessions across a minute roll, through the page's real pool, store and prefetch. Two linked
// charts (1m, 5m), a list; hovers, typed names, arrow keys with rows ahead, clicks, a broken stream, slow answers. Every 10 ms each
// chart on screen is judged against the server's own candles (zzpress.shared `faults`).
import { vi } from 'vitest'
import { Stream, Real, boot, name, faults, tick } from './zzpress.shared'
import { OPEN } from './testing/fakeBarsServer'

export function rng(seed) { let s = seed % 2147483647; if (s <= 0) s += 2147483646; return () => { s = (s * 48271) % 2147483647; return s / 2147483647 } }

export async function session(V, seed, { ms = 20_000 } = {}) {
  const r = rng(seed * 7919 + 13), u = (a, b) => a + r() * (b - a), pick = (a) => a[Math.floor(r() * a.length)], chance = (p) => r() < p
  const slow = chance(0.2), broken = chance(0.25), trades = seed % 2 === 0
  const m = 5 * Math.floor(u(8, 60)) + (chance(0.5) ? 0 : Math.floor(u(1, 5)))     // half of the rolls are a 5m roll too
  const roll = (OPEN + m * 60) * 1000
  Stream.am = Math.round(u(100, 1500)); Stream.first = 'newest'
  // (how soon each name trades in a new minute: most at once, some after half a second, some after seconds)
  Stream.lagOf = (sym) => { const h = [...sym].reduce((x, c) => (x * 31 + c.charCodeAt(0)) % 9973, seed) % 100; return h < 60 ? 100 : h < 85 ? 200 + (h % 8) * 100 : 1000 + (h % 4) * 900 }
  // (V.real: the server as bars-api answers around a roll: a name's row a little after its minute bar, the market's first ones before)
  if (V.real) { const store = 150 + (seed * 37) % 350; Real.market = 350 + (seed * 53) % 250; Real.dev = seed % 3 !== 0; Real.lagOf = (sym) => Math.max(Real.market, Stream.am + store + ([...sym].reduce((x, c) => x + c.charCodeAt(0), 0) % 5) * 60) }
  let n = 0
  Stream.rttOf = () => { n++; return slow && chance(0.3) ? u(400, 1500) : u(60, 260) }
  vi.setSystemTime(roll - 400_000)
  Stream.rtt = 120
  const w = boot({ ...V })
  const TFS = ['1', '5'], S = { session: w.session }
  const list = Array.from({ length: 10 }, () => name())
  const lat = new Map(), half = new Map()                       // (V.real: an answer is made half of its way there)
  const latOf = () => (slow && chance(0.25) ? u(400, 1500) : u(40, 220))
  const step = async () => {
    for (const c of w.server.open()) { if (!lat.has(c)) { const d = latOf(); lat.set(c, Date.now() + d); half.set(c, Date.now() + d / 2) } if (Date.now() >= half.get(c)) w.make(c); if (Date.now() >= lat.get(c)) c.respond() }
    await w.server.flush(12); Stream.rtt = Math.round(Stream.rttOf()); await tick(10)
  }
  // the copies were read a while ago (some rows never)
  for (const s of list.slice(0, 8)) for (const tf of TFS) w.pf.prefetchBars([s], tf, { urgent: true })
  for (let i = 0; i < 60; i++) await step()
  const chart = new Map()                                      // tf -> { key, off, at }
  const out = { wrong: 0, wrongMs: 0, missing: 0, missingMs: 0, lacksMs: 0, staleMs: 0, staleMax: 0, staleN: 0, presses: 0, atOnce: 0, wait: [], bad: [], most: 0, left: 0, end: [], shownMs: 0 }
  const show = (tf, sym) => {
    const key = w.key(sym, tf), old = chart.get(tf)
    if (old?.key === key) return
    chart.set(tf, { key, sym, at: Date.now(), off: w.store.subscribe(key, () => {}, S), painted: false })
    old?.off()
  }
  const gen = new Map()
  const press = (sym, how) => {
    out.presses++
    for (const tf of TFS) {
      const g = (gen.get(tf) || 0) + 1; gen.set(tf, g)
      const p0 = Date.now()
      const done = () => { if (gen.get(tf) !== g) return; const d = Date.now() - p0; out.wait.push(d); if (d === 0) out.atOnce++; show(tf, sym); chart.get(tf).how = how }
      w.pf.prepareForDisplay(sym, tf, {}).then(done, done)
    }
  }
  vi.setSystemTime(roll - Math.round(u(9_000, 14_000)))
  press(list[0], 'first'); for (let i = 0; i < 80; i++) await step()
  let at = 0, ahead = [], sel = 0
  const log = []
  const setAhead = () => { const next = [1, 2].map((d) => list[(sel + d) % list.length]); const un = next.flatMap((s) => TFS.map((tf) => w.store.watchLive(w.key(s, tf), S))); for (const f of ahead) f?.(); ahead = un; for (const tf of TFS) w.pf.prefetchBars([next[0]], tf, { urgent: true }) }
  const plan = []                                              // [when, fn]
  const later = (d, fn) => plan.push([Date.now() + d, fn])
  const act = {
    hover: () => { const s = pick(list); log.push([Date.now() - roll, 'hover', s]); for (const tf of TFS) w.pf.prefetchBarOnIntent(s, tf); if (chance(0.35)) later(u(130, 900), () => { log.push([Date.now() - roll, 'click', s]); press(s, 'click') }) },
    sweep: () => { const k = 2 + Math.floor(u(0, 5)), gap = u(130, 500), from = Math.floor(u(0, 9)); for (let i = 0; i < k; i++) later(i * gap, () => { const s = list[(from + i) % list.length]; log.push([Date.now() - roll, 'sweep', s]); for (const tf of TFS) w.pf.prefetchBarOnIntent(s, tf); if (i === k - 1 && chance(0.7)) later(u(130, 700), () => { log.push([Date.now() - roll, 'click', s]); press(s, 'click') }) }) },
    type: () => { const s = pick(list), via = pick(list), gap = u(70, 260), k = 2 + Math.floor(u(0, 3))
      for (let i = 0; i < k; i++) later(i * gap, () => { const T = i === k - 1 || chance(0.7) ? s : via; if (V.guess) for (const tf of TFS) w.pf.tailAhead(T, tf, { lane: 'guess' }); if (i === k - 1) for (const tf of TFS) w.pf.tailAhead(s, tf, { lane: 'typed' }) })
      later(k * gap + u(20, 500), () => { log.push([Date.now() - roll, 'enter', s]); press(s, 'enter') }) },
    arrow: () => { const k = 1 + Math.floor(u(0, 5)), gap = u(120, 420); for (let i = 0; i < k; i++) later(i * gap, () => { sel = (sel + 1) % list.length; log.push([Date.now() - roll, 'arrow', list[sel]]); press(list[sel], 'arrow'); setAhead() }) },
    cut: () => { if (!broken) return; const es = pick(Stream.open()); if (!es) return; es.closed = true; log.push([Date.now() - roll, 'cut']); setTimeout(() => es.onerror?.(), u(10, 600)) },
    wait: () => {},
  }
  const t0 = Date.now()
  let next = t0, bad = null
  while (Date.now() - t0 < ms) {
    // (busier around the roll)
    if (Date.now() >= next && Date.now() - t0 < ms - 5_000) { act[pick(['hover', 'hover', 'sweep', 'sweep', 'type', 'type', 'arrow', 'arrow', 'cut', 'wait'])](); const near = Math.abs(Date.now() - roll) < 3500; next = Date.now() + (near ? u(120, 900) : u(300, 2500)) }
    for (let i = 0; i < plan.length; i++) if (plan[i][0] <= Date.now()) { const [f] = plan.splice(i--, 1); f[1]() }
    if (trades && Date.now() % 150 < 10) for (const c of chart.values()) w.candle.tick(c.sym, 10.1 + (Math.floor(Date.now() / 100) % 50) / 1000, Date.now())
    await step()
    out.most = Math.max(out.most, Stream.open().length)
    for (const [tf, c] of chart) {
      const f = faults(w, c.key, tf)
      out.shownMs += 10
      if (f.wrong.length) { out.wrongMs += 10; if (!c.w) { c.w = true; out.wrong++; bad = { seed, tf, how: c.how, sinceShown: Date.now() - c.at, sinceRoll: Date.now() - roll, sym: c.sym, wrong: f.wrong, am: Stream.am, ms: 0, log: log.filter((l) => l[2] === c.sym || l[1] === 'cut').slice(-6) }; out.bad.push(bad); c.rec = bad } c.rec.ms += 10 } else c.w = false
      if (f.missing.length) { out.missingMs += 10; if (!c.m) { c.m = true; out.missing++; out.bad.push({ seed, kind: 'missing', tf, how: c.how, sinceShown: Date.now() - c.at, sinceRoll: Date.now() - roll, missing: f.missing, log: log.filter((l) => l[2] === c.sym || l[1] === 'cut').slice(-6) }) } } else c.m = false
      if (f.lacks.length) out.lacksMs += 10
      if (f.stale) { out.staleMs += 10; if (!c.st) out.staleN++; c.st = (c.st || 0) + 10; out.staleMax = Math.max(out.staleMax, c.st); if (c.st === 400) out.bad.push({ seed, kind: 'stale', tf, how: c.how, sinceShown: Date.now() - c.at, sinceRoll: Date.now() - roll, stale: f.stale, log: log.filter((l) => l[2] === c.sym || l[1] === 'cut').slice(-6) }) } else c.st = 0
    }
  }
  // the member only watches for 25 s: what is still wrong, and what is still open?
  for (const f of ahead) f?.(); ahead = []
  for (let i = 0; i < 2500; i++) await step()
  for (const [tf, c] of chart) { const f = faults(w, c.key, tf); if (f.wrong.length || f.missing.length) out.end.push({ seed, tf, ...f }) }
  out.left = Stream.open().length
  for (const c of chart.values()) c.off()
  w.store.dispose?.()
  return out
}
