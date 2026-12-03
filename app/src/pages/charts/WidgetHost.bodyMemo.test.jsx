// ⚡ (2026-12-01, the owner board's scoreboard 46714318726: Options Flow re-rendered its whole tape inside EVERY timeframe
// press, ~70 ms of time formatting, and every other widget with it) a host re-rendered by a sibling's edit (fresh inline
// handlers, the same widget object) does not re-render its body; its own opts, its colour and its context still do, and
// the body's opts writer always reaches the newest handler.
import { render, act } from '@testing-library/react'
import { vi } from 'vitest'
import { WorkspaceContext } from './WorkspaceContext'
import WidgetHost from './WidgetHost'

const seen = vi.hoisted(() => ({ renders: 0, last: null }))
vi.mock('./widgets/ThemesWidget', () => ({
  default: (props) => { seen.renders += 1; seen.last = props; return <div data-testid="body-themes">THEMES</div> },
}))

const wsValue = { groupSyms: { A: null, B: null, C: null, D: null }, setGroupSym: () => {} }
const host = (widget, onReplaceWidget, ws = wsValue) => (
  <WorkspaceContext.Provider value={ws}>
    <WidgetHost widget={widget} onRemove={() => {}} onColorChange={() => {}} onOptsChange={() => {}} onReplaceWidget={onReplaceWidget} />
  </WorkspaceContext.Provider>
)

test('a sibling edit (new handlers, the same widget) re-renders no body; its own opts and colour do', () => {
  seen.renders = 0
  const w = { id: 't1', type: 'themes', color: 'A', opts: { view: 'x' } }
  const r = render(host(w, () => {}))
  const first = seen.renders
  expect(first).toBeGreaterThan(0)
  for (let i = 0; i < 5; i++) r.rerender(host(w, () => {}))
  expect(seen.renders).toBe(first)
  r.rerender(host({ ...w, opts: { view: 'y' } }, () => {}))
  expect(seen.renders).toBeGreaterThan(first)
  const second = seen.renders
  r.rerender(host({ ...w, opts: { view: 'y' }, color: 'B' }, () => {}))
  expect(seen.renders).toBeGreaterThan(second)
})

test("the body's opts writer is stable and reaches the newest host's handler", () => {
  seen.renders = 0
  const w = { id: 't2', type: 'themes', color: 'A', opts: { view: 'x' } }
  const a = vi.fn(), b = vi.fn()
  const r = render(host(w, a))
  const writer = seen.last.onOptsChange
  r.rerender(host(w, b))
  act(() => { writer({ view: 'z' }) })
  expect(a).not.toHaveBeenCalled()
  expect(b).toHaveBeenCalledTimes(1)
  expect(b.mock.calls[0][0]).toBe('t2')
  expect(b.mock.calls[0][1].opts).toEqual({ view: 'z' })
})
