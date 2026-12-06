// Today's saved layouts (owner 2026-12-01): the Monitor's template model on the chart cards.
import { describe, it, expect } from 'vitest'
import {
  BUILTIN, EMPTY_LAYOUTS, sanitizeLayouts, recordPanels, panelsOf, switchLayout, saveAsLayout, renameLayout,
  duplicateLayout, deleteLayout, revertBuiltin, validateLayoutName, layoutIds, layoutLabel,
} from './todayLayouts'
import { defaultPanels } from './intradayPanels'

const mine = [{ id: 'pct_above_200sma' }, { id: 'highs_lows' }]

describe('todayLayouts', () => {
  it('editing the built-in is a draft; matching the defaults again clears it; Revert drops it', () => {
    let s = recordPanels(EMPTY_LAYOUTS, mine)
    expect(s.draft).toEqual(mine)
    expect(recordPanels(s, defaultPanels()).draft).toBeNull()
    s = revertBuiltin(s)
    expect(s.draft).toBeNull()
    expect(panelsOf(s, BUILTIN)).toEqual(defaultPanels())
  })
  it('Save as new makes the member\'s own layout active, which then autosaves; the built-in keeps its draft across a switch', () => {
    let s = recordPanels(EMPTY_LAYOUTS, mine)
    s = saveAsLayout(s, '  Momentum  ', mine)
    expect(s.active).toBe('Momentum')
    expect(s.draft).toBeNull()
    s = recordPanels(s, [{ id: 'adv_dec' }])
    expect(s.layouts.Momentum).toEqual([{ id: 'adv_dec' }])
    s = switchLayout(s, BUILTIN)
    s = recordPanels(s, mine)
    s = switchLayout(s, 'Momentum')
    expect(panelsOf(s, BUILTIN)).toEqual(mine)
    expect(panelsOf(s, 'Momentum')).toEqual([{ id: 'adv_dec' }])
  })
  it('names: not empty, not the built-in, unique ignoring case, 40 characters at most', () => {
    expect(validateLayoutName('', [])).toMatch(/empty/)
    expect(validateLayoutName('uct core', [])).toMatch(/built-in/)
    expect(validateLayoutName('a', ['A'])).toMatch(/already/)
    expect(validateLayoutName('x'.repeat(41), [])).toMatch(/40/)
    expect(saveAsLayout(EMPTY_LAYOUTS, 'UCT Core', mine)).toBe(EMPTY_LAYOUTS)
    expect(layoutLabel(BUILTIN)).toBe('UCT Core')
  })
  it('rename (keeps it active), duplicate ("copy"), delete (the active one falls back to UCT Core)', () => {
    let s = saveAsLayout(EMPTY_LAYOUTS, 'A', mine)
    s = renameLayout(s, 'A', 'Breakouts')
    expect(s.active).toBe('Breakouts')
    s = duplicateLayout(s, 'Breakouts')
    expect(layoutIds(s)).toEqual([BUILTIN, 'Breakouts', 'Breakouts copy'])
    s = duplicateLayout(s, 'Breakouts')
    expect(layoutIds(s)).toContain('Breakouts copy 2')
    s = deleteLayout(s, 'Breakouts')
    expect(s.active).toBe(BUILTIN)
    expect(s.layouts.Breakouts).toBeUndefined()
  })
  it('a stored state is made safe: unknown panels dropped, a bad active falls back, junk ignored', () => {
    expect(sanitizeLayouts(null)).toEqual(EMPTY_LAYOUTS)
    const s = sanitizeLayouts({ active: 'Gone', layouts: { Ok: [{ id: 'adv_dec' }, { id: 'nope' }], 'UCT Core': mine, '': mine }, draft: 'x' })
    expect(s.active).toBe(BUILTIN)
    expect(Object.keys(s.layouts)).toEqual(['Ok'])
    expect(s.layouts.Ok).toEqual([{ id: 'adv_dec' }])
    expect(s.draft).toBeNull()
  })
})
