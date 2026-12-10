// The drill chart's extended hours follow the member's own chart until they set them on it (drillHours.js).
import { describe, it, expect } from 'vitest'
import { uctDefaultTabSettings } from '../../charts/chartTabs'
import { resolveShowExtended } from '../../../utils/viewSession'
import { parseBoard, serializeBoard, CHART_WIDGET_ID, LIST_WIDGET_ID } from './drillBoardPrefs'
import { keepHours, showAccountHours } from './drillHours'

const seed = () => ({ settings: uctDefaultTabSettings(), scanTemplate: 'scan' })
const chart = (b) => b.widgets.find((w) => w.id === CHART_WIDGET_ID).opts
const shown = (b, account) => resolveShowExtended(chart(showAccountHours(b, account)).settings)
/** What the modal does when the chart writes its opts: the write lands on the SHOWN board. */
const write = (b, account, patch) => {
  const s = showAccountHours(b, account)
  const next = { ...s, widgets: s.widgets.map((w) => (w.id === CHART_WIDGET_ID ? { ...w, opts: { ...w.opts, settings: { ...w.opts.settings, ...patch } } } : w)) }
  return keepHours(b, next, account)
}
const reopen = (b) => parseBoard(serializeBoard(b), seed())

describe('the drill chart\'s hours', () => {
  it('a new board shows the account\'s hours, whichever they are (the seed alone always says extended)', () => {
    const b = parseBoard(null, seed())
    expect(resolveShowExtended(chart(b).settings), 'NON-VACUITY: the seed').toBe(true)
    expect(shown(b, false)).toBe(false)
    expect(shown(b, true)).toBe(true)
  })

  it('a board saved before this follows too; showing it changes no stored value, and nothing is new when nothing differs', () => {
    const b = reopen(parseBoard(null, seed()))
    expect(shown(b, false)).toBe(false)
    expect(chart(b).settings.extendedHoursShading).toBe(true)
    expect(showAccountHours(b, true)).toBe(b)
    expect(showAccountHours(b, false).widgets.find((w) => w.id === LIST_WIDGET_ID)).toBe(b.widgets.find((w) => w.id === LIST_WIDGET_ID))
  })

  it('any other change to the chart does not pin the account\'s hours', () => {
    let b = write(parseBoard(null, seed()), false, { chartType: 'bars' })
    expect(chart(b).settings.chartType).toBe('bars')
    b = reopen(b)
    expect(shown(b, true), 'the account turned extended hours back on').toBe(true)
    expect(shown(b, false)).toBe(false)
  })

  it.each([[false, true], [true, false]])('hours set on the drill chart are the member\'s from then on (account %s, set %s)', (account, set) => {
    let b = reopen(write(parseBoard(null, seed()), account, { extendedHoursShading: set }))
    expect(shown(b, account)).toBe(set)
    b = reopen(write(b, account, { chartType: 'bars' }))
    expect(shown(b, account)).toBe(set)
    b = reopen(write(b, account, { extendedHoursShading: !set }))
    expect(shown(b, set), 'and set back').toBe(!set)
  })

  it('a stored OFF was the member\'s own choice (the seed never wrote one): kept', () => {
    const raw = parseBoard(null, seed())
    chart(raw).settings = { ...chart(raw).settings, extendedHoursShading: false }
    expect(shown(reopen(raw), true)).toBe(false)
  })
})
