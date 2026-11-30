// (review of #3306, F2) a widget door whose load FAILED here, then loaded elsewhere (door.preload(): another mount, a warm),
// renders the widget on the next render: never the old load error rethrown into the widget's crash fallback.
import { it, expect, vi } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import { WorkspaceContext } from './WorkspaceContext'

const gate = vi.hoisted(() => ({ fails: true }))
vi.mock('./widgets/NhnlPulseWidget', () => {
  if (gate.fails) throw new Error('Failed to fetch dynamically imported module')
  return { default: () => <div data-testid="body-pulse">PULSE</div> }
})
const { default: WidgetHost, __widgetDoorsForTests } = await import('./WidgetHost')
const ws = { groupSyms: { A: null, B: null, C: null, D: null }, setGroupSym: () => {} }
const el = (n) => <WorkspaceContext.Provider value={ws}><WidgetHost key="p" widget={{ id: 'w-p', type: 'nhnlPulse', color: 'A', opts: { n } }} onRemove={() => {}} onColorChange={() => {}} /></WorkspaceContext.Provider>

it('fail, then preload() succeeds elsewhere: the widget renders, no crash fallback, no load message', async () => {
  const { rerender } = render(el(1))
  await screen.findByRole('button', { name: 'Try again' })
  gate.fails = false
  await act(async () => { await __widgetDoorsForTests.nhnlPulse.preload() })
  rerender(el(2))
  expect(await screen.findByTestId('body-pulse')).toBeTruthy()
  expect(screen.queryByText(/could not load/)).toBe(null)
  expect(document.querySelector('[data-widget-error-type]')).toBe(null)
})
