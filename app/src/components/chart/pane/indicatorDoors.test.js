// The Indicators window's doors (`indicatorDoors.js`), as behaviour.
//   ID1 each door reaches the chart's toolbar with what it was given, and the window closes
//   ID2 an alert that did not open, and words that were not placed, leave the window open
//   ID3 with no chart to reach, or a door that throws, every door answers and nothing throws
//   ID4 the chart is asked for at CALL time (a grid's window outlives the chart it was opened from)
import { describe, it, expect, vi } from 'vitest'
import { makeIndicatorDoors } from './indicatorDoors'

const toolbar = (over = {}) => ({
  openFormulaBuilder: vi.fn(() => true), openIndicatorDoor: vi.fn(() => true), openCreateIndicator: vi.fn(() => true),
  openCreateIndicatorFor: vi.fn(() => ({ ok: true, prefilled: true })), openFormulaEditor: vi.fn(() => true),
  createCustomCopy: vi.fn(async () => ({ ok: true })), openAlertsOnDefinition: vi.fn(() => true),
  canModifyWithIntelligence: vi.fn(() => true), ...over,
})
const make = (t) => { const close = vi.fn(); return { t, close, d: makeIndicatorDoors(() => t, close) } }

describe('the Indicators window\'s doors', () => {
  it('ID1 each reaches the toolbar with what it was given, and the window closes', async () => {
    const cases = [
      [(d) => d.onCreateFormula({ description: 'rsi below 30' }), 'openFormulaBuilder', [{ description: 'rsi below 30' }]],
      [(d) => d.onCreateFormula(), 'openFormulaBuilder', [undefined]],
      [(d) => d.onOpenBuilderDoor('pine'), 'openIndicatorDoor', ['pine']],
      [(d) => d.onCreateIndicator(), 'openCreateIndicator', []],
      [(d) => d.onCreateIndicator({ seed: 'rsi' }), 'openCreateIndicatorFor', [{ seed: 'rsi' }]],
      [(d) => d.definitionDoors.modify('u_1'), 'openCreateIndicator', [{ defId: 'u_1' }]],
      [(d) => d.definitionDoors.editFormula('u_1'), 'openFormulaEditor', [{ defId: 'u_1' }]],
      [(d) => d.definitionDoors.customCopy({ id: 'u_1' }, { len: 3 }), 'createCustomCopy', [{ def: { id: 'u_1' }, inputs: { len: 3 } }]],
      [(d) => d.definitionDoors.setAlert('u_1'), 'openAlertsOnDefinition', ['u_1']],
    ]
    for (const [press, name, args] of cases) {
      const { t, close, d } = make(toolbar())
      await press(d)
      expect(t[name], name).toHaveBeenCalledTimes(1)
      expect(t[name].mock.calls[0], name).toEqual(args)
      expect(close, name).toHaveBeenCalledTimes(1)
    }
  })

  it('ID2 one that could not open leaves the window where the member is looking', () => {
    const { close, d } = make(toolbar({ openAlertsOnDefinition: () => false, openCreateIndicatorFor: () => ({ ok: false, reason: 'access' }) }))
    expect(d.definitionDoors.setAlert('u_1')).toBe(false)
    expect(d.definitionDoors.modify('u_1', { seed: 'dashed' })).toMatchObject({ ok: false, reason: 'access' })
    expect(close).not.toHaveBeenCalled()
  })

  it('ID3 no chart, or a door that throws: every door answers', async () => {
    const boom = () => { throw new Error('x') }
    const broken = Object.fromEntries(Object.keys(toolbar()).map((k) => [k, boom]))
    for (const t of [null, {}, broken]) {
      const { d } = make(t)
      d.onCreateFormula(); d.onOpenBuilderDoor('pine'); d.onCreateIndicator(); d.onCreateIndicator({ seed: 'a' })
      expect(d.definitionDoors.canModify()).toBe(false)
      expect(d.definitionDoors.editFormula('u_1')).toBe(false)
      expect(d.definitionDoors.setAlert('u_1')).toBe(false)
      expect(await d.definitionDoors.customCopy({}, {})).toEqual({ ok: false })
    }
  })

  it('ID4 the chart is read when the door is pressed', () => {
    let now = null
    const d = makeIndicatorDoors(() => now, () => {})
    expect(d.definitionDoors.canModify()).toBe(false)
    now = toolbar()
    expect(d.definitionDoors.canModify()).toBe(true)
  })
})
