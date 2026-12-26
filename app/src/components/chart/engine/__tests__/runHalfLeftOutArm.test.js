// @vitest-environment node
//
// ⭐⭐ ENGINE 152 — A DRAWING IN AN ARM A SETTING RULES OUT DOES NOT COST THE SCRIPT ITS BAR-BY-BAR HALF.
//
// `p1 = rules ? line.new(…) : na` with `rules` false as the script comes: the run leaves that arm out (it makes no line), and the
// member door read the missing call as one the run had not understood, so it declined the whole run half (`run-half:site-unpaired`)
// and every other drawing of the script went with it (risk-reward-calculator; quarterly-theory's table, made in one of two arms).
import { describe, it, expect } from 'vitest'
import { probeRuntimeProgram } from '../runtime/runtimeColumns.js'
import { runHalfSites } from '../../builder/memberPane/memberPaneDefinition'
import { translatePine } from '../ast/pine'

const src = (body) => `//@version=5\nindicator("t", overlay=true)\n${body}\n`
const pair = (body, withLeftOut = true) => {
  const s = src(body)
  const t = translatePine(s, { strict: true, objects: true })
  const p = probeRuntimeProgram(s, { objectsInRun: true })
  expect(p.ok, JSON.stringify(p.refusal)).toBe(true)
  return { made: p.objectSites, out: p.objectSitesLeftOut,
    sites: runHalfSites(t, t.objects, [...p.objectSites, ...(withLeftOut ? p.objectSitesLeftOut || [] : [])]) }
}
const LINE = 'cap = input.float(0)\nr = cap > 0\np = r ? line.new(bar_index, low, bar_index, high) : na\nline.delete(p[1])\nlabel.new(bar_index, high, "x")'

describe('a drawing call in an arm a settled test leaves out', () => {
  it('is named by the run, with its source call, apart from the calls it makes', () => {
    const got = pair(LINE)
    expect(got.made.map((o) => o.fn)).toEqual(['label.new'])
    expect(got.out).toEqual([{ site: '5:9', fn: 'line.new' }])
    expect(got.sites.ok).toBe(true)
    expect(Object.values(got.sites.sites).sort()).toEqual(['5:9', '7:1'])
    expect(pair(LINE, false).sites.ok).toBe(false)
  })
  it('and of two arms that each make a table, the one not taken', () => {
    const got = pair('r = input.bool(true)\nt = r ? table.new(position.top_right, 2, 2) : table.new(position.top_left, 2, 2)\nif barstate.islast\n    table.cell(t, 0, 0, "x")')
    expect(got.made.map((o) => o.fn)).toEqual(['table.new'])
    expect(got.out.map((o) => o.fn)).toEqual(['table.new'])
    expect(got.sites.ok).toBe(true)
  })
  it('a test that moves from bar to bar leaves nothing out, and a script with no such arm says nothing', () => {
    expect(pair(LINE.replace('cap > 0', 'close > open')).out).toBeUndefined()
    expect(pair('label.new(bar_index, high, "x")').out).toBeUndefined()
  })
})
