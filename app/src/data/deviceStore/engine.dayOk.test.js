// app/src/data/deviceStore/engine.dayOk.test.js
//
// (2026-12-29) THE DAILY MARK (engine _dayOkOf; api/services/ffseed_day_ok.py): the manifest's D entry names the copies that
// end before the pack's session and ARE the server's whole daily. The engine keeps the list with the generation it names
// and says so on the copy (`dayOk`, the as-of session), which fresh.deviceDayProven reads.
//   DO1 a named copy carries the as-of session; one the list does not name, and a manifest with no list, carry nothing
//   DO2 the list comes after the pack (the ordinary night): the next manifest read takes it with no download, and it
//       survives a reload; taken back by a manifest that carries none; a restated one replaces it; the split list stays
//   DO3 another build's manifest never touches it, and a delta carries the new build's own
//   DO4 today's row appended, or a basis the server's row disputes: no word
//   DO5 a list that is not one is none; the ext pack's own list; W / M never carry the word
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createDeviceEngine } from './engine'
import { createLiveOverlay } from './live'
import { memoryIO } from './io'
import { seedPackOf } from './testing/fixtures'
import { sessionISO } from './sessions'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const DAY = 86400
const dayUnix = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 1000
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10)
const et = (d, hh, mm = 0) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), hh + 5, mm)   // EST
const BASE = 'https://x.test/seed/latest.json'
const TUE = '2026-12-08', WED = '2026-12-09', THU = '2026-12-10'
const LIST = { session: THU, symbols: {} }                   // the splits of the session after Wednesday: none

/** Daily rows on every session of 60 days up to `last`. */
function rows(last, c = 50) {
  const out = []
  for (let t = dayUnix(last) - 60 * DAY; t <= dayUnix(last); t += DAY) if (sessionISO(iso(t))) out.push({ t, o: c, h: c + 1, l: c - 1, c, v: 1000 })
  return out
}
const PACK = seedPackOf({ BUSY: rows(WED), KAZR: rows(TUE), QADR: rows(TUE) }, { tf: 'D', build: 'b1', asof: WED })
const EXT = seedPackOf({ WENNW: rows(TUE), ZZZ: rows(WED) }, { tf: 'D', build: 'b1', asof: WED })
const entryOf = (tf, bytes, more = {}) => ({ url: `${tf}.pack`, bytes: bytes.length, sha256: sha(bytes), ...more })
const manifestOf = (d = {}, { x = null, build = 'b1', pack = PACK } = {}) => ({
  v: 1, kind: 'ffseed', build, splits: LIST, tfs: { D: entryOf('D', pack, d) }, ...(x ? { ext: { D: entryOf('xD', EXT, x) } } : {}),
})

function world({ disk = new Map(), now = et(WED, 22, 55), files = {} } = {}) {
  const at = { t: now }
  const served = { D: PACK, xD: EXT, ...files }
  const fetchFn = vi.fn(async (url) => {
    const name = /([A-Za-z0-9]+)\.pack$/.exec(String(url))?.[1]
    return served[name] ? new Response(served[name], { status: 200 }) : new Response('nope', { status: 404 })
  })
  const make = () => createDeviceEngine({ now: () => at.t, io: memoryIO(disk), fetchFn, estimate: async () => null })
  return { at, disk, fetchFn, make, eng: make() }
}
const marker = (disk, slot = 'D') => {
  const f = [...disk].find(([name]) => name.startsWith(`${slot}.`) && name.endsWith('.ok'))[1]
  return JSON.parse(new TextDecoder().decode(f.buf.subarray(0, f.size)))
}
const words = (eng, syms = ['BUSY', 'KAZR', 'QADR']) => syms.map((s) => eng.read(s, 'D')?.dayOk ?? null)

describe('DO1 the word of a named copy', () => {
  it('the named one carries the as-of session, with its own rows and stamp; the others none', async () => {
    const { eng } = world()
    expect((await eng.ingestAll(manifestOf({ day_ok: ['QADR'] }), { base: BASE })).map((r) => r.status)).toEqual(['ingested'])
    expect(words(eng)).toEqual([null, null, WED])
    const q = eng.read('QADR', 'D')
    expect([iso(q.t[q.t.length - 1]), q.through]).toEqual([TUE, dayUnix(WED) + DAY])
  })
  it('a manifest with no list (today, and with the switch off): no word, and nothing of it on the disk', async () => {
    const { eng, disk } = world()
    await eng.ingestAll(manifestOf(), { base: BASE })
    expect(words(eng)).toEqual([null, null, null])
    expect(marker(disk)).not.toHaveProperty('dayOk')
  })
})

describe('DO2 the list follows its pack', () => {
  it('the next manifest read takes it, with no download, and a reload keeps it', async () => {
    const w = world()
    await w.eng.ingestAll(manifestOf(), { base: BASE })
    const asked = w.fetchFn.mock.calls.length
    expect(w.eng.due(manifestOf({ day_ok: ['QADR'] })), 'the list alone is no reason to download').toEqual([])
    expect((await w.eng.ingestAll(manifestOf({ day_ok: ['QADR'] }), { base: BASE })).map((r) => r.status)).toEqual(['current'])
    expect(w.fetchFn.mock.calls.length).toBe(asked)
    expect(words(w.eng)).toEqual([null, null, WED])
    expect(marker(w.disk)).toMatchObject({ dayOk: ['QADR'], splits: { session: THU, symbols: [] }, build: 'b1' })
    w.eng.close()
    const again = w.make()
    await again.open()
    expect(words(again), 'read from the marker, before any manifest').toEqual([null, null, WED])
  })
  it('restated (a bar came late for one), then taken back: memory and disk', async () => {
    const w = world()
    await w.eng.ingestAll(manifestOf({ day_ok: ['KAZR', 'QADR'] }), { base: BASE })
    expect(words(w.eng)).toEqual([null, WED, WED])
    await w.eng.ingestAll(manifestOf({ day_ok: ['QADR'] }), { base: BASE })
    expect([words(w.eng), marker(w.disk).dayOk]).toEqual([[null, null, WED], ['QADR']])
    await w.eng.ingestAll(manifestOf(), { base: BASE })
    expect(words(w.eng)).toEqual([null, null, null])
    expect(marker(w.disk)).not.toHaveProperty('dayOk')
    expect(marker(w.disk).splits, 'the rest of the marker stays').toEqual({ session: THU, symbols: [] })
  })
  it('one name for another, the list as long as before', async () => {
    const w = world()
    await w.eng.ingestAll(manifestOf({ day_ok: ['KAZR'] }), { base: BASE })
    await w.eng.ingestAll(manifestOf({ day_ok: ['QADR'] }), { base: BASE })
    expect(words(w.eng)).toEqual([null, null, WED])
  })
})

describe('DO3 a list speaks for its own build', () => {
  it('a manifest of another build whose pack does not come: the held pack keeps its own list', async () => {
    const w = world()
    await w.eng.ingestAll(manifestOf({ day_ok: ['QADR'] }), { base: BASE })
    const next = seedPackOf({ BUSY: rows(THU), KAZR: rows(TUE), QADR: rows(THU) }, { tf: 'D', build: 'b2', asof: THU })
    const out = await w.eng.ingestAll({ ...manifestOf({ day_ok: ['KAZR'] }, { build: 'b2', pack: next }), tfs: { D: { ...entryOf('gone', next), day_ok: ['KAZR'] } } }, { base: BASE })
    expect(out.map((r) => r.status)).toEqual(['error'])
    expect([w.eng.buildOf('D'), words(w.eng)]).toEqual(['b1', [null, null, WED]])
  })
  it('the next build with its own list: its as-of session, its names', async () => {
    const next = seedPackOf({ BUSY: rows(THU), KAZR: rows(TUE), QADR: rows(THU) }, { tf: 'D', build: 'b2', asof: THU })
    const w = world({ files: { D2: next } })
    await w.eng.ingestAll(manifestOf({ day_ok: ['QADR'] }), { base: BASE })
    w.at.t = et(THU, 23)
    await w.eng.ingestAll({ v: 1, kind: 'ffseed', build: 'b2', splits: { session: '2026-12-11', symbols: {} }, tfs: { D: entryOf('D2', next, { day_ok: ['KAZR'] }) } }, { base: BASE })
    expect([w.eng.buildOf('D'), words(w.eng)]).toEqual(['b2', [null, THU, null]])
  })
})

describe('DO4 the word goes with the pack rows alone', () => {
  const overlay = (day, daily) => {
    const o = createLiveOverlay({})
    o.sink.reset({ day })
    o.sink.daily({ day, full: true, rows: daily })
    for (const r of daily) o.sink.upsert(r.sym, '1', { t: et(day, 9, 31) / 1000, o: r.o, h: r.h, l: r.l, c: r.c, v: 300 })
    o.sink.frameDone({ day, minute: et(day, 11, 35) / 60000, withAv: true, dailyOk: true })
    return o
  }
  it("today's row appended: a copy of its own, with none; a quiet name's keeps it", async () => {
    const w = world()
    await w.eng.ingestAll(manifestOf({ day_ok: ['KAZR', 'QADR'] }), { base: BASE })
    w.at.t = et(THU, 11, 36)
    w.eng.attachLive(overlay(THU, [{ sym: 'KAZR', o: 50, h: 52, l: 49, c: 51, v: 9000 }]))
    const k = w.eng.read('KAZR', 'D')
    expect(iso(k.t[k.t.length - 1]), "NON-VACUITY: today's row is there").toBe(THU)
    expect(words(w.eng)).toEqual([null, null, WED])
  })
  it("the server's row disputes the seed's basis (a split listed late): the seed alone, and no word", async () => {
    const w = world()
    await w.eng.ingestAll(manifestOf({ day_ok: ['KAZR', 'QADR'] }), { base: BASE })
    w.at.t = et(THU, 11, 36)
    w.eng.attachLive(overlay(THU, [{ sym: 'KAZR', o: 25, h: 26, l: 24, c: 25, v: 9000, pc: 25 }]))
    expect(w.eng.why('KAZR', 'D')).toBe('seed-only:prev-close')
    expect(iso(w.eng.read('KAZR', 'D').t.at(-1))).toBe(TUE)
    expect(words(w.eng)).toEqual([null, null, WED])
  })
})

describe('DO5 what is no list, and whose list it is', () => {
  it.each([['a string', 'QADR'], ['an object', { QADR: 1 }], ['a number in it', ['QADR', 3]], ['an empty name', ['QADR', '']], ['empty', []], ['null', null]])('%s: none', async (_n, day_ok) => {
    const w = world()
    await w.eng.ingestAll(manifestOf({ day_ok }), { base: BASE })
    expect(words(w.eng)).toEqual([null, null, null])
  })
  it("the ext pack's names are its own", async () => {
    const w = world()
    await w.eng.ingestAll(manifestOf({}, { x: { day_ok: ['WENNW'] } }), { base: BASE })
    expect(words(w.eng, ['QADR', 'WENNW', 'ZZZ'])).toEqual([null, WED, null])
    expect(w.eng.read('WENNW', 'D').ext).toBe(true)
  })
  it('a week built from a named daily carries no word', async () => {
    const w = world()
    await w.eng.ingestAll(manifestOf({ day_ok: ['QADR'] }), { base: BASE })
    const wk = w.eng.read('QADR', 'W')
    expect(wk?.t?.length ?? 0, 'NON-VACUITY: the engine derives one').toBeGreaterThan(5)
    expect(wk.dayOk ?? null).toBe(null)
  })
})
