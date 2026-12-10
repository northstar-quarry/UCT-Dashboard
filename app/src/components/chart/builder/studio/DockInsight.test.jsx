// "Why did it fire?" / "Inspect a bar" in the conversation dock (`DockInsight.jsx`).
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import DockInsight, { CLICK_HINT } from './DockInsight'
import { insightLane, INSIGHT_LABEL } from './insightLane'
import { createBarClickChannel, barClickSubscriber } from '../../barClickChannel'

// The Pine reader computes through the engine; here only what the dock hands it is under test.
vi.mock('../inspect/InspectBarPanel', () => ({
  default: (props) => (
    <div data-testid="inspect-stub" data-source={props.source} data-bars={props.bars.length} data-tf={props.tf}
      data-open={props.defaultOpen ? 'true' : 'false'} data-clicked={props.clickedBar ? String(props.clickedBar.index) : ''} />
  ),
}))

const closes = [10, 11, 12, 13, 14, 15, 14, 13, 16, 17]
const BARS = closes.map((c, i) => ({ t: `2026-01-${String(5 + i).padStart(2, '0')}`, o: c, h: c + 1, l: c - 1, c, v: 1000 }))
const close = { type: 'series', name: 'close' }
const num = (value) => ({ type: 'num', value })
const op = (name, ...args) => ({ type: 'op', name, args })
const formula = { id: 'd', compute: { kind: 'ast', ast: op('>', close, num(15)) }, inputs: [] }
const PINE = '//@version=5\nindicator("x")\nplot(close)'

describe('insightLane — which reader the dock offers', () => {
  it('a formula indicator: "Why did it fire?"', () => {
    expect(insightLane({ working: formula })).toBe('formula')
  })
  it('a Pine script the conversation is about: "Inspect a bar"', () => {
    expect(insightLane({ working: null, workingScript: { lane: 'pine', source: PINE } })).toBe('pine')
  })
  it('⭐ a JavaScript script the conversation is about: "Inspect a bar" (its outputs)', () => {
    expect(insightLane({ working: null, workingScript: { lane: 'js', source: 'return 1' } })).toBe('js')
    expect(INSIGHT_LABEL.js).toBe('Inspect a bar')
  })
  it('CONTROL: a script indicator on the bench, a built-in, or nothing built offers no reader', () => {
    expect(insightLane({ working: null, workingScript: { lane: 'js', source: '  ' } })).toBeNull()
    expect(insightLane({ working: { compute: { kind: 'script', source: 'x' } } })).toBeNull()
    expect(insightLane({ working: { compute: { kind: 'native' } } })).toBeNull()
    expect(insightLane({})).toBeNull()
    expect(insightLane({ working: null, workingScript: { lane: 'pine', source: '   ' } })).toBeNull()
  })
})

describe('DockInsight — the formula lane', () => {
  it('⭐ shows only a closed toggle until pressed, then the bars it fired on and a bar by date', async () => {
    render(<DockInsight lane="formula" definition={formula} bars={BARS} />)
    const toggle = screen.getByRole('button', { name: INSIGHT_LABEL.formula })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    // CONTROL: nothing is loaded or computed before the press
    expect(screen.queryByTestId('why-fired')).toBeNull()
    expect(screen.queryByTestId('dock-insight-panel')).toBeNull()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    // opened already: no second "open" for the member
    expect((await screen.findAllByTestId('why-fired-bar')).map((b) => b.textContent)).toEqual(['2026-01-14', '2026-01-13'])
    // pick-by-date without marks (the dock has none)
    fireEvent.change(screen.getByTestId('why-fired-date'), { target: { value: '2026-01-07' } })
    fireEvent.click(screen.getByTestId('why-fired-date-go'))
    expect(screen.getByTestId('why-fired-lines').textContent).toContain('It does not hold on this bar.')
    expect(screen.queryByTestId('why-fired-mark')).toBeNull()

    fireEvent.click(toggle)
    expect(screen.queryByTestId('why-fired')).toBeNull()
  })
  it('CONTROL: no bars (a chart with nothing loaded) renders nothing', () => {
    const { container } = render(<DockInsight lane="formula" definition={formula} bars={[]} />)
    expect(container.innerHTML).toBe('')
  })
})

describe('DockInsight — the Pine lane', () => {
  it('⭐ "Inspect a bar" mounts the bar inspector on the working script, open', async () => {
    render(<DockInsight lane="pine" source={PINE} bars={BARS} tf="D" sym="AAPL" />)
    expect(screen.queryByTestId('inspect-stub')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: INSIGHT_LABEL.pine }))
    const stub = await screen.findByTestId('inspect-stub')
    expect(stub.getAttribute('data-source')).toBe(PINE)
    expect(stub.getAttribute('data-bars')).toBe(String(BARS.length))
    expect(stub.getAttribute('data-open')).toBe('true')
  })
  it('CONTROL: no lane renders nothing', () => {
    const { container } = render(<DockInsight lane={null} source="return 1" bars={BARS} />)
    expect(container.innerHTML).toBe('')
  })
})

// ⭐ (2026-12-09) A BAR CLICKED ON THE CHART is the picked bar while a panel is open (`chart/barClickChannel.js`)
function channel() {
  const ch = createBarClickChannel()
  return { ch, onBarClick: barClickSubscriber({ current: ch }) }
}

describe('DockInsight — a bar clicked on the chart', () => {
  it('⭐ formula: an open panel shows the hint and explains the clicked bar', async () => {
    const { ch, onBarClick } = channel()
    render(<DockInsight lane="formula" definition={formula} bars={BARS} onBarClick={onBarClick} />)
    fireEvent.click(screen.getByRole('button', { name: INSIGHT_LABEL.formula }))
    await screen.findAllByTestId('why-fired-bar')
    expect(screen.getByTestId('dock-insight-hint').textContent).toBe(CLICK_HINT)
    expect(ch.size()).toBe(1)
    expect(screen.queryByTestId('why-fired-lines')).toBeNull()
    act(() => { ch.emit({ index: 2 }) })                            // 2026-01-07, close 12: does not hold
    expect(screen.getByTestId('why-fired-lines').textContent).toContain('It does not hold on this bar.')
    act(() => { ch.emit({ index: 9 }) })                            // the newest bar, close 17: holds (and it is the newest bar it fired on)
    expect(screen.getByTestId('why-fired-lines').textContent).toContain('It holds on this bar.')
    expect(screen.getAllByTestId('why-fired-bar')[0].getAttribute('aria-pressed')).toBe('true')
    // closing the panel stops listening
    fireEvent.click(screen.getByRole('button', { name: INSIGHT_LABEL.formula }))
    expect(ch.size()).toBe(0)
  })
  it('CONTROL: with no panel open nothing listens, and a click does nothing to the dock', () => {
    const { ch, onBarClick } = channel()
    const { container } = render(<DockInsight lane="formula" definition={formula} bars={BARS} onBarClick={onBarClick} />)
    const before = container.innerHTML
    expect(ch.size()).toBe(0)
    act(() => { ch.emit({ index: 2 }) })
    expect(container.innerHTML).toBe(before)
    expect(screen.queryByTestId('dock-insight-panel')).toBeNull()
  })
  it('CONTROL: a chart with no click feed shows no hint (the panel still picks by list and date)', async () => {
    render(<DockInsight lane="formula" definition={formula} bars={BARS} />)
    fireEvent.click(screen.getByRole('button', { name: INSIGHT_LABEL.formula }))
    await screen.findAllByTestId('why-fired-bar')
    expect(screen.queryByTestId('dock-insight-hint')).toBeNull()
  })
  it('⭐ Pine: the clicked bar is handed to the bar inspector', async () => {
    const { ch, onBarClick } = channel()
    render(<DockInsight lane="pine" source={PINE} bars={BARS} tf="D" onBarClick={onBarClick} />)
    fireEvent.click(screen.getByRole('button', { name: INSIGHT_LABEL.pine }))
    const stub = await screen.findByTestId('inspect-stub')
    expect(stub.getAttribute('data-clicked')).toBe('')
    act(() => { ch.emit({ index: 4 }) })
    expect(screen.getByTestId('inspect-stub').getAttribute('data-clicked')).toBe('4')
  })
})

describe('DockInsight — the JavaScript lane (the real sandbox)', () => {
  const JS = "indicator({ name: 'Mid', pane: 'price', outputs: { mid: { type: 'line', label: 'Mid' }, up: { type: 'line' } } , compute(bar) { return { mid: (bar.high + bar.low) / 2, up: bar.close > 15 } } })"
  it('⭐ every output\'s value on the picked bar, the newest first, then a clicked one', async () => {
    const { ch, onBarClick } = channel()
    render(<DockInsight lane="js" source={JS} bars={BARS} tf="D" onBarClick={onBarClick} />)
    expect(screen.queryByTestId('js-inspect')).toBeNull()        // CONTROL: nothing runs before the press
    fireEvent.click(screen.getByRole('button', { name: INSIGHT_LABEL.js }))
    const rows = await screen.findAllByTestId('js-inspect-row', {}, { timeout: 10000 })
    expect(rows.map((r) => r.getAttribute('data-key'))).toEqual(['mid', 'up'])
    const values = () => screen.getAllByTestId('js-inspect-value').map((v) => v.textContent)
    expect(values()).toEqual(['17', '1'])                         // newest bar: close 17
    act(() => { ch.emit({ index: 1 }) })                          // close 11
    expect(values()).toEqual(['11', '0'])
    expect(screen.getByTestId('js-inspect-when').textContent).not.toContain('latest')
    // the keyboard path: the earlier-bar button
    fireEvent.click(screen.getByRole('button', { name: 'Earlier bar' }))
    expect(values()).toEqual(['10', '0'])
    // a bar by its date
    fireEvent.change(screen.getByTestId('js-inspect-date'), { target: { value: '2026-01-09' } })
    fireEvent.click(screen.getByTestId('js-inspect-date-go'))
    expect(values()).toEqual(['14', '0'])
    expect(screen.getByTestId('js-inspect-limits').textContent).toContain('bar.state')
  }, 20000)
  it('CONTROL: a JavaScript build that declares no outputs says so plainly', async () => {
    const NONE = "indicator({ name: 'Nothing', pane: 'price', outputs: {}, compute(bar) { return {} } })"
    render(<DockInsight lane="js" source={NONE} bars={BARS} tf="D" />)
    fireEvent.click(screen.getByRole('button', { name: INSIGHT_LABEL.js }))
    const none = await screen.findByTestId('js-inspect-none', {}, { timeout: 10000 })
    expect(none.textContent).toBe('This script declares no outputs, so there is nothing to read on a bar.')
    expect(screen.queryByTestId('js-inspect-row')).toBeNull()
  }, 20000)
  it('CONTROL: a script the sandbox refuses names the sandbox\'s reason, no rows', async () => {
    render(<DockInsight lane="js" source="indicator({" bars={BARS} tf="D" />)
    fireEvent.click(screen.getByRole('button', { name: INSIGHT_LABEL.js }))
    expect((await screen.findByTestId('js-inspect-refused', {}, { timeout: 10000 })).textContent).toMatch(/SyntaxError/)
    expect(screen.queryByTestId('js-inspect-row')).toBeNull()
  }, 20000)
})
