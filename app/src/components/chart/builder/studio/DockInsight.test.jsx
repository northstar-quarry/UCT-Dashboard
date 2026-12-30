// "Why did it fire?" / "Inspect a bar" in the conversation dock (`DockInsight.jsx`).
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import DockInsight from './DockInsight'
import { insightLane, INSIGHT_LABEL } from './insightLane'

// The Pine reader computes through the engine; here only what the dock hands it is under test.
vi.mock('../inspect/InspectBarPanel', () => ({
  default: (props) => (
    <div data-testid="inspect-stub" data-source={props.source} data-bars={props.bars.length} data-tf={props.tf}
      data-open={props.defaultOpen ? 'true' : 'false'} />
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
  it('a JavaScript program: the same question as a formula', () => {
    expect(insightLane({ working: null, workingScript: { lane: 'js', source: 'x' } })).toBe('script')
    expect(INSIGHT_LABEL.script).toBe(INSIGHT_LABEL.formula)
  })
  it('CONTROL: a script beside the indicator being worked on, one with no text, or nothing built offers no reader', () => {
    expect(insightLane({ working: null, workingScript: { lane: 'js', source: 'return 1', companion: true } })).toBeNull()
    expect(insightLane({ working: null, workingScript: { lane: 'js', source: ' ' } })).toBeNull()
    expect(insightLane({ working: null, workingScript: { lane: 'other', source: 'x' } })).toBeNull()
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
  it('CONTROL: no lane (JavaScript) renders nothing', () => {
    const { container } = render(<DockInsight lane={null} source="return 1" bars={BARS} />)
    expect(container.innerHTML).toBe('')
  })
})
