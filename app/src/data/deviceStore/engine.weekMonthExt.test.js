// app/src/data/deviceStore/engine.weekMonthExt.test.js
//
// ⭐ (2026-12-10) THE W / M EXT PACKS: a weekly / monthly copy of a symbol the main W / M pack does not hold (the device held W
// for 3,564 of ~13,000 symbols, M for 1,526). Built dark (api/services/ffseed.py `wm_ext_enabled`); these hold the device's half.
//   WX1 a symbol only the ext W pack holds is answered from it, as that pack's rows (`pack`, `whole`), never from its D copy
//   WX2 they come LAST of all: after every main file and every other ext pack
//   WX3 CONTROL a manifest that names none (today's): nothing asked for, the symbol 'no-ext-file'
//   WX4 an ext W pack is downloaded only beside a main W of the same build
//   WX5 the page's W / M read of it is the pack's rows (source.js)
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createDeviceEngine } from './engine'
import { createDeviceSource } from './source'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'
import { SLOTS, EXT_SLOTS, FILE_TFS, isExtSlot, tfOfSlot } from './tfs'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const DAY = 86400
const dayUnix = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 1000
const et = (d, hh) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), hh + 5)
const ASOF = '2026-11-18'                                    // a Wednesday; its week's Friday is 2026-11-20
const rowsAt = (times, seed) => synthBars(times.length, { seed }).map((r, i) => ({ ...r, t: times[i] }))
const weeks = (n) => Array.from({ length: n }, (_, i) => dayUnix('2026-11-20') - (n - 1 - i) * 7 * DAY)
const days = (n) => { const out = []; for (let t = dayUnix(ASOF); out.length < n; t -= DAY) { const wd = new Date(t * 1000).getUTCDay(); if (wd && wd !== 6) out.unshift(t) } return out }

const FILES = {
  D: seedPackOf({ AAA: rowsAt(days(60), 1) }, { tf: 'D', build: 'b1', asof: ASOF }),
  W: seedPackOf({ AAA: rowsAt(weeks(40), 2) }, { tf: 'W', build: 'b1', asof: ASOF, whole: true }),
  xD: seedPackOf({ SML: rowsAt(days(60), 3) }, { tf: 'D', build: 'b1', asof: ASOF }),
  xW: seedPackOf({ SML: rowsAt(weeks(25), 4) }, { tf: 'W', build: 'b1', asof: ASOF, whole: true }),
}
const entry = (k) => ({ url: `${k}.pack`, bytes: FILES[k].length, sha256: sha(FILES[k]) })
const manifest = (main, ext) => ({ v: 1, kind: 'ffseed', build: 'b1', tfs: Object.fromEntries(main.map((k) => [k, entry(k)])),
  ext: Object.fromEntries(ext.map((k) => [k.slice(1), entry(k)])) })
function boot() {
  const urls = []
  const fetchFn = vi.fn(async (url) => { const k = /([A-Za-z0-9]+)\.pack$/.exec(String(url))?.[1]; urls.push(k); return new Response(FILES[k], { status: 200 }) })
  const eng = createDeviceEngine({ now: () => et(ASOF, 18), io: memoryIO(), fetchFn, estimate: async () => null })
  return { eng, urls, ingest: (m) => eng.ingestAll(m, { base: 'https://x.test/seed/latest.json' }) }
}

describe('the W / M ext packs', () => {
  it('WX1 a symbol only the ext W pack holds: that pack\'s rows, whole', async () => {
    const w = boot()
    await w.ingest(manifest(['D', 'W'], ['xD', 'xW']))
    const c = w.eng.read('SML', 'W')
    expect(c).toMatchObject({ pack: true, whole: true, asof: ASOF, ext: true })
    expect(Array.from(c.t)).toEqual(weeks(25))
    expect(w.eng.why('SML', 'W')).toBe('ext:seed-only:pack')
    expect(w.eng.read('AAA', 'W').t.length, 'the main pack answers its own symbols').toBe(40)
    expect(w.eng.read('AAA', 'W').ext).toBeUndefined()
    expect(w.eng.read('SML', 'W', { ext: false }), 'the measurement switch').toBeNull()
  })
  it('WX2 last of all in the ingest order', async () => {
    expect(SLOTS.slice(-2)).toEqual(['xW', 'xM'])
    expect(EXT_SLOTS.slice(-3)).toEqual(['xD', 'xW', 'xM'])
    expect([isExtSlot('xW'), isExtSlot('xM'), isExtSlot('W'), tfOfSlot('xM')]).toEqual([true, true, false, 'M'])
    expect(SLOTS.slice(0, FILE_TFS.length)).toEqual([...FILE_TFS])
    const w = boot()
    await w.ingest(manifest(['D', 'W'], ['xW', 'xD']))
    expect(w.urls).toEqual(['D', 'W', 'xD', 'xW'])
  })
  it('WX3 CONTROL: a manifest that names none: none asked for, and the read says which file is missing', async () => {
    const w = boot()
    await w.ingest(manifest(['D', 'W'], ['xD']))
    expect(w.urls).toEqual(['D', 'W', 'xD'])
    expect(w.eng.read('SML', 'W')).toBeNull()
    expect(w.eng.why('SML', 'W')).toBe('no-ext-file')
  })
  it('WX4 never without a main W of the build', async () => {
    const w = boot()
    const out = await w.ingest(manifest(['D'], ['xW']))
    expect(w.urls).not.toContain('xW')
    expect(out.find((r) => r.tf === 'W')?.status).toBe('waits-main')
  })
  it('WX5 the page reads it as any W copy, whole', async () => {
    const w = boot()
    await w.ingest(manifest(['D', 'W'], ['xD', 'xW']))
    const client = { peekBars: (s, tf) => w.eng.read(s, tf), getBars: async (s, tf) => w.eng.read(s, tf) }
    const src = createDeviceSource({ load: async () => client, current: () => client, now: () => et(ASOF, 20), tfs: new Set(['D', 'W']) })
    const hit = src.peek('SML', 'W')
    expect(hit?.n).toBe(25)
    expect(hit.wholeFrom).toBe(weeks(25)[0])
  })
})
