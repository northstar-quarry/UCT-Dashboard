// THE WIDGET HOST RE-RENDERS FOR ITS OWN PROPS ONLY (2026-12-02, speed rig 46922771273: every host on the owner's board
// re-rendered for a save and for another chart's timeframe press). WidgetHost is memoized; the board hands it the same
// closures and the same widget object while that widget is unchanged (ChartsWorkspace.cellHandlers.test.jsx).
//   M1 (red first) a parent re-render with the same props commits nothing under the host
//   M2 CONTROL: a new widget object, a new handler, and a context change each still re-render it
import { render } from '@testing-library/react'
import { vi, test, expect } from 'vitest'
import { WorkspaceContext } from './WorkspaceContext'
import WidgetHost from './WidgetHost'

vi.mock('./widgets/ThemesWidget', () => ({ default: () => <div data-testid="body-themes">THEMES</div> }))

// the host reads the workspace's `matchChart` once each time it renders (the body, mocked, reads nothing): its render count
const commits = { n: 0 }
const wsValue = { groupSyms: { A: null, B: null, C: null, D: null }, setGroupSym: () => {}, get matchChart() { commits.n += 1; return null } }
const H = { onRemove: () => {}, onColorChange: () => {}, onOptsChange: () => {}, onReplaceWidget: () => {} }
const tree = (widget, { ws = wsValue, handlers = H, tick = 0 } = {}) => (
  <WorkspaceContext.Provider value={ws}>
    <div data-tick={tick}>
      <WidgetHost widget={widget} {...handlers} />
    </div>
  </WorkspaceContext.Provider>
)

test('M1 (red first) a parent re-render with the same props commits nothing under the host', () => {
  const w = { id: 't1', type: 'themes', color: 'A', opts: { view: 'x' } }
  const r = render(tree(w))
  expect(commits.n, 'CONTROL: the mount committed').toBeGreaterThan(0)
  const first = commits.n
  for (let i = 1; i <= 5; i++) r.rerender(tree(w, { tick: i }))
  expect(r.container.querySelector('[data-tick]').getAttribute('data-tick'), 'CONTROL: the parent did re-render').toBe('5')
  expect(commits.n, 'the host re-rendered with nothing of its own changed').toBe(first)
})

test('M2 CONTROL: its widget, a handler and its context each re-render it', () => {
  const w = { id: 't2', type: 'themes', color: 'A', opts: { view: 'x' } }
  const r = render(tree(w))
  let n = commits.n
  r.rerender(tree({ ...w, opts: { view: 'y' } }))
  expect(commits.n).toBeGreaterThan(n); n = commits.n
  r.rerender(tree({ ...w, opts: { view: 'y' } }, { handlers: { ...H, onOptsChange: () => {} } }))
  expect(commits.n).toBeGreaterThan(n); n = commits.n
  r.rerender(tree({ ...w, opts: { view: 'y' } }, { ws: Object.defineProperties({ chartsTheme: 'light' }, Object.getOwnPropertyDescriptors(wsValue)) }))
  expect(commits.n).toBeGreaterThan(n)
})
