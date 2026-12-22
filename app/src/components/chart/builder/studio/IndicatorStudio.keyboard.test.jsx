// The studio from the keyboard and for a screen reader, on the real component (the door is a stub that answers one
// build; the headless compute is a stand-in). What is checked is what the browser reports: where focus is, what a
// control is called, what the one live line holds.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'

vi.mock('../inspect/markCompute', () => {
  const compute = (def, bars) => ({ outputs: (def.plots || []).map((p) => ({ key: p.key, values: bars.map((_, i) => (i >= bars.length - 4 ? 1 : 0)) })) })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})

import IndicatorStudio from './IndicatorStudio'

const ASK = 'undercut and rally of the prior low'
const low10 = { type: 'offset', value: 1, args: [{ type: 'call', name: 'lowest', args: [{ type: 'series', name: 'low' }, { type: 'num', value: 10 }] }] }
const BUILD = {
  ok: true, disposition: 'change', turn: 'patch', notUnderstood: [], unavailable: [],
  reply: 'Built it on the price chart: a green up arrow under any bar whose low breaks below the lowest low of the prior 10 bars and that then closes back above that low.',
  envelope: { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', assumptions: [],
    ops: [
      { op: 'create', name: 'Undercut and Rally', placement: 'price', primary: 'uar', outputs: [{ key: 'uar', label: 'Undercut and Rally', tree: {
        type: 'op', name: '&&', args: [
          { type: 'op', name: '<', args: [{ type: 'series', name: 'low' }, low10] },
          { type: 'op', name: '>', args: [{ type: 'series', name: 'close' }, low10] },
        ] } }] },
      { op: 'set_marker', output: 'uar', shape: 'arrowUp', position: 'belowBar', color: '#089981', text: 'U&R' },
    ] },
  flips: [{ id: 'term:undercut_and_rally', about: "Undercut and rally: UCT's, The lowest low of the last 10 bars",
    choices: [{ label: 'The lowest low of the last 20 bars', message: `${ASK}. The lowest low of the last 20 bars` }] }],
}

function bars(n = 300) {
  const out = []
  const d = new Date('2025-01-01T00:00:00Z')
  for (let i = 0; i < n; i += 1) { out.push({ time: d.toISOString().slice(0, 10), open: 10, high: 11, low: 9, close: 10, volume: 1 }); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}
function mount(extra = {}) {
  const onClose = vi.fn()
  const converse = vi.fn(async ({ state }) => ({ ...BUILD, envelope: { ...BUILD.envelope, baseRevision: state ? state.revision : 0 } }))
  render(
    <IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={onClose}
      converse={converse} engineChart={{ bars: bars(), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }} {...extra} />,
  )
  return { onClose }
}
async function say(text) {
  fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: text } })
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
  await act(async () => {})
}
const focusedText = () => document.activeElement && document.activeElement.textContent

afterEach(() => { cleanup(); registry.clearUserDefinitions() })

describe('"More ways" is a menu a keyboard can work', () => {
  it('opens on its first row, the arrows move, Escape closes it and gives focus back; the dock stays', () => {
    const { onClose } = mount({ onOpenBuilder: () => {}, onOpenLibrary: () => {} })
    const more = screen.getByTestId('create-indicator-more')
    expect(more.getAttribute('aria-haspopup')).toBe('menu')
    fireEvent.click(more)
    const menu = screen.getByTestId('create-indicator-doors')
    expect(focusedText()).toBe('Write a formula')
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(focusedText()).toBe('Import a TradingView script')
    fireEvent.keyDown(menu, { key: 'ArrowUp' })
    fireEvent.keyDown(menu, { key: 'ArrowUp' })
    expect(focusedText()).toBe('From a screenshot')
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(screen.queryByTestId('create-indicator-doors')).toBeNull()
    expect(document.activeElement).toBe(more)
    expect(onClose).not.toHaveBeenCalled()
  })
  it('a press somewhere else in the dock closes it', () => {
    mount({ onOpenBuilder: () => {} })
    fireEvent.click(screen.getByTestId('create-indicator-more'))
    fireEvent.pointerDown(screen.getByTestId('create-indicator-input'))
    expect(screen.queryByTestId('create-indicator-doors')).toBeNull()
  })
})

describe('Escape closes the dock', () => {
  it('from the empty message box (the draft is kept, as the close button keeps it)', () => {
    const { onClose } = mount()
    fireEvent.keyDown(screen.getByTestId('create-indicator-input'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
  it('but a message that is typed and not sent is never thrown away by a key', () => {
    const { onClose } = mount()
    const box = screen.getByTestId('create-indicator-input')
    fireEvent.change(box, { target: { value: 'only on big volume' } })
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(box.value).toBe('only on big volume')
  })
  it('and Escape in a chip\'s popover closes the popover, not the dock', async () => {
    const { onClose } = mount()
    await say(ASK)
    fireEvent.click(screen.getAllByTestId('create-indicator-chip').find((c) => c.dataset.kind === 'flip'))
    fireEvent.keyDown(screen.getByTestId('create-indicator-flip-pop'), { key: 'Escape' })
    expect(screen.queryByTestId('create-indicator-flip-pop')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('what is read out', () => {
  it('the newest reply, once: the conversation list itself is not a live region', async () => {
    mount()
    const line = screen.getByTestId('create-indicator-announce')
    expect(line.getAttribute('role')).toBe('status')
    expect(line.textContent).toBe('')
    await say(ASK)
    expect(screen.getByTestId('create-indicator-log').hasAttribute('aria-live')).toBe(false)
    expect(line.textContent).toMatch(/^The UCT Agent: /)
    expect(line.textContent).toMatch(/green up arrow/)
    // the member's own words are theirs: not read back to them
    expect(line.textContent).not.toContain(ASK)
  })
  it('a gold-dot chip is named as a choice made for the member; what it shows is unchanged', async () => {
    mount()
    await say(ASK)
    const flip = screen.getAllByTestId('create-indicator-chip').find((c) => c.dataset.kind === 'flip')
    expect(flip.textContent).toBe('the lowest low of the last 10 bars')
    expect(screen.getByRole('button', { name: 'Chosen for you: the lowest low of the last 10 bars. Press to see the other choices.' })).toBe(flip)
    // the dot is decoration to a screen reader: its meaning is in the name above
    expect(flip.querySelector('[aria-hidden="true"]')).not.toBeNull()
    expect(flip.querySelector('span[aria-label]')).toBeNull()
  })
})
