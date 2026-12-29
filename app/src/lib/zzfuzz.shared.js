// REVIEW SCRATCH (never merged): the pool against a server that behaves as api/routers/stream.py + remote_broadcaster.py do:
//   - a connection is subscribed when the request reaches the server; it gets ONE frame a pair then (the newest bucket held)
//   - at a roll: `final M` with the first trade of M+1, then `dev M+1`; the minute's own aggregate corrects M ~0.1-1.5 s later
//   - each connection is a FIFO pipe of its own latency; a queue that waits conflates the running candle
// The consumer is liveFeed's refcounted attach (early -> opened), with a read of the server at each subscribe / gap ask.
export const BUCKET = 4000
export function rng(seed) {
  let a = seed >>> 0
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
const between = (r, a, b) => a + r() * (b - a)

export class Server {
  constructor(seed, o = {}) { this.r = rng(seed); this.o = o; this.keys = new Map(); this.conns = new Set(); this.stopped = false; this.all = []; this.seed = seed }
  state(k) {
    let s = this.keys.get(k)
    if (!s) {
      const kr = rng([...k].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, this.seed))
      s = { r: kr, mean: [60, 200, 600, 2500, 9000][Math.floor(kr() * 5)], cur: null, n: 0, rev: 0, closed: new Map(), newest: null, log: [] }
      this.keys.set(k, s)
      // (a pair other members already stream has its history)
      const now = Date.now(), t0 = Math.floor(now / BUCKET) * BUCKET
      for (let t = t0 - 3 * BUCKET; t < t0; t += BUCKET) s.closed.set(t, { val: 1 + Math.floor(kr() * 9) + 0.5, rev: ++s.rev, at: now - 1 })
      s.newest = { t: t0 - BUCKET, ...s.closed.get(t0 - BUCKET), final: true }
      this._next(k, s)
    }
    return s
  }
  _next(k, s) { setTimeout(() => { if (this.stopped) return; this.trade(k, s); this._next(k, s) }, Math.max(5, -Math.log(1 - s.r()) * s.mean)) }
  trade(k, s) {
    const now = Date.now(), t = Math.floor(now / BUCKET) * BUCKET
    if (s.cur !== t) {
      if (s.cur != null && !s.closed.has(s.cur)) this._final(k, s, s.cur, s.n)
      s.cur = t; s.n = 0
      setTimeout(() => this._final(k, s, t, s.cur === t ? s.n + 0.5 : (s.closed.get(t)?.val ?? s.n) + 0.5), t + BUCKET - now + between(s.r, 100, 1500))
    }
    s.n++
    this._send(k, s, { t, val: s.n, final: false })
  }
  _final(k, s, t, val) { if (s.cur === t && Date.now() >= t + BUCKET) s.cur = null; const f = this._send(k, s, { t, val, final: true }); s.closed.set(t, { val, rev: f.rev, at: f.at }) }
  _send(k, s, f) {
    f.rev = s.rev = s.rev + 1; f.at = Date.now()
    if (!s.newest || f.t >= s.newest.t) s.newest = f
    s.log.push(f)
    for (const c of this.conns) if (c.keys.has(k)) c.push(k, f)
    return f
  }
}

/** The browser's EventSource on that server. */
export function makeES(server, stats, o = {}) {
  const r = rng(server.seed ^ 0x55aa)
  return class ES {
    static open = new Set()
    static ghosts = []
    constructor(url) {
      this.url = url; this.listeners = {}; this.onopen = null; this.onerror = null; this.closed = false; this.isOpen = false; this.queue = []; this.last = 0
      const p = new URL(url, 'http://x').searchParams
      const sess = p.get('session') === 'eth' ? '@eth' : ''
      const list = (x) => (p.get(x) || '').split(',').filter(Boolean).map((w) => (w.endsWith(':60') ? w + sess : w))
      this.sess = sess; this.at = Date.now()
      this.keys = new Set([...list('bars'), ...(o.refuse ? [] : list('ahead'))])   // (`refuse`: at 80% of its places the server takes no row ahead)
      this.id = ++stats.opened
      ES.open.add(this)
      stats.most = Math.max(stats.most, ES.open.size)
      stats.atOnce[ES.open.size] = (stats.atOnce[ES.open.size] || 0) + 1
      this.lat = between(r, 15, 60)
      const startup = r() < (o.slow ?? 0.12) ? between(r, 300, 2600) : between(r, 5, 90)
      const fail = r() < (o.fail ?? 0.03)
      const dies = r() < (o.dies ?? 0.03) ? between(r, 200, 6000) : null
      setTimeout(() => {
        if (this.closed) return
        if (fail) { stats.failed++; setTimeout(() => { if (!this.closed) this.onerror?.() }, this.lat); return }
        server.conns.add(this)
        for (const k of this.keys) { const n = server.state(k).newest; if (n) this.push(k, n) }
        setTimeout(() => {
          if (this.closed) return
          this.isOpen = true
          this.onopen?.()
          const q = this.queue; this.queue = []
          for (const [k, f] of q) this._deliver(k, f, 1)
          if (dies != null) setTimeout(() => { if (!this.closed) { stats.died++; server.conns.delete(this); this.dead = true; this.onerror?.() } }, dies)
          this.beat = setInterval(() => { if (!this.closed && !this.dead) this._emit('heartbeat', {}) }, 10_000)
        }, startup + this.lat)
      }, this.lat)
    }
    push(k, f) {
      if (!this.isOpen) {
        const w = this.queue.findLast(([q]) => q === k)
        if (w && !w[1].final && w[1].t === f.t) w[1] = f; else this.queue.push([k, f])
        return
      }
      this._deliver(k, f, this.lat + r() * 10)
    }
    _deliver(k, f, ms) {
      const at = Math.max(this.last, Date.now() + ms)
      this.last = at
      setTimeout(() => {
        if (this.closed || this.dead) return
        const [sym, tf] = k.replace('@eth', '').split(':')
        this._emit('bar', { sym, tf, bar: { t: f.t, o: 1, h: 1, l: 1, c: f.val, v: f.rev, ...(f.final ? { final: true } : {}) } })
      }, at - Date.now())
    }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
    close() { if (this.closed) return; this.closed = true; ES.open.delete(this); server.conns.delete(this); clearInterval(this.beat); ES.ghosts.push(Date.now() + r() * (this.url.includes('&ahead=') ? 250 : 1000)) }
    _emit(type, data) { (this.listeners[type] || []).forEach((fn) => fn({ data: JSON.stringify(data) })) }
  }
}

/** liveFeed's attach (refcounted a key; an early one is taken over by the chart that opens), with what the chart then holds. */
export class Feed {
  constructor(pool, server, stats, hasEarly) { this.pool = pool; this.server = server; this.stats = stats; this.att = new Map(); this.hasEarly = hasEarly; this.r = rng(server.seed ^ 0x1234) }
  attach(sym, tf, session, { early = false, want = false } = {}) {
    if (early && !this.hasEarly) return () => {}
    const k = `${sym}:${tf}${tf === '60' && session === 'eth' ? '@eth' : ''}`
    let a = this.att.get(k)
    if (!a) {
      this.server.state(k)
      a = { k, sym, tf, session, refs: 0, at: Date.now(), early, charts: 0, got: new Map(), rest: new Map(), from: null, lastT: -Infinity, lastRev: -Infinity, asks: [] }
      this.att.set(k, a)
      a.off = this.pool.subscribe(sym, tf, { session, soon: true, ...(early ? { early: true } : {}),
        onBar: (d) => this._bar(a, d), onReconnect: (t) => this._read(a, 'gap', t), onStatus: () => {} })
      if (!early) this._read(a, 'first')
    } else if (a.early && !early) { a.early = false; a.off.opened?.(); this._read(a, 'first') }
    a.refs++
    if (!early) a.charts++
    if (want) this.pool.want(sym, tf, session)
    let done = false
    return () => {
      if (done) return
      done = true
      if (!early) a.charts--
      if (--a.refs > 0) return
      a.gone = true
      this.att.delete(k)
      a.off()
    }
  }
  _bar(a, d) {
    const { t, c, v: rev, final } = d.bar
    if (!final) {
      if (t < a.lastT) this.stats.olderBucket++
      else if (t === a.lastT && rev < a.lastRev) { this.stats.backwards++; a.back = (a.back || 0) + 1 }
      a.lastT = t; a.lastRev = rev
    }
    const h = a.got.get(t)
    if (!h || h.rev < rev) a.got.set(t, { val: c, rev, final: !!final })
    this.stats.frames++
  }
  /** The chart's own read of the server (at its subscribe, and when the pool asks for the gap). */
  _read(a, why, from) {
    a.asks.push({ why, at: Date.now(), from })
    if (why === 'gap') this.stats.gapAsks++
    setTimeout(() => {
      if (a.gone) return
      const s = this.server.state(a.k)
      const rows = [...s.closed.entries()].map(([t, x]) => [t, { val: x.val, rev: x.rev, final: true }])
      const first = a.from == null
      if (first) a.from = rows[0]?.[0] ?? Date.now()
      setTimeout(() => { if (a.gone) return; for (const [t, x] of rows) { const h = a.rest.get(t); if (!h || h.rev < x.rev) a.rest.set(t, x) } a.read = true }, between(this.r, 10, 80))
    }, between(this.r, 20, 90))
  }
}

/** One page, `ms` long: linked charts, arrow keys, typing, the pointer, hidden charts and rows ahead. Resolves with the faults. */
export async function run({ vi, pool, seed, ms = 26_000, hasEarly, o = {} }) {
  const stats = { opened: 0, most: 0, atOnce: {}, failed: 0, died: 0, frames: 0, backwards: 0, olderBucket: 0, gapAsks: 0, claims: [], holes: [], claimChecks: 0, leftover: null, mostRetiring: 0, switches: 0, notCarried: [], openMs: 0, serverMs: 0, liveMs: 0, ge4Ms: 0, mostServer: 0 }
  const server = new Server(seed, o)
  const ES = makeES(server, stats, o)
  globalThis.EventSource = ES
  pool._resetForTests()
  const r = rng(seed * 7 + 1)
  const pick = (a) => a[Math.floor(r() * a.length)]
  const feed = new Feed(pool, server, stats, hasEarly)
  const TFS = [['1'], ['5'], ['1', '5'], ['5', '15', '60'], ['1', '5', '15', '60'], ['60', '5']]
  const tfs = pick(TFS), session = r() < 0.5 ? 'eth' : 'rth'
  const LIST = Array.from({ length: 9 }, (_, i) => 'S' + String.fromCharCode(65 + i))
  let at = 0
  let shown = null
  const open = (sym, { want = true } = {}) => tfs.map((tf) => feed.attach(sym, tf, session, { want }))
  const drop = (offs) => { for (const f of offs || []) f() }
  let hiddenOffs = null, aheadOffs = []
  const lanes = new Map()
  const endLane = (l) => { const e = lanes.get(l); if (!e) return; lanes.delete(l); clearTimeout(e.timer); drop(e.offs) }
  const early = (l, sym) => {
    if (lanes.get(l)?.sym !== sym) endLane(l)
    let e = lanes.get(l)
    if (!e) { e = { sym, offs: tfs.map((tf) => feed.attach(sym, tf, session, { early: true })) }; lanes.set(l, e) }
    clearTimeout(e.timer)
    e.timer = setTimeout(() => endLane(l), 5000)
  }
  const aheads = (syms) => { drop(aheadOffs); aheadOffs = syms.flatMap((s) => tfs.slice(0, 2).map((tf) => pool.subscribe(s, tf, { session, ahead: true, onBar: () => {} }))) }
  let sym = null
  const show = async (s) => {
    if (s === sym) return
    stats.switches++
    const next = open(s)
    const old = shown; shown = next; sym = s
    const gap = r() < 0.5 ? 0 : between(r, 5, 60)
    if (gap) await step(gap)
    drop(old)
  }
  // ── the checks, every 40 ms ──
  const LMAX = 160
  const check = () => {
    const now = Date.now()
    stats.mostRetiring = Math.max(stats.mostRetiring, pool._getRetiring?.().length ?? 0)
    for (const a of feed.att.values()) {
      if (a.early) continue
      const st = pool.getStatus(a.sym, a.tf, a.session)
      if (!(st.delivering && Number.isFinite(st.liveSince))) continue
      stats.claimChecks++
      const log = server.state(a.k).log
      for (let i = log.length - 1; i >= 0; i--) {
        const f = log[i]
        if (f.at < st.liveSince) break
        if (!f.final || f.at > now - LMAX) continue
        const h = a.got.get(f.t)
        if (h && h.rev >= f.rev) continue
        const id = `${a.k}/${f.t}/${f.rev}`
        if (stats.claims.some((c) => c.id === id)) continue
        const type = f.at < a.at ? 'before-subscribe' : 'missed'
        stats.claims.push({ id, type, seed, now, k: a.k, bucket: (f.t % 1e7) / BUCKET, rev: f.rev, sentAt: now - f.at, liveFor: now - st.liveSince, subscribedFor: now - a.at, had: h ?? null,
          rest: (a.rest.get(f.t)?.rev ?? -1) >= f.rev, mean: server.state(a.k).mean, asks: a.asks.slice(-3).map((x) => `${x.why}@-${now - x.at}`) })
      }
    }
  }
  const count = (d) => { const now = Date.now(); ES.ghosts = ES.ghosts.filter((x) => x > now); const n = ES.open.size, m = n + ES.ghosts.length; stats.liveMs += d; stats.openMs += d * n; stats.serverMs += d * m; if (n >= 4) stats.ge4Ms += d; if (n > (stats.peak?.n ?? 0)) { const f = (b) => `${b.connected ? 'open' : b.reconnectTimer ? 'backoff' : 'opening'} ${now - (b.es?.at ?? now)}ms [${[...b.pairs].join(' ')}]${b.extra ? ' own' : ''}`; stats.peak = { n, buckets: pool._getBuckets().map(f), retiring: (pool._getRetiring?.() ?? []).map(f) } } stats.mostServer = Math.max(stats.mostServer, m) }
  const step = async (t) => { let left = t; while (left > 0) { const d = Math.min(40, left); await vi.advanceTimersByTimeAsync(d); left -= d; count(d); check() } }

  await show(LIST[0]); await step(600)
  const end = Date.now() + ms
  while (Date.now() < end) {
    const x = r()
    if (x < 0.34) {                                            // an arrow burst, or one press
      const n = r() < 0.4 ? 1 + Math.floor(r() * 8) : 1
      for (let i = 0; i < n; i++) {
        at = (at + 1) % LIST.length
        await show(LIST[at])
        aheads([LIST[(at + 1) % LIST.length], LIST[(at + 2) % LIST.length]])
        await step(between(r, 60, n > 1 ? 180 : 700))
      }
    } else if (x < 0.6) {                                      // a name typed: the guess changes, then Enter (or not)
      const names = [pick(LIST), 'T' + Math.floor(r() * 6)]
      if (r() < 0.4) { early('typed', names[0]); await step(between(r, 40, 400)) }
      early('typed', names[1]); await step(between(r, 20, 1800))
      if (r() < 0.8) { if (r() < 0.5) { hiddenOffs && drop(hiddenOffs); hiddenOffs = open(names[1], { want: false }); await step(between(r, 20, 120)) } await show(names[1]) }
    } else if (x < 0.8) {                                      // the pointer goes down the list, maybe clicks
      const n = 1 + Math.floor(r() * 4)
      for (let i = 0; i < n; i++) { const s = pick(LIST); early('hover', s); await step(between(r, 60, 500)); if (i === n - 1 && r() < 0.6) await show(s) }
    } else if (x < 0.9) {                                      // the hidden charts move on
      drop(hiddenOffs); hiddenOffs = open(pick(LIST), { want: false }); await step(between(r, 20, 300))
    } else if (x < 0.93) { pool.reconnectNow() } else { await step(between(r, 300, 3000)) }
    await step(between(r, 20, r() < 0.5 ? 250 : 2600))
  }
  // ── quiet: everything but the shown charts is let go, the market goes on for two buckets, then stops ──
  drop(hiddenOffs); hiddenOffs = null; drop(aheadOffs); aheadOffs = []
  for (const l of [...lanes.keys()]) endLane(l)
  await step(2 * BUCKET + 2000)
  // (a connection waiting out its backoff at the end is no fault of the regroup: let it come back)
  for (let i = 0; i < 20 && !pool.isConnected(); i++) await step(1000)
  await step(2 * BUCKET)
  server.stopped = true
  await step(2500)
  for (const a of feed.att.values()) {
    const s = server.state(a.k)
    for (const [t, x] of s.closed) {
      if (a.from == null || t < a.from) continue
      const g = a.got.get(t), q = a.rest.get(t)
      const best = !g ? q : !q ? g : g.rev >= q.rev ? g : q
      if (best && best.val === x.val) continue
      stats.holes.push({ seed, k: a.k, ago: Math.round((Date.now() - t) / BUCKET), want: x.val, have: best?.val ?? null, src: best === g ? 'stream' : 'read', since: Date.now() - a.at, mean: s.mean })
    }
    const st = pool.getStatus(a.sym, a.tf, a.session)
    if (!st.connected) stats.notCarried.push(a.k)
  }
  stats.leftover = { open: ES.open.size, buckets: pool._getBuckets().length, retiring: pool._getRetiring?.().length ?? 0, want: new Set([...feed.att.values()].map((a) => a.k.endsWith('@eth'))).size }
  drop(shown)
  for (const f of [...feed.att.values()]) f.off()
  await vi.advanceTimersByTimeAsync(6000)
  stats.after = { open: ES.open.size, timers: vi.getTimerCount() }
  pool._resetForTests()
  return stats
}
