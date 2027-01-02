// A colour setting moves the line it is named for, from the run's own description to the colour the chart draws (2027-01-01).
import { describe, it, expect } from 'vitest'
import { definitionFromScript } from '../../builder/authoring/jsScriptAnswer'
import { coloursFollow } from '../jsLane/colourFollows'
import { resolvePlotForInstance } from '../pool'
import * as registry from '../nativeRegistry'

const colour = (label, def) => ({ type: 'color', label, default: def })
const meta = (inputs, outputs) => ({ name: 'Swings', pane: 'price', inputs, outputs })
let n = 0
function drawnColour(inputs, outputs, set = {}) {
  const id = `u_00000000000${(n += 1)}`
  const made = definitionFromScript({ source: 'indicator({})' }, meta(inputs, outputs), { id })
  const put = registry.installUserDefinitions([made]); expect(put.installed[0], JSON.stringify(put)).toBeTruthy()
  try {
    const def = put.installed[0]
    return resolvePlotForInstance(def.plots[0], { ...Object.fromEntries(def.inputs.map((i) => [i.key, i.default])), ...set }, def).color
  } finally { registry.uninstallUserDefinition(id) }
}

describe('a fixed colour that is one of the settings is that setting', () => {
  const step = { sh: { type: 'step', label: 'Previous swing high', color: '#EF4444', width: 2 } }
  const both = { hiCol: colour('Swing high colour', '#ef4444'), loCol: colour('Swing low colour', '#22d3ee') }
  it('⚰️ the line is drawn in the default, and in the member\'s colour once they change it', () => {
    expect(drawnColour(both, step).toLowerCase()).toBe('#ef4444')
    expect(drawnColour(both, step, { hiCol: '#ffffff' })).toBe('#ffffff')
  })
  it('a marker follows its setting too', () => {
    const climax = { c: { type: 'marker', label: 'Potential climax', position: 'above', color: '#f5c542' } }
    expect(drawnColour({ cCol: colour('Climax colour', '#f5c542') }, climax, { cCol: '#ffffff' })).toBe('#ffffff')
  })
  it('⛔ CONTROLS: one colour by chance, two settings that could be meant, a colour by bar, nothing to follow', () => {
    const plot = { key: 'a', style: 'line', label: 'Flip line', color: '#ffffff' }
    const set = (key, label, def = '#ffffff') => ({ key, type: 'color', label, default: def })
    for (const [plots, inputs] of [
      [[plot], [set('t', 'Label text colour')]], [[plot], [set('t', 'Target colour')]],
      [[plot], [set('a', 'Flip up colour'), set('b', 'Flip down colour')]],
      [[{ ...plot, colorMode: 'column:a__color' }], [set('a', 'Flip colour')]],
      [[{ ...plot, hidden: true }], [set('a', 'Flip colour')]],
      [[plot], [set('a', 'Flip colour', '#000000')]], [[plot], []],
    ]) expect(coloursFollow(plots, inputs)).toBe(plots)
    expect(coloursFollow([plot], [set('a', 'Flip colour')])[0].color).toBe('$a')
  })
})
