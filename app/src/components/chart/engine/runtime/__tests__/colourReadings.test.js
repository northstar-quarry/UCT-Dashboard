// app/src/components/chart/engine/runtime/__tests__/colourReadings.test.js
//
// Colours, as TradingView computed them on RDDT 1D (`hist-check-100` v6, `-101` v3, `-102` v6, `-103` v4, `-104` v5, `-105` v6):
// what a `na` colour or a `na` transparency makes, as a number and as paint, a colour carried by `fixnan` and by a weekly request, one handed on by a function, a tuple and a `switch`,
// and a v3 name born `na`. Colours are read back as numbers (r + 1000 g + 1000000 b), so every bar is compared.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'
import { paintColoursFor } from '../../binder.js'
import { bindingKey } from '../../pool.js'
import { objectReaderFor } from '../../objectColumns.js'
import { vendorPaints } from '../../__tests__/vendorHarness/paintColours.js'
import { NO_COLOUR } from '../../../../../../../tools/vendor_harness/compare.mjs'
import { evaluateObjects } from '../../objectRuntime.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const reading = (n) => {
  const cap = JSON.parse(read(`tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-23.json`))
  const bars = cap.bars.rows.map(([t, o, h, l, c, v]) => ({ t: new Date(t * 1000).toISOString().slice(0, 10), o, h, l, c, v }))
  const lines = cap.study.plots.map((p, k) => ({ ...p, values: cap.plotValues.rows.map((r) => r[k + 1]) }))
  return { cap, bars, lines, source: read(`tools/visual_conformance/probes/hist-check-${n}.pine`) }
}
const same = (mine, theirs) => (theirs === null || Number.isNaN(theirs) ? Number.isNaN(mine) || mine === null : Math.abs(mine - theirs) < 1e-6)
/** A colour the chart paints with (`#RRGGBB[AA]`, `rgba(…)`, none) as TradingView records it: the number 0xAABBGGRR, null for none. */
const recorded = (css) => {
  if (css === null || css === undefined) return null
  const rgba = /^rgba?\((.*)\)$/.exec(css)
  const [r, g, b, a] = rgba ? rgba[1].split(',').map((x, i) => (i === 3 ? Math.round(Number(x) * 255) : Number(x)))
    : [1, 3, 5, 7].map((i) => (i < css.length ? parseInt(css.slice(i, i + 2), 16) : 255))
  const alpha = a === undefined ? 255 : a
  return alpha === 0 ? null : alpha * 2 ** 24 + b * 65536 + g * 256 + r
}
const paintOf = (r, k, n) => paintColoursFor(r.def.paints[k], 'i', new Map(Object.entries(r.cols).map(([key, v]) => [bindingKey('i', key), v])), n).map(recorded)
/** The drawings the script leaves on the chart, whichever lane draws them. */
const drawn = (r, bars) => {
  if (r.objects) return r.objects.live
  const reader = objectReaderFor(r.def, bars, { tf: 'D', newestBarIsForming: false, historyFromListing: true })
  return [...evaluateObjects(reader.program, { barCount: bars.length, readNode: reader.readNode, readTime: (i) => bars[i].t, readUnknown: reader.readUnknown }).live]
}

/** The lines of a reading this engine stops at by name: what a written `na` handed on to `color.new` makes in v6 (`colourOfNa.js`). */
const HANDED_ON = { 102: /^plot\(num\(soft\(color\(na\).*$/m, 105: /^plot\(num\(twice\(color\(na\).*$/m }
/** `num(…)` in reading 100 also reads a weekly colour, whose week is still open on the newest bar: withheld there. */
const LAST_BAR_WITHHELD = { 100: true }
/** ⛔ Withheld by name: a `bgcolor` whose colour the run works out, beside a `transp` (101); and v4's `bgcolor(color.new(…))` with no
 *  `transp`, where TradingView holds a style transparency of 90 beside the colour's own and no reading shows what is painted (103). */
const PAINT_WITHHELD = { 101: ['Background Color'], 103: ['bg'] }

beforeAll(openDoor)
afterAll(closeDoor)

describe('colours read back as numbers, and painted, on every bar of RDDT 1D', () => {
  for (const n of [100, 101, 102, 103, 104, 105]) {
    const { bars, lines, source, cap } = reading(n)
    const cut = HANDED_ON[n] ? HANDED_ON[n].exec(source)[0] : null
    const mine = cut ? source.replace(cut, '') : source
    const gone = cut ? /"(\w\d)"/.exec(cut)[1] : null
    it(`hist-check-${n}: every plotted value`, () => {
      const r = paste(mine, { bars })
      expect(r.ok, r.reason).toBe(true)
      expect(r.errors).toEqual({})
      const wrong = []
      const theirs = lines.filter((p) => p.type === 'line' && p.title !== gone)
      const keys = Object.keys(r.cols)
      theirs.forEach((p, i) => {
        // (a colour column stands between two plots; a plot is found by its title, the first of all by its place)
        const k = i === 0 ? 0 : keys.indexOf(r.def.plots.find((x) => x.label === p.title).key)
        expect(r.plots[k].length).toBe(p.values.length)
        const last = p.values.length - 1
        const off = p.values.map((v, bar) => (same(r.plots[k][bar], v) || (LAST_BAR_WITHHELD[n] && bar === last && Number.isNaN(r.plots[k][bar])) ? null
          : `${p.title}@${bar}: ${r.plots[k][bar]} for ${v}`)).filter(Boolean)
        if (off.length) wrong.push(`${off.length} of ${p.title}: ${off.slice(0, 3).join(', ')} … ${off.slice(-1)}`)
      })
      expect(wrong).toEqual([])
      expect(theirs.length).toBeGreaterThan(5)
      expect(cap.bars.count).toBeGreaterThan(600)
    })
    const paints = lines.filter((p) => p.type === 'bg_colorer' || p.type === 'bar_colorer')
    // what TradingView paints: its record of the bar through its own palette, at the style's transparency (the harness's reader)
    const theirs = new Map(vendorPaints(cap).map((p) => [p.id, p.colors]))
    if (paints.length) {
      it(`hist-check-${n}: every background and bar colour`, () => {
        const r = paste(mine, { bars })
        const written = mine.split('\n').flatMap((l, i) => (/^(bg|bar)color\(/.test(l) ? [i + 1] : []))
        expect(written.length).toBe(paints.length)
        const missing = []
        paints.forEach((p, k) => {
          const at = r.def.paints.findIndex((x) => x.line === written[k])
          if (at < 0) { missing.push(p.title); return }
          const got = paintOf(r, at, bars.length)
          const want = theirs.get(p.id).map((c) => recorded(c === NO_COLOUR ? null : c))
          expect(got.map((c, i) => (c === want[i] ? null : [i, c, want[i]])).filter(Boolean).slice(0, 4), p.title).toEqual([])
        })
        expect(missing).toEqual(PAINT_WITHHELD[n] || [])
      })
    }
    if (n === 102 || n === 105) {
      it(`hist-check-${n}: the box`, () => {
        // (`cut[1]`, a colour's past inside a block, is not served; the last two bars both closed up, so `cut` is the same colour)
        expect(bars.slice(-2).every((b) => b.c > b.o)).toBe(true)
        const box = drawn(paste(mine.replace('color.new(cut[1], 50), bgcolor', 'color.new(cut, 50), bgcolor'), { bars }), bars).filter((o) => o.family === 'box')
        const [t] = cap.objects.records.boxes
        expect(box.map((o) => [recorded(o.props.border_color), recorded(o.props.bgcolor)])).toEqual([[t.c, t.bc]])
      })
    }
    if (cut) {
      it(`hist-check-${n}: the line whose \`na\` is handed on stops the script by name`, () => {
        const r = paste(source, { bars })
        expect(r.ok).toBe(false)
        expect(r.declined).toMatchObject({ code: 'runtime:colour', why: expect.stringContaining('a written `na` handed on to `color.new`') })
      })
    }
  }
})
