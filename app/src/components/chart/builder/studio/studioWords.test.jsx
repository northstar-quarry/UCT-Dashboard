// The studio's labels in a trader's words, and one name for going back (member-experience audit 2026-12-21, items 15
// and 20). The word list as a table, then the real studio: a build, a second step, and what each control then says.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'

vi.mock('../inspect/markCompute', () => {
  const compute = (def, bars) => ({ outputs: (def.plots || []).map((p) => ({ key: p.key, values: bars.map((_, i) => (i >= bars.length - 4 ? 1 : 0)) })) })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})

import IndicatorStudio from './IndicatorStudio'
import SavedVersionsList from './SavedVersionsList'
import { GO_BACK, STEPS_NAME, VERSIONS_NAME, GO_BACK_RULE, historyLabel, placeWords, READING_TITLES, PREVIEW_CHIP, takenToMean, EDIT_FORMULA, DISCARD_EDITS } from './studioWords'
import { GO_BACK_TO_THIS } from '../authoring/turnSteps'
import { firedWords } from './fireCount'

const ASK = 'undercut and rally of the prior low'
const lowN = (n) => ({ type: 'offset', value: 1, args: [{ type: 'call', name: 'lowest', args: [{ type: 'series', name: 'low' }, { type: 'num', value: n }] }] })
const build = (n, placement = 'price') => ({
  ok: true, disposition: 'change', turn: 'patch', notUnderstood: [], unavailable: [],
  reply: `Built it: an arrow under a bar that undercuts the lowest low of the prior ${n} bars and closes back above it.`,
  envelope: { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', assumptions: [],
    ops: [
      { op: 'create', name: 'Undercut and Rally', placement, primary: 'uar', outputs: [{ key: 'uar', label: 'Undercut and Rally', tree: {
        type: 'op', name: '&&', args: [
          { type: 'op', name: '<', args: [{ type: 'series', name: 'low' }, lowN(n)] },
          { type: 'op', name: '>', args: [{ type: 'series', name: 'close' }, lowN(n)] },
        ] } }] },
    ] },
  flips: [{ id: 'term:undercut_and_rally', about: `Undercut and rally: UCT's, The lowest low of the last ${n} bars`,
    choices: [{ label: 'The lowest low of the last 20 bars', message: `${ASK}. The lowest low of the last 20 bars` }] }],
})
const REPLIES = { [ASK]: build(10), [`${ASK}. The lowest low of the last 20 bars`]: build(20), 'in a pane': build(10, 'pane') }

function bars(n = 300) {
  const out = []
  const d = new Date('2025-01-01T00:00:00Z')
  for (let i = 0; i < n; i += 1) { out.push({ time: d.toISOString().slice(0, 10), open: 10, high: 11, low: 9, close: 10, volume: 1 }); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}
function mount(extra = {}) {
  const converse = vi.fn(async ({ message, state }) => {
    const r = REPLIES[message]
    return { ...r, envelope: { ...r.envelope, baseRevision: state ? state.revision : 0 } }
  })
  render(
    <IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={() => {}}
      converse={converse} engineChart={{ bars: bars(), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }} {...extra} />,
  )
}
async function say(text) {
  fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: text } })
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
  await act(async () => {})
}
/** Two steps: a build, then the other reading picked from its gold-dot chip. */
async function twoSteps() {
  mount()
  await say(ASK)
  fireEvent.click(screen.getAllByTestId('create-indicator-chip').find((c) => c.dataset.kind === 'flip'))
  await act(async () => { fireEvent.click(screen.getAllByTestId('create-indicator-flip-option')[1]) })
  await act(async () => {})
}

afterEach(() => { cleanup(); registry.clearUserDefinitions() })

describe('the word list', () => {
  it('going back has one verb, and it is the one the conversation already used', () => {
    expect(GO_BACK).toBe(GO_BACK_TO_THIS)
    expect(GO_BACK).toBe('Go back to this')
  })
  it.each([
    [{ savedVersions: 0, steps: 2 }, 'Earlier steps (2)'],
    [{ savedVersions: 1, steps: 3 }, 'Earlier steps (3)'],        // one saved version is the current one: nothing to go back to
    [{ savedVersions: 4, steps: 0 }, 'Versions (4)'],
    [{ savedVersions: 4, steps: 2 }, 'Versions (4)'],
    [{ savedVersions: 4, steps: 2, count: false }, 'Versions'],
    [{ steps: 2, count: false }, 'Earlier steps'],
  ])('the button that opens the lists %j reads "%s"', (given, label) => { expect(historyLabel(given)).toBe(label) })
  it('where it is drawn is said without the word "pane"', () => {
    expect(placeWords(true)).toBe('On the price chart')
    expect(placeWords(false)).toBe('In its own panel below the chart')
  })
  it('a count says the signal happened; it never "fired"', () => {
    for (const fire of [{ count: 0, days: 365 }, { count: 1, days: 365 }, { count: 2400, days: 120 }]) expect(firedWords(fire)).not.toMatch(/fire/i)
    expect(firedWords({ count: 2400, days: 120 })).toBe('Happened 2,400 times in the last 120 days')
    expect(firedWords(null)).toBe('')
  })
  it('none of the studio\'s own labels uses a builder word', () => {
    const all = [GO_BACK, STEPS_NAME, VERSIONS_NAME, GO_BACK_RULE, placeWords(true), placeWords(false), ...Object.values(READING_TITLES),
      PREVIEW_CHIP, takenToMean('Undercut'), takenToMean(''), EDIT_FORMULA, DISCARD_EDITS]
    for (const words of all) expect(words, words).not.toMatch(/stand-in|\bpane\b|\breads\b|\breadings?\b|^Read as|\bfired?\b|revert|restore|\beditor\b/i)
  })
})

describe('the studio, after a build and one more step', () => {
  it('the card says where it is drawn and how often it happened', async () => {
    mount()
    await say(ASK)
    expect(screen.getByTestId('create-indicator-place').textContent).toBe('On the price chart')
    expect(screen.getByTestId('create-indicator-fire-count').textContent).toBe('Happened 4 times in the last year')
  })
  it('an indicator below the chart is in "its own panel below the chart"', async () => {
    mount()
    await say('in a pane')
    expect(screen.getByTestId('create-indicator-place').textContent).toBe('In its own panel below the chart')
  })
  it('the choice popover says what the words were taken to mean', async () => {
    mount()
    await say(ASK)
    fireEvent.click(screen.getAllByTestId('create-indicator-chip').find((c) => c.dataset.kind === 'flip'))
    const pop = screen.getByTestId('create-indicator-flip-pop')
    expect(pop.textContent).toMatch(/is taken to mean:/)
    expect(pop.textContent).not.toMatch(/\breads:/)
  })
  it('the card and the footer open the same list under the same name; every row goes back with the same words', async () => {
    await twoSteps()
    const card = screen.getByTestId('create-indicator-card-versions')
    const foot = screen.getByTestId('create-indicator-history-toggle')
    expect(card.textContent).toBe('Earlier steps (2)')
    expect(foot.textContent).toBe('Earlier steps')
    fireEvent.click(foot)
    const list = screen.getByTestId('create-indicator-history')
    expect(list.getAttribute('aria-label')).toBe('Earlier steps')
    expect(within(list).getByTestId('create-indicator-history-rule').textContent).toBe(GO_BACK_RULE)
    const rows = within(list).getAllByTestId('create-indicator-history-go')
    expect(rows.map((b) => b.textContent)).toEqual(['Go back to this', 'Go back to this'])
    // each is told apart by a screen reader
    expect(new Set(rows.map((b) => b.getAttribute('aria-label'))).size).toBe(2)
    // and the turn's own button in the conversation says the same
    expect(screen.getAllByTestId('create-indicator-go-back-to-this').every((b) => b.textContent === 'Go back to this')).toBe(true)
  })
  it('CONTROL: Undo keeps its name and still takes one step back', async () => {
    await twoSteps()
    const undo = screen.getByTestId('create-indicator-undo')
    expect(undo.textContent).toBe('Undo')
    expect(screen.getAllByTestId('create-indicator-chip').find((c) => c.dataset.kind === 'flip').textContent).toMatch(/20 bars/)
    await act(async () => { fireEvent.click(undo) })
    expect(screen.getAllByTestId('create-indicator-chip').find((c) => c.dataset.kind === 'flip').textContent).toMatch(/10 bars/)
  })
  it('a row going back really goes back (the words changed, the door did not)', async () => {
    await twoSteps()
    fireEvent.click(screen.getByTestId('create-indicator-history-toggle'))
    const first = screen.getAllByTestId('create-indicator-history-step').find((r) => r.dataset.step === '2')   // step 1 is the empty start; step 2 is the first build
    await act(async () => { fireEvent.click(within(first).getByTestId('create-indicator-history-go')) })
    expect(screen.queryByTestId('create-indicator-history')).toBeNull()
    expect(screen.getByTestId('create-indicator-rule').textContent).toMatch(/10 bars/)
    expect(screen.getByTestId('create-indicator-rule').textContent).not.toMatch(/20 bars/)
  })
})

describe('a saved version', () => {
  const doc = (n) => ({ id: 'u_aaaaaaaaaaaa', meta: { name: 'X' }, compute: { kind: 'ast' }, plots: [], inputs: [], n })
  it('goes back with the same words as a step, and says which version to a screen reader', () => {
    const onUse = vi.fn()
    render(<SavedVersionsList rows={[{ version: 2, usable: true, def: doc(2), lines: [], at: null }, { version: 1, usable: true, def: doc(1), lines: [], at: null }]} onUse={onUse} />)
    const back = screen.getAllByTestId('create-indicator-version-use')
    expect(back.map((b) => b.textContent)).toEqual(['Go back to this', 'Go back to this'])
    fireEvent.click(screen.getByRole('button', { name: 'Go back to this: version 1' }))
    expect(onUse).toHaveBeenCalledWith(1)
  })
})
