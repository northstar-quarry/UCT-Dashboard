// A drawing collection (`line.all`, `box.all`, `polyline.all`, ...) handed to a drawing call as an
// argument is REFUSED AT BUILD TIME with a sentence that names it, in both lanes
// (`objectSetterParams.js` drawingCollectionRefusal). It used to lower as a value and fail at run time.
import { describe, it, expect } from 'vitest'
import { translatePine } from './pine'
import { placeObjectArgs } from './pineObjects'
import { buildRuntimeIr } from './pineRuntimeFrontend'

const HEAD = '//@version=6\nindicator("dc", overlay = true)\nvar box b = box.new(bar_index, high, bar_index + 1, low)\n'
const BARS = Array.from({ length: 5 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }))
const run = (call) => buildRuntimeIr(`${HEAD}${call}\nplot(close)\n`,
  { bars: BARS, inputs: {}, objectsInRun: true, tf: 'D', basePeriod: 'D' })
const host = (call) => (translatePine(`${HEAD}if barstate.islast\n    ${call}\nplot(close)\n`,
  { strict: false, objects: true }).objectDiagnostics.unsupported || []).join(' | ')

describe('a drawing collection as a box.set_text argument', () => {
  for (const coll of ['line.all', 'box.all', 'polyline.all']) {
    it(`runtime lane refuses box.set_text(b, ${coll}) at build time, naming it`, () => {
      const r = run(`box.set_text(b, ${coll})`)
      expect(r.ok).toBe(false)
      expect(r.refusal.message).toContain(`\`${coll}\` is a list of drawings`)
    })
    it(`host lane refuses box.set_text(b, ${coll}) by name`, () => {
      expect(host(`box.set_text(b, ${coll})`)).toContain(`\`${coll}\` is a list of drawings`)
      expect(placeObjectArgs('box', 'set_text', null, [{ value: 'b' }, { value: { type: 'name', name: coll } }]).refused)
        .toContain('is a list of drawings')
    })
  }
  it('the named form is refused too, naming the parameter', () => {
    const r = run('box.set_text(b, text = line.all)')
    expect(r.ok).toBe(false)
    expect(r.refusal.message).toContain('`line.all` is a list of drawings, not a value `text` takes')
  })
  it('control: a text value still builds in both lanes', () => {
    const r = run('box.set_text(b, "x")')
    expect(r.ok, r.refusal && r.refusal.message).toBe(true)
    expect(host('box.set_text(b, "x")')).not.toContain('list of drawings')
  })
})
