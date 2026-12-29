// @vitest-environment node
// W AND M FROM THE DEVICE: THEIR OWN PACKS (tfs.DEVICE_WM_FROM_PACKS, 2026-12-02), and the older derivation's own rules.
// H1 of #2537 kept W / M off the device (derived from a shallow D window, the period in progress dropped); PR 3.3
// derived them from a whole D copy and was switched off on the parity evidence (the server's W / M history is the stored
// weekly / monthly rows, not its D resampled). Now the stored rows are seeded as packs. Here, the device's own doors:
//   WS1 the lists: the page asks W / M; the worker answers them (from their packs only); no live rollup feeds them
//   WS2 NO PACK IS A CLEAN NO-OP: a browser without a W / M pack answers null and asks nothing of the D copy
//   WS3 a pack copy answers alone while no session has begun since its as-of session; after that the D copy is asked
//       and the two are joined (resample.composeServed); a D copy that cannot vouch answers null
//   WS4 (PR 3.3's derivation, still the engine's fallback and the parity tool's subject) periodKnown / deriveServed
//   WS5 the page's client sends the worker a W / M read like any other
import { describe, it, expect, vi } from 'vitest'
import { SERVED_TFS, STORED_TFS, WORKER_SERVED_TFS, FILE_TFS, PACK_TFS, DEVICE_WM_FROM_FULL_D, DEVICE_WM_FROM_PACKS, DEVICE_WM_READS_DEFAULT, DEVICE_WM_STORAGE_KEY, resolveDeviceWmReads } from './tfs'
import { createDeviceSource } from './source'
import { createDeviceClient } from './client'
import { deriveServed, periodKnown } from './resample'

const DAY = 86400
const dayUnix = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
const isoOf = (t) => new Date(t * 1000).toISOString().slice(0, 10)
/** Weekday D columns from `first` to `last` (inclusive), each row's values from its index; holidays ignored here. */
function dailyCols(first, last, { whole = true } = {}) {
  const t = []
  for (let x = dayUnix(first); x <= dayUnix(last); x += DAY) { const wd = new Date(x * 1000).getUTCDay(); if (wd && wd !== 6) t.push(x) }
  const n = t.length
  const cols = { t: Float64Array.from(t), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) }
  for (let i = 0; i < n; i++) { cols.o[i] = 10 + i; cols.h[i] = 12 + i; cols.l[i] = 9 + i; cols.c[i] = 11 + i; cols.v[i] = 100 + i }
  cols.through = t[n - 1] + DAY
  if (whole) cols.whole = true
  return cols
}
/** A W pack copy as the engine hands it: 30 weeks ending with the week of the as-of Wednesday 2026-11-18. */
function weekPack() {
  const n = 30
  const cols = { t: new Float64Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) }
  for (let i = 0; i < n; i++) {
    cols.t[i] = dayUnix('2026-11-20') - (n - 1 - i) * 7 * DAY
    cols.o[i] = 5000 + i; cols.h[i] = 5002 + i; cols.l[i] = 4999 + i; cols.c[i] = 5001 + i; cols.v[i] = 7e6 + i
  }
  return Object.freeze({ ...cols, through: dayUnix('2026-11-18') + DAY, whole: true, pack: true, asof: '2026-11-18', build: '20261119T0130Z' })
}
// ET clock helpers (November: EST, UTC-5)
const et = (iso, hh, mm = 0) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), hh + 5, mm)
/** A client over per-timeframe copies ({W, M, D}: cols or null). */
function clientOf(by, why = 'seed-only:pack') {
  return {
    peekBars: vi.fn((_s, tf) => by[tf] ?? null),
    getBars: vi.fn(async (_s, tf) => by[tf] ?? null),
    why: vi.fn(async (_s, tf) => (by[tf] ? why : 'no-file')),
  }
}
const asked = (client, tf) => [...client.peekBars.mock.calls, ...client.getBars.mock.calls].filter((c) => c[1] === tf).length

describe('WS1 the lists', () => {
  it('the worker holds a file for W and M; the live rollup lists are unchanged; the READS follow the switch', () => {
    expect(DEVICE_WM_FROM_FULL_D).toBe(false)                              // the D-only derivation stays off (parity evidence)
    expect([...PACK_TFS]).toEqual(['W', 'M'])
    expect([...SERVED_TFS].sort()).toEqual((DEVICE_WM_FROM_PACKS ? [...STORED_TFS, 'W', 'M'] : [...STORED_TFS]).sort())
    expect([...WORKER_SERVED_TFS]).toEqual([...FILE_TFS])
    expect([...FILE_TFS]).toEqual(['D', '5', '60', '15', '30', '1', 'W', 'M'])
    // ⛔ never STORED_TFS: live.js / liveFeed.js roll today's minutes into every STORED timeframe
    expect([...STORED_TFS]).toEqual(['D', '5', '60', '15', '30', '1'])
  })
})

// the reads on, as a source built with W / M in its list (what the switch makes the app's)
const WM_ON = new Set([...STORED_TFS, 'W', 'M'])

describe('WS1b the read switch: ON by default since the exceptions packs', () => {
  it('the default is on; this browser can force the reads off (uct.deviceWM = 0)', () => {
    expect(DEVICE_WM_READS_DEFAULT).toBe(true)
    expect(DEVICE_WM_FROM_PACKS).toBe(true)                                // (the test page has no such key)
    expect(resolveDeviceWmReads({ read: () => null })).toBe(true)
    expect(resolveDeviceWmReads({ dflt: false, read: () => null })).toBe(false)
    expect(resolveDeviceWmReads({ read: (k) => (k === DEVICE_WM_STORAGE_KEY ? '1' : null) })).toBe(true)
    expect(resolveDeviceWmReads({ dflt: true, read: () => '0' })).toBe(false)
    expect(resolveDeviceWmReads({ dflt: true, read: () => 'yes' })).toBe(true)
    expect(resolveDeviceWmReads({ dflt: true, read: () => { throw new Error('blocked') } })).toBe(true)
  })
  it('off: the app source answers W / M with null and asks the device NOTHING, even with a good pack held', async () => {
    const client = clientOf({ W: weekPack(), M: weekPack(), D: dailyCols('2026-08-03', '2026-11-18') })
    const src = createDeviceSource({ load: async () => client, current: () => client, now: () => et('2026-11-18', 18), tfs: new Set(STORED_TFS) })
    for (const tf of ['W', 'M']) {
      expect(src.peek('AAA', tf)).toBeNull()
      expect(await src.read('AAA', tf, { urgent: true })).toBeNull()
      expect(await src.why('AAA', tf)).toBe('tf')
    }
    expect(client.peekBars).not.toHaveBeenCalled()
    expect(client.getBars).not.toHaveBeenCalled()
    // CONTROL: the same client behind a source with the reads on answers
    const on = createDeviceSource({ load: async () => client, current: () => client, now: () => et('2026-11-18', 18), tfs: WM_ON, wholePacks: true })
    expect(on.peek('AAA', 'W').n).toBe(30)
  })
})

describe('WS1c packsHere: does this browser hold W / M packs at all', () => {
  it('no only when the client says so; not loaded, not said yet, or ready: yes', () => {
    const at = (client) => createDeviceSource({ load: async () => client, current: () => client }).packsHere('W')
    // ('held:expired', 2026-12-29: a HELD pack past the sessions it answers for; it read 'ready' or 'gap' until that word)
    for (const ds of ['ready', 'gap', 'held:expired', 'starting', undefined]) expect(at({ dsOf: () => ds }), String(ds)).toBe(true)
    expect([at(null), at({})]).toEqual([true, true])
    // ('held:no-room': no, as it has answered since it was split from 'ready' / 'gap' on 2026-12-12; pinned, not changed)
    for (const ds of ['seeding', 'no-quota', 'no-opfs', 'no-worker', 'off:stored-0', 'held:no-room']) expect(at({ dsOf: () => ds }), ds).toBe(false)
  })
})

// ⛔ (2026-12-29, review of #6721) THE PAINT RULE READS THE CLIENT'S WORD. `packsHere` decides whether an old saved W / M
// copy is kept off the screen (barStore/persist `_wmHere`). The word 'held:expired' was added for the switch report: a
// held pack past the sessions it answers for, which read 'ready' or 'gap' before. Left out of `packsHere`, every
// returning browser would paint its old saved weekly and monthly candles each morning, then change them.
// Scenarios over the two modules, so a changed copy of either can be put through them.
const answering = (facts) => {
  const w = { onmessage: null, onerror: null, posted: [], terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m); queueMicrotask(() => w.onmessage?.({ data: { id: m.id, ok: true, res: m.op === 'ds' ? facts : null } })) }
  return w
}
const flushed = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)) }
/** The client's word and the rule's answer for `tf`, the leader having answered `facts`. */
async function ruleFor(mods, facts, tf) {
  const c = mods.createDeviceClient({ makeWorker: () => answering(facts), afterPaint: () => {} })
  c.start()
  await flushed()
  const word = c.dsOf(tf)
  const here = mods.createDeviceSource({ load: async () => c, current: () => c }).packsHere(tf)
  c.dispose?.()
  return [word, here]
}
export const packsHereScenarios = {
  'the morning of a returning browser (W and M packs held, expired, tonight not landed yet): the rule still answers yes': async (mods) => {
    const facts = { supported: true, held: ['D', 'W', 'M'], noRoom: [], gap: false, expired: ['D', 'W', 'M'] }
    // (NON-VACUITY: the word the rule reads IS the new one)
    expect(await ruleFor(mods, facts, 'W')).toEqual(['held:expired', true])
    expect(await ruleFor(mods, facts, 'M')).toEqual(['held:expired', true])
    expect(await ruleFor(mods, { ...facts, gap: true }, 'W')).toEqual(['held:expired', true])
  },
  'every answer the leader can give: the rule says what it said for the same facts before the word existed': async (mods) => {
    const seen = new Set()
    for (const tf of ['W', 'M']) for (const held of [true, false]) for (const noRoom of [true, false]) for (const gap of [true, false]) for (const expired of [true, false, 'absent']) {
      const facts = { supported: true, held: held ? [tf] : [], noRoom: noRoom ? [tf] : [], gap, ...(expired === 'absent' ? {} : { expired: expired && held ? [tf] : [] }) }
      const [word, here] = await ruleFor(mods, facts, tf)
      seen.add(word)
      // the rule of 2026-12-12: not held: no ('seeding', 'no-quota'); held under a "no room": no ('held:no-room'); held: yes
      // ('ready'; a W / M pack never read 'gap', which is the intraday packs')
      expect(here, `${tf} ${JSON.stringify(facts)} reads ${word}`).toBe(held && !noRoom)
    }
    expect([...seen].sort()).toEqual(['held:expired', 'held:no-room', 'no-quota', 'ready', 'seeding'])
    expect(await ruleFor(mods, { supported: false }, 'W')).toEqual(['no-opfs', false])
  },
}
describe('WS1d the paint rule and the word held:expired', () => {
  for (const [name, run] of Object.entries(packsHereScenarios)) it(name, () => run({ createDeviceSource, createDeviceClient }))
})

describe('WS2 no W / M pack on this browser is a clean no-op', () => {
  it('peek, read and why answer null / the worker\'s rule, and the D copy is never asked', async () => {
    const client = clientOf({ D: dailyCols('2026-08-03', '2026-11-19') })
    const src = createDeviceSource({ load: async () => client, current: () => client, now: () => et('2026-11-19', 11), tfs: WM_ON, wholePacks: true })
    for (const tf of ['W', 'M']) {
      expect(src.peek('AAA', tf)).toBeNull()
      expect(await src.read('AAA', tf)).toBeNull()
      expect(await src.read('AAA', tf, { urgent: true, newerThan: 5 })).toBeNull()
      expect(await src.why('AAA', tf)).toBe('no-file')
    }
    expect(asked(client, 'D')).toBe(0)
  })
  it('CONTROL: the same source does answer D', async () => {
    const client = clientOf({ D: dailyCols('2026-08-03', '2026-11-19') })
    const src = createDeviceSource({ load: async () => client, current: () => client, now: () => et('2026-11-19', 11), tfs: WM_ON, wholePacks: true })
    expect(src.peek('AAA', 'D').n).toBeGreaterThan(0)
    expect((await src.read('AAA', 'D')).n).toBeGreaterThan(0)
  })
})

describe('WS3 the pack copy, and the D copy once a session has begun', () => {
  it('the as-of evening: the pack\'s rows, whole, the week forming; the D copy is not asked', async () => {
    const w = weekPack()
    const client = clientOf({ W: w, D: dailyCols('2026-08-03', '2026-11-18') })
    const src = createDeviceSource({ load: async () => client, current: () => client, now: () => et('2026-11-18', 18), tfs: WM_ON, wholePacks: true })
    const p = src.peek('AAA', 'W')
    const r = await src.read('AAA', 'W', { urgent: true })
    expect(p.n).toBe(30)
    expect(r.n).toBe(30)
    expect(p.rows[29].c).toBe(w.c[29])
    expect(p.wholeFrom).toBe(w.t[0])
    expect(p.formingT).toBe(w.t[29])
    expect(p.through).toBe(w.through)
    expect(await src.why('AAA', 'W')).toBe('ok')
    expect(asked(client, 'D')).toBe(0)
  })
  it('Thursday mid-session: the D copy is asked and the as-of week is rebuilt from it; older weeks are the pack\'s', async () => {
    const w = weekPack()
    const d = Object.freeze(dailyCols('2026-08-03', '2026-11-19'))
    const client = clientOf({ W: w, D: d })
    const src = createDeviceSource({ load: async () => client, current: () => client, now: () => et('2026-11-19', 11), tfs: WM_ON, wholePacks: true })
    const p = src.peek('AAA', 'W')
    const r = await src.read('AAA', 'W')
    const m = d.t.length
    for (const hit of [p, r]) {
      expect(hit.n).toBe(30)
      expect(hit.rows[28].c).toBe(w.c[28])
      expect(isoOf(hit.rows[29].t)).toBe('2026-11-20')
      expect(hit.rows[29].o).toBe(d.o[m - 4])
      expect(hit.rows[29].c).toBe(d.c[m - 1])
      expect(hit.through).toBe(d.through)
      expect(hit.wholeFrom).toBe(w.t[0])
      expect(hit.formingT).toBe(w.t[29])
    }
    expect(asked(client, 'D')).toBeGreaterThan(0)
    expect(await src.why('AAA', 'W')).toBe('ok')
  })
  it('Thursday mid-session, a D copy without today\'s row (or none): null, and why names the rule', async () => {
    for (const [d, want] of [[dailyCols('2026-08-03', '2026-11-18'), 'wm-period'], [null, 'no-daily']]) {
      const client = clientOf({ W: weekPack(), D: d })
      const src = createDeviceSource({ load: async () => client, current: () => client, now: () => et('2026-11-19', 11), tfs: WM_ON, wholePacks: true })
      expect(src.peek('AAA', 'W')).toBeNull()
      expect(await src.read('AAA', 'W')).toBeNull()
      expect(await src.why('AAA', 'W')).toBe(want)
    }
  })
  it('`newerThan` is held against the joined copy\'s `through`; the pack read itself is never asked `newerThan`', async () => {
    const w = weekPack()
    const d = Object.freeze(dailyCols('2026-08-03', '2026-11-19'))
    const client = clientOf({ W: w, D: d })
    const src = createDeviceSource({ load: async () => client, current: () => client, now: () => et('2026-11-19', 11), tfs: WM_ON, wholePacks: true })
    expect(await src.read('AAA', 'W', { newerThan: d.through })).toBeNull()
    expect((await src.read('AAA', 'W', { newerThan: d.through - 1 })).n).toBe(30)
    expect(client.getBars.mock.calls.filter((c) => c[1] === 'W').every((c) => c[2] === undefined)).toBe(true)
    expect(client.getBars.mock.calls.filter((c) => c[1] === 'D').every((c) => c[2]?.newerThan != null)).toBe(true)
  })
  it('a copy that is not a pack\'s (the engine\'s own D derivation, were it ever sent) is never served', async () => {
    const { pack: _p, asof: _a, ...rest } = weekPack()
    const client = clientOf({ W: Object.freeze(rest), D: dailyCols('2026-08-03', '2026-11-18') })
    const src = createDeviceSource({ load: async () => client, current: () => client, now: () => et('2026-11-18', 18), tfs: WM_ON, wholePacks: true })
    expect(src.peek('AAA', 'W')).toBeNull()
    expect(await src.read('AAA', 'W')).toBeNull()
    expect(await src.why('AAA', 'W')).toBe('wm-not-pack')
  })
})

describe('WS4 the D-only derivation (the engine\'s fallback): the period in progress must be known', () => {
  const thruFri = dailyCols('2026-08-03', '2026-11-20')                    // the Friday-night seed
  const cases = [
    ['Saturday noon, the copy ends Friday', et('2026-11-21', 12), thruFri, true],
    ['Monday 03:59 ET, no session begun yet', et('2026-11-23', 3, 59), thruFri, true],
    ['Monday 07:00 ET, pre-market: the server daily has no Monday row before the open either', et('2026-11-23', 7), thruFri, true],
    ['Monday 09:30 ET, the session has begun: Monday is missing', et('2026-11-23', 9, 30), thruFri, false],
    ['Monday mid-session without Monday\'s row', et('2026-11-23', 11), thruFri, false],
    ['Monday mid-session with Monday\'s (forming) row', et('2026-11-23', 11), dailyCols('2026-08-03', '2026-11-23'), true],
    ['Tuesday 02:00 ET, the copy ends Monday', et('2026-11-24', 2), dailyCols('2026-08-03', '2026-11-23'), true],
    ['Tuesday 02:00 ET, the copy ends Friday (a night missed)', et('2026-11-24', 2), thruFri, false],
    ['Thanksgiving (no session), the copy ends Wednesday', et('2026-11-26', 12), dailyCols('2026-08-03', '2026-11-25'), true],
  ]
  for (const [label, nowMs, cols, want] of cases) {
    it(`${label}: ${want ? 'known' : 'NOT known'}`, () => {
      expect(periodKnown(cols, nowMs)).toBe(want)
      expect(deriveServed(cols, 'W', nowMs).why).toBe(want ? 'ok' : 'wm-period')
    })
  }
  it('keeps the oldest bucket of a whole series, and marks a week not yet ended as forming', () => {
    const listed = dailyCols('2026-09-02', '2026-11-20')                   // listed Wed 2026-09-02
    const first = deriveServed(listed, 'W', et('2026-11-21', 12)).cols
    expect(first.t[0]).toBe(dayUnix('2026-09-04'))
    expect(first.o[0]).toBe(10)
    expect(first.forming).toBeUndefined()
    const d = dailyCols('2026-08-03', '2026-11-24')                        // through Tuesday's row
    const { cols } = deriveServed(d, 'W', et('2026-11-25', 2))
    const m = cols.t.length, n = d.t.length
    expect(cols.t[m - 1]).toBe(dayUnix('2026-11-27'))
    expect(cols.forming).toBe('W')
    expect(cols.o[m - 1]).toBe(d.o[n - 2])
    expect(cols.c[m - 1]).toBe(d.c[n - 1])
    expect(cols.v[m - 1]).toBe(d.v[n - 2] + d.v[n - 1])
  })
})

describe('WS5 the page\'s client asks the worker for W and M like any other timeframe', () => {
  it('getBars of W / M posts a read; a null answer is not kept', async () => {
    const w = { onmessage: null, onerror: null, posted: [], terminate: vi.fn(), postMessage(m) { this.posted.push(m) } }
    const c = createDeviceClient({ makeWorker: () => w, afterPaint: () => {} })
    const reads = ['W', 'M'].map((tf) => c.getBars('AAA', tf, { urgent: true }))
    for (let i = 0; i < 5; i++) await Promise.resolve()
    const sent = w.posted.filter((m) => m.op === 'read' && (m.tf === 'W' || m.tf === 'M'))
    expect(sent.map((m) => m.tf).sort()).toEqual(['M', 'W'])
    for (const m of sent) w.onmessage({ data: { id: m.id, ok: true, res: null } })
    expect(await Promise.all(reads)).toEqual([null, null])
    expect(c.peekBars('AAA', 'W')).toBeNull()
  })
})
