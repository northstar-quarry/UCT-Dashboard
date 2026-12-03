// ⚡ (2026-12-02, the timeframe press: cloud rig 46967344880, ~130 ms of board-wide render a press at 4x CPU after the
// frame) AN INTEGRATED CHART'S BODY IS NOT RE-RENDERED BY ITS HOST'S RE-RENDER. A timeframe press writes the board's
// layout after the frame, the board renders every widget host with fresh inline handlers, and the integrated chart
// header's chrome (WidgetChromeContext: the link dot and window controls, cloned from the host's header) was a new
// value every host render: every chart on the board re-rendered its widget and its pane(s) for a press on ONE chart.
//   C1 (red first) a host re-render with fresh handlers and the same widget re-renders no integrated chart body
//   C2 (control) the chrome still follows what it shows (the link colour), and its controls reach the NEWEST handlers
import { render, act } from '@testing-library/react'
import { useContext } from 'react'
import { vi } from 'vitest'
import { WorkspaceContext } from './WorkspaceContext'
import { WidgetChromeContext } from './widgetChromeContext'
import WidgetHost from './WidgetHost'

const seen = vi.hoisted(() => ({ renders: 0, chrome: null }))
vi.mock('./widgets/ChartWidget', () => ({
  default: function ChartStub() {
    const chrome = useContext(WidgetChromeContext)
    seen.renders += 1
    seen.chrome = chrome
    return <div data-testid="body-chart">{chrome ? chrome.left : null}{chrome ? chrome.right : null}</div>
  },
}))

const wsValue = { groupSyms: { A: null, B: null, C: null, D: null }, setGroupSym: () => {} }
const host = (widget, h = {}) => (
  <WorkspaceContext.Provider value={wsValue}>
    <WidgetHost widget={widget} integratedChartHeader uctFrame
      onRemove={h.onRemove || (() => {})} onColorChange={() => {}} onOptsChange={() => {}}
      onReplaceWidget={h.onReplaceWidget || (() => {})} onPopOut={h.onPopOut || (() => {})} />
  </WorkspaceContext.Provider>
)

test('C1 (red first) a host re-render with fresh handlers and the same widget re-renders no integrated chart body', () => {
  seen.renders = 0
  const w = { id: 'c1', type: 'chart', color: 'A', opts: { tf: 'D' } }
  const r = render(host(w))
  expect(seen.chrome, 'NON-VACUITY: the chart is not integrated, so this proves nothing').toBeTruthy()
  const first = seen.renders
  for (let i = 0; i < 5; i++) r.rerender(host(w))
  expect(seen.renders - first, 'integrated chart body renders for 5 host re-renders that changed nothing it shows').toBe(0)
})

test('C2 (control) the chrome follows the link colour, and its controls reach the newest handlers', () => {
  seen.renders = 0
  const w = { id: 'c2', type: 'chart', color: 'A', opts: { tf: 'D' } }
  const r = render(host(w))
  const before = seen.renders
  const chromeA = seen.chrome
  r.rerender(host({ ...w, color: 'B' }))
  expect(seen.renders, 'a colour change never reached the chart').toBeGreaterThan(before)
  expect(seen.chrome, 'the chrome kept the old colour').not.toBe(chromeA)
  const a = vi.fn(), b = vi.fn()
  r.rerender(host({ ...w, color: 'B' }, { onRemove: a }))
  r.rerender(host({ ...w, color: 'B' }, { onRemove: b }))
  const removeProp = seen.chrome.right.props.onRemove
  expect(typeof removeProp, 'NON-VACUITY: the controls carry no remove handler').toBe('function')
  act(() => { removeProp() })
  expect(a).not.toHaveBeenCalled()
  expect(b).toHaveBeenCalledTimes(1)
})
