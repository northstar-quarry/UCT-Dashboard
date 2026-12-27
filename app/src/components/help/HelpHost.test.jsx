// The Help host (Release 2 spec E2): the one thing in the entry that answers the Help door. It renders nothing until
// asked, loads the menu and the panel on the first press, and never reloads the page when a chunk cannot load.
// The Help menu is Builder C's: mocked here. The panel is a stub that shows its props, except where a test asks for
// the real one (ctl.realPanel).
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HELP_DOORS, feedbackMenuMounted, openFeedback, openReport } from '../feedbackDoor'
import { openNotebookDoor } from '../../pages/journal-2-0/lib/notebookDoors'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import { restoreWindow, wide } from './testing/reportWindow'

const ctl = vi.hoisted(() => ({
  user: { id: 'm1' },
  failMenu: false,
  failPanel: false,
  realPanel: false,
  loads: { menu: 0, panel: 0 },
  menuProps: null,
  panelProps: null,
  resetDrafts: null,
  takeFocus: null,
  takeFocusAnswer: false,
  noTakeFocus: false,
  stopRecording: null,
  recordingLive: false,
  unreadAsked: [],
  shortcuts: null,
  unbound: 0,
  shortcutsThrow: false,
  isPaid: undefined,
  status: null,
  statusAsked: [],
}))

vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: ctl.user, isPaid: ctl.isPaid }) }))
// What is known to be wrong (2026-12-26): the hook's answer is set here, so this file reads nothing over the network.
vi.mock('../../hooks/useSupportStatus', () => ({
  SUPPORT_STATUS_KEY: '/api/support/status',
  default: (enabled) => { ctl.statusAsked.push(enabled); return enabled ? ctl.status : null },
}))
vi.mock('../../hooks/useSupportUnread', () => ({
  default: (enabled) => { ctl.unreadAsked.push(enabled); return enabled ? 2 : 0 },
}))
vi.mock('../../pages/command/shortcutRegistry', () => ({
  registerShortcuts: (map) => {
    if (ctl.shortcutsThrow) throw new Error('unknown shortcut: help.report')
    ctl.shortcuts = map
    return () => { ctl.unbound += 1; ctl.shortcuts = null }
  },
}))
// The two lazy chunks. Registered again for every fresh host (vi.doMock), so each case decides whether a chunk loads:
// a factory that throws is an import() that rejects, which is what a missing or replaced chunk is to the door.
// (props are noted through a call: a component may not write to a variable outside itself)
const seen = (key, props) => { ctl[key] = props }
const menuChunk = () => {
  if (ctl.failMenu) throw new Error('Failed to fetch dynamically imported module')
  ctl.loads.menu += 1
  return {
    default: (props) => {
      seen('menuProps', props)
      return (
        <div role="menu" aria-label="Help">
          <span data-testid="unread">{props.unread}</span>
          <button role="menuitem" onClick={() => props.onReport('idea')}>Share an idea</button>
          <button role="menuitem" onClick={props.onClose}>close menu</button>
        </div>
      )
    },
  }
}
const panelChunk = () => {
  if (ctl.failPanel) throw new Error('Failed to fetch dynamically imported module')
  ctl.loads.panel += 1
  const Stub = (props) => {
    seen('panelProps', props)
    return (
      <div role="dialog" aria-label={`panel:${props.kind}`}>
        <button onClick={props.onClose}>close panel</button>
        <button onClick={() => props.onNavigate('/support')}>go to reports</button>
      </div>
    )
  }
  ctl.resetDrafts = vi.fn()
  Stub.resetDrafts = ctl.resetDrafts
  // the real one answers true when it moved focus into the panel, false when focus was already inside it
  ctl.takeFocus = vi.fn(() => ctl.takeFocusAnswer)
  if (!ctl.noTakeFocus) Stub.takeFocus = ctl.takeFocus
  // the real one stops a recording that is live and answers true; with none, false
  ctl.stopRecording = vi.fn(() => ctl.recordingLive)
  Stub.stopRecording = ctl.stopRecording
  return { default: Stub }
}

// A fresh host each time: the two doors keep a loaded chunk in module state.
async function freshHost() {
  vi.resetModules()
  vi.doMock('./HelpMenu', menuChunk)
  if (ctl.realPanel) vi.doUnmock('./ReportPanel')
  else vi.doMock('./ReportPanel', panelChunk)
  return (await import('./HelpHost')).default
}

function Where() {
  const { pathname } = useLocation()
  return <output data-testid="where">{pathname}</output>
}
function Go() {
  const navigate = useNavigate()
  return <button onClick={() => navigate('/breadth')}>go to breadth</button>
}

async function mount({ at = '/charts' } = {}) {
  const HelpHost = await freshHost()
  const utils = render(
    <MemoryRouter initialEntries={[at]}>
      <button>opener one</button>
      <button>opener two</button>
      <Go />
      <Where />
      <HelpHost />
    </MemoryRouter>,
  )
  const again = () => utils.rerender(
    <MemoryRouter initialEntries={[at]}>
      <button>opener one</button>
      <button>opener two</button>
      <Go />
      <Where />
      <HelpHost />
    </MemoryRouter>,
  )
  return { HelpHost, again, ...utils }
}
const one = () => screen.getByText('opener one')
const two = () => screen.getByText('opener two')
const panel = (kind) => screen.findByRole('dialog', { name: `panel:${kind}` })
const frame = () => act(() => new Promise((resolve) => requestAnimationFrame(() => resolve())))

beforeEach(() => {
  __resetSheetHistory()
  wide()
  Object.assign(ctl, {
    user: { id: 'm1' }, failMenu: false, failPanel: false, realPanel: false, menuProps: null, panelProps: null,
    resetDrafts: null, takeFocus: null, takeFocusAnswer: false, noTakeFocus: false, stopRecording: null, recordingLive: false,
    unreadAsked: [], shortcuts: null,
    unbound: 0, shortcutsThrow: false, isPaid: undefined, status: null, statusAsked: [],
  })
  ctl.loads = { menu: 0, panel: 0 }
  globalThis.fetch = vi.fn(async () => new Response('{}', { status: 200 }))
})
afterEach(() => {
  cleanup()
  restoreWindow()
  document.body.style.overflow = ''
  vi.restoreAllMocks()
})

describe('until it is asked', () => {
  it('draws nothing, loads neither chunk, and asks for no unread count', async () => {
    const { container } = await mount()
    await frame()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(container.querySelector('[data-help-missed]')).toBeNull()
    expect(ctl.loads).toEqual({ menu: 0, panel: 0 })
    expect(ctl.unreadAsked.every((asked) => asked === false)).toBe(true)
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('says a host is mounted while it is, and not after', async () => {
    const { unmount } = await mount()
    // the fresh host counts on its own copy of the door module; the door a page calls is the same event either way
    const door = await import('../feedbackDoor')
    expect(door.feedbackMenuMounted()).toBe(true)
    unmount()
    expect(door.feedbackMenuMounted()).toBe(false)
    expect(feedbackMenuMounted()).toBe(false)
  })
})

// 2026-12-27: on the live site the one-time "Meet Compass" tip sat across the middle of the report panel. The host
// holds the first-run stage (components/firstRun/firstRunStage.js) exactly while the menu or the panel is up, so a
// tip waits. (The fresh host has its own copy of that module, like the door above.)
describe('a one-time tip waits while Help is open', () => {
  it('the stage is held while the panel is open, and let go when it closes', async () => {
    await mount()
    const stage = await import('../firstRun/firstRunStage')
    expect(stage.isFirstRunStageHeld()).toBe(false)
    openReport({ kind: 'problem' })
    await panel('problem')
    expect(stage.isFirstRunStageHeld()).toBe(true)
    fireEvent.click(screen.getByText('close panel'))
    await waitFor(() => expect(stage.isFirstRunStageHeld()).toBe(false))
  })

  it('the same for the Help menu, and from the menu into the panel it is never let go', async () => {
    await mount()
    const stage = await import('../firstRun/firstRunStage')
    openFeedback('menu', one())
    await screen.findByRole('menu')
    expect(stage.isFirstRunStageHeld()).toBe(true)
    fireEvent.click(screen.getByText('Share an idea'))
    await panel('idea')
    expect(stage.isFirstRunStageHeld()).toBe(true)
    fireEvent.click(screen.getByText('close panel'))
    await waitFor(() => expect(stage.isFirstRunStageHeld()).toBe(false))
  })

  it('a host that goes away while open lets go', async () => {
    const { unmount } = await mount()
    const stage = await import('../firstRun/firstRunStage')
    openReport({ kind: 'problem' })
    await panel('problem')
    unmount()
    expect(stage.isFirstRunStageHeld()).toBe(false)
  })
})

describe('the report panel', () => {
  it('openReport opens it with the kind, the prefill, the context and the opener', async () => {
    await mount()
    openReport({ kind: 'question', prefill: 'How do alerts work?', context: { board: 'Swing' }, returnTo: one() })
    await panel('question')
    // (a DOM node is compared by identity, never inside a deep matcher: React hangs its fibers on it)
    expect(ctl.panelProps).toMatchObject({ kind: 'question', prefill: 'How do alerts work?', context: { board: 'Swing' }, overModal: false })
    expect(ctl.panelProps.returnTo).toBe(one())
    expect(typeof ctl.panelProps.onNavigate).toBe('function')
    expect(typeof ctl.panelProps.onClose).toBe('function')
    expect(ctl.loads.panel).toBe(1)
    expect(ctl.loads.menu).toBe(0)
  })

  it('with nothing said, it is a problem report with no prefill', async () => {
    await mount()
    openReport()
    await panel('problem')
    expect(ctl.panelProps).toMatchObject({ kind: 'problem', prefill: '', context: null, returnTo: null })
  })

  it('its Close closes it', async () => {
    await mount()
    openReport({ kind: 'idea' })
    await panel('idea')
    fireEvent.click(screen.getByText('close panel'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('asking again while one is open replaces it with the new kind', async () => {
    await mount()
    openReport({ kind: 'problem' })
    await panel('problem')
    openReport({ kind: 'idea' })
    await panel('idea')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
  })

  it('⛔ asking again while the tab is being recorded for the open one: the recording is stopped and that panel stays', async () => {
    await mount()
    openReport({ kind: 'problem' })
    await panel('problem')
    const first = ctl.panelProps
    ctl.recordingLive = true
    openReport({ kind: 'idea', prefill: 'something else' })          // (a door fires on the next frame)
    await waitFor(() => expect(ctl.stopRecording).toHaveBeenCalledTimes(1))
    await frame()
    expect(await panel('problem')).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'panel:idea' })).toBeNull()
    expect(ctl.panelProps.kind).toBe(first.kind)
    expect(ctl.loads.panel).toBe(1)
    // and once nothing is live, a door replaces the panel as it always did
    ctl.recordingLive = false
    openReport({ kind: 'idea' })
    expect(await panel('idea')).toBeTruthy()
  })

  it('stays open across a change of page (a report being written is not lost)', async () => {
    await mount()
    openReport({ kind: 'problem' })
    await panel('problem')
    fireEvent.click(screen.getByText('go to breadth'))
    expect(screen.getByTestId('where').textContent).toBe('/breadth')
    expect(screen.getByRole('dialog', { name: 'panel:problem' })).toBeTruthy()
  })

  it('navigates through the app router', async () => {
    await mount()
    openReport({ kind: 'problem' })
    await panel('problem')
    fireEvent.click(screen.getByText('go to reports'))
    expect(screen.getByTestId('where').textContent).toBe('/support')
  })

  it("the command bar's three rows open it, one per kind", async () => {
    await mount()
    expect(HELP_DOORS).toEqual({ problem: 'help:problem', idea: 'help:idea', question: 'help:question' })
    for (const kind of ['problem', 'idea', 'question']) {
      expect(openNotebookDoor(HELP_DOORS[kind])).toBe(true)
      await panel(kind)
    }
  })

  it('the old feedback door (the stars popup) now opens it as an idea, with the opener', async () => {
    await mount()
    openFeedback('feedback', two())
    await panel('idea')
    expect(ctl.panelProps.returnTo).toBe(two())
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('over another dialog', () => {
  it('a page whose scroll is locked (a dialog is up) gets the panel OVER it', async () => {
    await mount()
    document.body.style.overflow = 'hidden'
    openReport({ kind: 'problem' })
    await panel('problem')
    expect(ctl.panelProps.overModal).toBe(true)
  })

  it("the Help menu's own lock does not count: from the menu, the panel opens as it would have without it", async () => {
    await mount()
    openFeedback('menu', one())
    await screen.findByRole('menu')
    document.body.style.overflow = 'hidden'   // the menu's own sheet, on a phone
    fireEvent.click(screen.getByText('Share an idea'))
    await panel('idea')
    expect(ctl.panelProps.overModal).toBe(false)
  })

  it('a menu opened over a dialog hands that on to the panel', async () => {
    await mount()
    document.body.style.overflow = 'hidden'
    openFeedback('menu', one())
    await screen.findByRole('menu')
    fireEvent.click(screen.getByText('Share an idea'))
    await panel('idea')
    expect(ctl.panelProps.overModal).toBe(true)
  })
})

describe('the Help menu', () => {
  it("openFeedback('menu') opens it with the opener and the unread count", async () => {
    await mount()
    openFeedback('menu', one())
    await screen.findByRole('menu')
    expect(ctl.menuProps).toMatchObject({ anchored: false, unread: 2 })
    expect(ctl.menuProps.returnTo).toBe(one())
    expect(screen.getByTestId('unread').textContent).toBe('2')
    expect(ctl.loads.menu).toBe(1)
    expect(ctl.loads.panel).toBe(0)
    // the count is asked for only while the menu is open
    expect(ctl.unreadAsked.at(-1)).toBe(true)
    fireEvent.click(screen.getByText('close menu'))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(ctl.unreadAsked.at(-1)).toBe(false)
  })

  it("a page's own Help button is a toggle: anchored to it, and the same button pressed again closes the menu", async () => {
    await mount()
    openFeedback('menu', one(), { toggle: true })
    await screen.findByRole('menu')
    expect(ctl.menuProps.anchored).toBe(true)
    openFeedback('menu', one(), { toggle: true })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    // CONTROL: another button's press moves the menu to it instead
    openFeedback('menu', one(), { toggle: true })
    await screen.findByRole('menu')
    openFeedback('menu', two(), { toggle: true })
    await waitFor(() => expect(ctl.menuProps.returnTo).toBe(two()))
    expect(screen.getByRole('menu')).toBeTruthy()
  })

  it('a row of the menu opens the panel for that kind, closes the menu, and keeps the opener for focus', async () => {
    await mount()
    openFeedback('menu', two())
    await screen.findByRole('menu')
    fireEvent.click(screen.getByText('Share an idea'))
    await panel('idea')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(ctl.panelProps.returnTo).toBe(two())
  })

  it('closes on a change of page', async () => {
    await mount()
    openFeedback('menu', one())
    await screen.findByRole('menu')
    fireEvent.click(screen.getByText('go to breadth'))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a signed-out visitor is never asked for an unread count', async () => {
    ctl.user = null
    await mount()
    openFeedback('menu', one())
    await screen.findByRole('menu')
    expect(ctl.unreadAsked.every((asked) => asked === false)).toBe(true)
  })
})

describe('the shortcut (Ctrl or Cmd, Shift, U)', () => {
  const press = () => {
    const event = { preventDefault: vi.fn() }
    act(() => { ctl.shortcuts['help.report'](event) })
    return event
  }

  it('is registered under help.report, opens a problem report, and stops the browser\'s own use of the chord', async () => {
    await mount()
    expect(Object.keys(ctl.shortcuts)).toEqual(['help.report'])
    one().focus()
    const event = press()
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    await panel('problem')
    expect(ctl.panelProps.returnTo).toBe(one())
  })

  it('pressed again with focus inside the panel, it closes the panel', async () => {
    await mount()
    press()
    await panel('problem')
    expect(ctl.takeFocus).not.toHaveBeenCalled()      // opening asks nothing of the panel
    const event = press()                             // the panel answers "focus was already mine"
    expect(ctl.takeFocus).toHaveBeenCalledTimes(1)
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
    press()
    await panel('problem')
  })

  it('⛔ pressed again with focus elsewhere in the page, the panel takes focus and STAYS open', async () => {
    await mount()
    press()
    await panel('problem')
    ctl.takeFocusAnswer = true                        // the panel answers "I have moved focus to my text box"
    const event = press()
    expect(ctl.takeFocus).toHaveBeenCalledTimes(1)
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog', { name: 'panel:problem' })).toBeTruthy()
    expect(ctl.loads.panel).toBe(1)                   // the same panel: not closed and opened again
    // and once focus is inside, the next press closes it
    ctl.takeFocusAnswer = false
    press()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('a panel that cannot say where focus is (its chunk has no takeFocus) closes, as the chord always did', async () => {
    ctl.noTakeFocus = true
    await mount()
    press()
    await panel('problem')
    press()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('is released when the host unmounts', async () => {
    const { unmount } = await mount()
    expect(ctl.unbound).toBe(0)
    unmount()
    expect(ctl.unbound).toBe(1)
  })

  it('a registry that refuses the chord does not take the shell down: every other door still works', async () => {
    ctl.shortcutsThrow = true
    await mount()
    expect(screen.getByText('opener one')).toBeTruthy()
    openReport({ kind: 'idea' })
    await panel('idea')
    openFeedback('menu', one())
    await screen.findByRole('menu')
  })
})

describe('⛔ a chunk that cannot load (offline, or a build that has been replaced)', () => {
  // React reports the load error the boundary catches; that report is expected here
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })

  it('the panel: a plain link to the Support page\'s form, focused; nothing reloads; Close hands focus back', async () => {
    ctl.failPanel = true
    const reload = vi.fn()
    const realLocation = window.location
    Object.defineProperty(window, 'location', { configurable: true, value: { ...realLocation, reload } })
    try {
      await mount()
      one().focus()
      openReport({ kind: 'problem', returnTo: one() })
      const link = await screen.findByRole('link', { name: 'Report this on the Support page' })
      expect(link.getAttribute('href')).toBe('/support?view=new')
      expect(document.activeElement).toBe(link)
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(reload).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Close' }))
      expect(screen.queryByRole('link', { name: 'Report this on the Support page' })).toBeNull()
      expect(document.activeElement).toBe(one())
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: realLocation })
    }
  })

  it('Escape on the note closes it too', async () => {
    ctl.failPanel = true
    await mount()
    openReport({ kind: 'idea', returnTo: two() })
    const link = await screen.findByRole('link', { name: 'Report this on the Support page' })
    fireEvent.keyDown(link, { key: 'Escape' })
    expect(screen.queryByRole('link', { name: 'Report this on the Support page' })).toBeNull()
  })

  it('the next press tries the chunk again, and opens the panel once it loads', async () => {
    ctl.failPanel = true
    await mount()
    openReport({ kind: 'problem' })
    await screen.findByRole('link', { name: 'Report this on the Support page' })
    // back online: the same import() now answers
    ctl.failPanel = false
    vi.doMock('./ReportPanel', panelChunk)
    openReport({ kind: 'problem' })
    await panel('problem')
    expect(screen.queryByRole('link', { name: 'Report this on the Support page' })).toBeNull()
  })

  it('the menu: a plain link to the Support page', async () => {
    ctl.failMenu = true
    await mount()
    openFeedback('menu', one())
    const link = await screen.findByRole('link', { name: 'Open the Support page' })
    expect(link.getAttribute('href')).toBe('/support')
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('⛔ drafts belong to one member', () => {
  it('another member on the page (or a sign-out): every draft the panel holds is dropped', async () => {
    const { again } = await mount()
    openReport({ kind: 'problem' })
    await panel('problem')
    expect(ctl.resetDrafts).not.toHaveBeenCalled()
    // the same member again: nothing is dropped
    ctl.user = { id: 'm1' }
    again()
    expect(ctl.resetDrafts).not.toHaveBeenCalled()
    ctl.user = { id: 'm2' }
    again()
    expect(ctl.resetDrafts).toHaveBeenCalledTimes(1)
    ctl.user = null
    again()
    expect(ctl.resetDrafts).toHaveBeenCalledTimes(2)
  })

  it('a shell that was unmounted by a sign-out and mounted again for someone else still drops them', async () => {
    const HelpHost = await freshHost()
    const ui = () => <MemoryRouter><HelpHost /></MemoryRouter>
    const first = render(ui())
    openReport({ kind: 'problem' })
    await panel('problem')
    first.unmount()
    ctl.user = { id: 'm2' }
    render(ui())
    expect(ctl.resetDrafts).toHaveBeenCalledTimes(1)
  })
})

describe('with the real panel', () => {
  function Page(props) {
    const Host = props.HelpHost
    const [, setTick] = useState(0)
    return (
      <MemoryRouter initialEntries={['/charts']}>
        <button onClick={(e) => { openReport({ kind: 'problem', returnTo: e.currentTarget }); setTick((t) => t + 1) }}>Help</button>
        <Where />
        <Host />
      </MemoryRouter>
    )
  }

  it('⛔ the text box takes focus as it opens, and Escape hands focus back to the opener', async () => {
    ctl.realPanel = true
    const HelpHost = await freshHost()
    render(<Page HelpHost={HelpHost} />)
    const opener = screen.getByRole('button', { name: 'Help' })
    opener.focus()
    fireEvent.click(opener)
    const dialog = await screen.findByRole('dialog', { name: 'Report a problem' })
    const box = screen.getByRole('textbox')
    await waitFor(() => expect(document.activeElement).toBe(box))
    expect(dialog.getAttribute('aria-modal')).toBe('false')
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('the shortcut closes the real panel and focus goes back to where it was', async () => {
    ctl.realPanel = true
    const HelpHost = await freshHost()
    render(<Page HelpHost={HelpHost} />)
    const opener = screen.getByRole('button', { name: 'Help' })
    opener.focus()
    act(() => { ctl.shortcuts['help.report']({ preventDefault() {} }) })
    const box = await screen.findByRole('textbox')
    await waitFor(() => expect(document.activeElement).toBe(box))
    act(() => { ctl.shortcuts['help.report']({ preventDefault() {} }) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('⛔ the shortcut pressed with focus back in the page moves focus to the text box; pressed again there, it closes', async () => {
    ctl.realPanel = true
    const HelpHost = await freshHost()
    render(<Page HelpHost={HelpHost} />)
    const opener = screen.getByRole('button', { name: 'Help' })
    opener.focus()
    act(() => { ctl.shortcuts['help.report']({ preventDefault() {} }) })
    const box = await screen.findByRole('textbox')
    await waitFor(() => expect(document.activeElement).toBe(box))
    fireEvent.change(box, { target: { value: 'half a thought' } })
    // the card leaves the page live: the member goes back to it
    opener.focus()
    expect(document.activeElement).toBe(opener)
    act(() => { ctl.shortcuts['help.report']({ preventDefault() {} }) })
    expect(screen.getByRole('dialog', { name: 'Report a problem' })).toBeTruthy()
    expect(document.activeElement).toBe(box)
    expect(box.value).toBe('half a thought')          // the same panel, not a new one
    act(() => { ctl.shortcuts['help.report']({ preventDefault() {} }) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('⛔ the shortcut pressed inside a layer above the app (the ticker popup, z 8600): the card opens above it', async () => {
    ctl.realPanel = true
    const HelpHost = await freshHost()
    render(<Page HelpHost={HelpHost} />)
    const popup = document.createElement('div')
    popup.style.position = 'fixed'
    popup.style.zIndex = '8600'
    const inside = document.createElement('button')
    inside.textContent = 'flag this ticker'
    popup.appendChild(inside)
    document.body.appendChild(popup)
    try {
      inside.focus()
      act(() => { ctl.shortcuts['help.report']({ preventDefault() {} }) })
      const dialog = await screen.findByRole('dialog', { name: 'Report a problem' })
      expect(dialog.hasAttribute('data-report-card')).toBe(true)
      expect(Number(dialog.style.zIndex)).toBeGreaterThan(8600)
      // closing hands focus back into the popup
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
      expect(document.activeElement).toBe(inside)
    } finally { popup.remove() }
  })

  it('a sent report\'s "See your reports" opens the member\'s list in the panel: the page under it does not change', async () => {
    ctl.realPanel = true
    globalThis.fetch = vi.fn(async (url) => new Response(
      JSON.stringify(url === '/api/auth/tickets' ? [] : { id: 'r1', public_no: 7, kind: 'problem' }), { status: 200 },
    ))
    const HelpHost = await freshHost()
    render(<Page HelpHost={HelpHost} />)
    const at = screen.getByTestId('where').textContent
    fireEvent.click(screen.getByRole('button', { name: 'Help' }))
    const box = await screen.findByRole('textbox')
    fireEvent.change(box, { target: { value: 'Through the host' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    fireEvent.click(await screen.findByRole('link', { name: 'See your reports' }))
    expect(await screen.findByRole('dialog', { name: 'Your reports' })).toBeTruthy()
    expect(screen.getByTestId('where').textContent).toBe(at)
  })
})

describe('what the host hands the menu and the panel (2026-12-26)', () => {
  it('what is known to be wrong is asked for only while the menu or the panel is open, and handed to both as it came', async () => {
    ctl.status = { notice: { text: 'Charts are slow right now. We are on it.' } }
    await mount()
    await frame()
    expect(ctl.statusAsked.every((asked) => asked === false)).toBe(true)
    openFeedback('menu', one())
    await screen.findByRole('menu', { name: 'Help' })
    expect(ctl.menuProps.status).toBe(ctl.status)
    act(() => { ctl.menuProps.onReport('problem') })
    await panel('problem')
    expect(ctl.panelProps.status).toBe(ctl.status)
    fireEvent.click(screen.getByText('close panel'))
    expect(ctl.statusAsked.at(-1)).toBe(false)
  })

  it('"Your reports" in the menu opens the panel on the member’s list, closes the menu, and keeps the menu’s opener', async () => {
    await mount()
    openFeedback('menu', one())
    await screen.findByRole('menu', { name: 'Help' })
    act(() => { ctl.menuProps.onReports() })
    await screen.findByRole('dialog')
    expect(ctl.panelProps.view).toBe('reports')
    expect(ctl.panelProps.returnTo).toBe(one())
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('openReport({ view: "reports" }) opens it on the list; any other word is the form', async () => {
    await mount()
    openReport({ view: 'reports' })
    await screen.findByRole('dialog')
    expect(ctl.panelProps.view).toBe('reports')
    openReport({ kind: 'idea', view: 'everything' })
    await panel('idea')
    expect(ctl.panelProps.view).toBe('')
    openReport({ kind: 'question' })
    await panel('question')
    expect(ctl.panelProps.view).toBe('')
  })

  it('a question asked from the menu’s search arrives holding the words typed', async () => {
    await mount()
    openFeedback('menu', one())
    await screen.findByRole('menu', { name: 'Help' })
    act(() => { ctl.menuProps.onReport('question', 'how do alerts work') })
    await panel('question')
    expect(ctl.panelProps).toMatchObject({ kind: 'question', prefill: 'how do alerts work', view: '' })
  })

  it.each([
    ['a member with a plan', { id: 'm1' }, true, true],
    ['a member whose plan is not known yet', { id: 'm1' }, undefined, true],
    ['a member without a plan', { id: 'm1' }, false, false],
    ['nobody signed in', null, undefined, false],
  ])('Quick Answers while typing: %s', async (_who, user, isPaid, offered) => {
    ctl.user = user
    ctl.isPaid = isPaid
    await mount()
    openReport({ kind: 'problem' })
    await panel('problem')
    expect(ctl.panelProps.answers).toBe(offered)
  })
})

describe('the entry pins (spec E6, trap 1)', () => {
  it('holds both scroll hooks on the component, so they stay in the entry chunk', async () => {
    const HelpHost = await freshHost()
    const hide = (await import('../../hooks/useHideOnScroll')).default
    const locked = (await import('../../hooks/useScrollLocked')).default
    expect(HelpHost.entryPins).toEqual([hide, locked])
  })
})
