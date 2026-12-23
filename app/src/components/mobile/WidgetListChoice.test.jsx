import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'

vi.mock('../../lib/appToast', () => ({ showAppToast: vi.fn() }))

import { showAppToast } from '../../lib/appToast'
import { getWidgetConfig, hasNativeCapability, setWidgetDefaultList } from '../../lib/nativeBridge'
import WidgetListChoice from './WidgetListChoice'

// A real v12 shell: the bridge's own capability check runs (no mock of nativeBridge), so a missing method or a
// missing capability row in nativeBridge.js turns these red.
function installShell({ defaultList = null, placed = 1, capabilities = ['widgets', 'widget-config'] } = {}) {
  const widgets = {
    reload: vi.fn(async () => {}),
    getConfig: vi.fn(async () => ({ defaultList, placed })),
    setDefaultList: vi.fn(async () => {}),
  }
  window.uctNative = { platform: 'ios', bridgeVersion: 12, capabilities, widgets }
  return widgets
}

beforeEach(() => { vi.clearAllMocks() })
afterEach(() => { cleanup(); delete window.uctNative; vi.unstubAllGlobals() })

describe('nativeBridge widget-config (bridge v12)', () => {
  it('is absent in a browser and on a shell without the capability', async () => {
    expect(hasNativeCapability('widget-config')).toBe(false)
    expect(await getWidgetConfig()).toBe(null)
    expect(await setWidgetDefaultList({ id: 'a1', name: 'A' })).toBe(false)
    installShell({ capabilities: ['widgets'] })
    expect(hasNativeCapability('widget-config')).toBe(false)
  })

  it('a v12 shell has it; setWidgetDefaultList passes {id, name} or null and nothing else', async () => {
    const w = installShell()
    expect(hasNativeCapability('widget-config')).toBe(true)
    expect(await setWidgetDefaultList({ id: 'abc', name: '  Leaders  ', symbols: ['NVDA'] })).toBe(true)
    expect(w.setDefaultList).toHaveBeenLastCalledWith({ id: 'abc', name: 'Leaders' })
    await setWidgetDefaultList(null)
    expect(w.setDefaultList).toHaveBeenLastCalledWith(null)
  })
})

describe('WidgetListChoice: "Show on my widget" in the list menu', () => {
  it('renders nothing outside the app (and never asks the shell)', async () => {
    const { container } = render(<WidgetListChoice listId="abc" listName="Leaders" />)
    await new Promise((r) => setTimeout(r, 0))
    expect(container.innerHTML).toBe('')
  })

  it('offers "Show on my widget" for a list that is not on it, and sets it', async () => {
    const w = installShell({ defaultList: { id: 'other', name: 'Other' } })
    const onDone = vi.fn()
    render(<WidgetListChoice listId="abc" listName="Leaders" onDone={onDone} />)
    const btn = await screen.findByTestId('widget-list-choice')
    expect(btn.textContent).toBe('Show on my widget')
    expect(btn.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(btn)
    await waitFor(() => expect(w.setDefaultList).toHaveBeenCalledWith({ id: 'abc', name: 'Leaders' }))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(showAppToast).toHaveBeenCalledWith('Leaders is on your widget.')
  })

  it('checks the list the widget shows now, and "Follow default" clears it', async () => {
    const w = installShell({ defaultList: { id: 'abc', name: 'Leaders' } })
    render(<WidgetListChoice listId="abc" listName="Leaders" />)
    const btn = await screen.findByTestId('widget-list-choice')
    expect(btn.getAttribute('aria-checked')).toBe('true')
    expect(btn.textContent).toContain('On my widget')
    fireEvent.click(btn)
    expect(w.setDefaultList).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('widget-list-follow-default'))
    await waitFor(() => expect(w.setDefaultList).toHaveBeenCalledWith(null))
    expect(showAppToast).toHaveBeenCalledWith("Your widget shows Today's list.")
  })

  it('has no "Follow default" while the widget already follows the default', async () => {
    installShell({ defaultList: null })
    render(<WidgetListChoice listId="abc" listName="Leaders" />)
    await screen.findByTestId('widget-list-choice')
    expect(screen.queryByTestId('widget-list-follow-default')).toBe(null)
  })

  it('says how to add the widget when none is placed', async () => {
    installShell({ placed: 0 })
    render(<WidgetListChoice listId="abc" listName="Leaders" />)
    fireEvent.click(await screen.findByTestId('widget-list-choice'))
    await waitFor(() => expect(showAppToast).toHaveBeenCalledWith(
      'Leaders will show on your widget. Add the UCT widget from your Home Screen.'))
  })

  it("Flagged is sent as its row id (the widget's id), never the page's 'flagged'", async () => {
    const w = installShell({ defaultList: { id: 'f-row-1', name: 'Flagged' } })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ id: 'f-row-1', name: 'Flagged' }) })))
    render(<WidgetListChoice listId="flagged" listName="Flagged" />)
    const btn = await screen.findByTestId('widget-list-choice')
    expect(fetch).toHaveBeenCalledWith('/api/watchlists/flagged', expect.anything())
    expect(btn.getAttribute('aria-checked')).toBe('true')
    w.getConfig.mockResolvedValue({ defaultList: null, placed: 1 })
    cleanup()
    render(<WidgetListChoice listId="flagged" listName="Flagged" />)
    fireEvent.click(await screen.findByTestId('widget-list-choice'))
    await waitFor(() => expect(w.setDefaultList).toHaveBeenCalledWith({ id: 'f-row-1', name: 'Flagged' }))
  })
})

describe('Watchlists list menu: the chooser stays out of the page chunk', () => {
  const src = readFileSync(path.resolve(globalThis.process.cwd(), 'src/pages/Watchlists.jsx'), 'utf8')
  it('is lazy-imported and gated on the capability', () => {
    expect(src).toMatch(/lazy\(\(\) => import\('\.\.\/components\/mobile\/WidgetListChoice'\)\)/)
    expect(src).not.toMatch(/^import .*WidgetListChoice/m)
    expect(src).toMatch(/hasNativeCapability\('widget-config'\)[\s\S]{0,400}<WidgetListChoice/)
  })
})
