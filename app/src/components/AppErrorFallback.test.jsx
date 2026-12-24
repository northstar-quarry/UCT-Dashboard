// QA pass 3 (2026-12-21): offline in the phone app, a tab tap onto a page never opened showed "Something went wrong on
// this page · Error type: Error". Offline is not an error of the page: the fallback says so and names no error type.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, act, cleanup, fireEvent, waitFor } from '@testing-library/react'
import AppErrorFallback from './AppErrorFallback'
import { __resetSheetHistory } from './mobile/useSheetHistory'

const setOnline = (v) => vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(v)

afterEach(() => vi.restoreAllMocks())

describe('AppErrorFallback', () => {
  it('offline: says the member is offline, no error type, and a 44 px Try again', () => {
    setOnline(false)
    render(<AppErrorFallback error={new Error('Importing a module script failed.')} />)
    expect(screen.getByRole('heading').textContent).toBe('You are offline')
    expect(screen.queryByText(/Error type/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Try again' }).style.minHeight).toBe('44px')
  })

  it('follows the connection: back online it is the ordinary error screen', () => {
    const spy = setOnline(false)
    render(<AppErrorFallback error={new Error('x')} />)
    spy.mockReturnValue(true)
    act(() => { window.dispatchEvent(new Event('online')) })
    expect(screen.getByRole('heading').textContent).toBe('Something went wrong on this page')
  })

  it('CONTROL: online, an error shows its type', () => {
    setOnline(true)
    render(<AppErrorFallback error={new TypeError('boom')} />)
    expect(screen.getByRole('heading').textContent).toBe('Something went wrong on this page')
    expect(screen.getByText('TypeError')).toBeTruthy()
  })
})

// Help, Release 2 (spec B5 and E3): the error screen can report itself. Inside the shell the Help host opens the
// panel; when the whole app has fallen there is no host, so this screen loads the panel's chunk itself; when that
// chunk cannot load either, a plain link to the Support page. It never reloads the page to get there.
describe('AppErrorFallback: "Report this"', () => {
  const ctl = { fail: false, real: false, loads: 0, props: null }
  const panelChunk = () => {
    if (ctl.fail) throw new Error('Failed to fetch dynamically imported module')
    ctl.loads += 1
    return {
      default: (props) => {
        ctl.props = props
        return <div role="dialog" aria-label="the report panel"><button onClick={props.onClose}>close panel</button></div>
      },
    }
  }
  // a fresh screen each time: its door to the panel keeps the loaded chunk in module state
  async function fresh() {
    vi.resetModules()
    if (ctl.real) vi.doUnmock('./help/ReportPanel')
    else vi.doMock('./help/ReportPanel', panelChunk)
    const Screen = (await import('./AppErrorFallback')).default
    const door = await import('./feedbackDoor')
    return { Screen, door }
  }
  const frame = () => act(() => new Promise((resolve) => requestAnimationFrame(() => resolve())))
  const reportButton = () => screen.getByRole('button', { name: 'Report this' })

  beforeEach(() => {
    __resetSheetHistory()
    Object.assign(ctl, { fail: false, real: false, loads: 0, props: null })
    setOnline(true)
  })
  afterEach(() => {
    cleanup()
    vi.doUnmock('./help/ReportPanel')
  })

  it('is the third button on the error screen and on the offline screen, 44 px tall', async () => {
    const { Screen } = await fresh()
    const { unmount } = render(<Screen error={new TypeError('boom')} />)
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Reload page', 'Back to dashboard', 'Report this'])
    expect(reportButton().style.minHeight).toBe('44px')
    expect(reportButton().getAttribute('type')).toBe('button')
    unmount()
    setOnline(false)
    render(<Screen error={new Error('x')} />)
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Try again', 'Back to dashboard', 'Report this'])
    // nothing is loaded and nothing is drawn until it is pressed
    expect(ctl.loads).toBe(0)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('inside the shell (a Help host is mounted): asks the host for a problem report marked as a crash, from this button', async () => {
    const { Screen, door } = await fresh()
    const release = door.markFeedbackMenuMounted()
    const asked = []
    const onAsk = (e) => asked.push(e.detail)
    window.addEventListener(door.OPEN_REPORT_EVENT, onAsk)
    try {
      render(<Screen error={new TypeError('boom')} inShell />)
      fireEvent.click(reportButton())
      await frame()
      expect(asked).toHaveLength(1)
      expect(asked[0].kind).toBe('problem')
      expect(asked[0].context).toEqual({ crash: true })
      expect(asked[0].prefill).toBe('')
      expect(asked[0].returnTo).toBe(reportButton())
      // the host draws the panel: this screen loads no chunk of its own and draws none
      expect(ctl.loads).toBe(0)
      expect(screen.queryByRole('dialog')).toBeNull()
    } finally {
      window.removeEventListener(door.OPEN_REPORT_EVENT, onAsk)
      release()
    }
  })

  it('with the whole app down (no host): loads the panel itself, standalone, marked as a crash', async () => {
    const { Screen, door } = await fresh()
    expect(door.feedbackMenuMounted()).toBe(false)
    const asked = []
    const onAsk = (e) => asked.push(e.detail)
    window.addEventListener(door.OPEN_REPORT_EVENT, onAsk)
    try {
      render(<Screen error={new TypeError('boom')} />)
      fireEvent.click(reportButton())
      await screen.findByRole('dialog', { name: 'the report panel' })
      expect(ctl.loads).toBe(1)
      expect(ctl.props.standalone).toBe(true)
      expect(ctl.props.kind).toBe('problem')
      expect(ctl.props.context).toEqual({ crash: true })
      expect(ctl.props.returnTo).toBe(reportButton())
      await frame()
      expect(asked).toEqual([])   // nobody is there to answer the door, so it is not knocked on
      fireEvent.click(screen.getByText('close panel'))
      expect(screen.queryByRole('dialog')).toBeNull()
      // the error screen itself is untouched under it
      expect(screen.getByRole('heading').textContent).toBe('Something went wrong on this page')
    } finally {
      window.removeEventListener(door.OPEN_REPORT_EVENT, onAsk)
    }
  })

  it('⛔ when the panel cannot load either: a plain link to the Support page\'s form, and no reload', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const reload = vi.fn()
    const realLocation = window.location
    Object.defineProperty(window, 'location', { configurable: true, value: { ...realLocation, reload } })
    try {
      ctl.fail = true
      const { Screen } = await fresh()
      render(<Screen error={new TypeError('boom')} />)
      fireEvent.click(reportButton())
      const link = await screen.findByRole('link', { name: 'Report this on the Support page' })
      expect(link.getAttribute('href')).toBe('/support?view=new')
      expect(link.style.minHeight).toBe('44px')
      // Fix round 2: the link arrives after a wait, with nothing said. It is announced (a status holds it) and it takes
      // focus, as the Help host's own stand-in link does.
      const status = screen.getByRole('status')
      expect(status.contains(link)).toBe(true)
      expect(status.textContent).toBe('Report this on the Support page')
      expect(document.activeElement).toBe(link)
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(reload).not.toHaveBeenCalled()
      // the three buttons are still there
      expect(screen.getAllByRole('button')).toHaveLength(3)
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: realLocation })
    }
  })

  it('the link takes focus once, as it appears: a later change on the screen does not pull focus back to it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    ctl.fail = true
    const { Screen } = await fresh()
    const spy = setOnline(true)
    render(<Screen error={new TypeError('boom')} />)
    fireEvent.click(reportButton())
    const link = await screen.findByRole('link', { name: 'Report this on the Support page' })
    expect(document.activeElement).toBe(link)
    const reload = screen.getByRole('button', { name: 'Reload page' })
    reload.focus()                                          // the member moves on
    spy.mockReturnValue(false)
    act(() => { window.dispatchEvent(new Event('offline')) })   // the screen draws again (it is the offline screen now)
    expect(screen.getByRole('heading').textContent).toBe('You are offline')
    expect(screen.getByRole('link', { name: 'Report this on the Support page' })).toBe(link)
    expect(document.activeElement).not.toBe(link)
  })

  it('a second press tries the chunk again, and the link gives way to the panel once it loads', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    ctl.fail = true
    const { Screen } = await fresh()
    render(<Screen error={new TypeError('boom')} />)
    fireEvent.click(reportButton())
    await screen.findByRole('link', { name: 'Report this on the Support page' })
    ctl.fail = false
    vi.doMock('./help/ReportPanel', panelChunk)
    fireEvent.click(reportButton())
    await screen.findByRole('dialog', { name: 'the report panel' })
    expect(screen.queryByRole('link', { name: 'Report this on the Support page' })).toBeNull()
  })

  it('the real panel opens over the dead app with no router and no session, and its report says the page crashed', async () => {
    ctl.real = true
    const sent = []
    globalThis.fetch = vi.fn(async (url, init) => {
      sent.push({ url, body: JSON.parse(init.body) })
      return new Response(JSON.stringify({ id: 'r_1', public_no: 12, kind: 'problem', status_word: 'Sent', created: 1 }), { status: 200 })
    })
    const { Screen } = await fresh()
    render(<Screen error={new TypeError('boom')} />)
    fireEvent.click(reportButton())
    await screen.findByRole('dialog', { name: 'Report a problem' }, { timeout: 4000 })
    const box = screen.getByRole('textbox')
    await waitFor(() => expect(document.activeElement).toBe(box))
    fireEvent.change(box, { target: { value: 'The page fell over' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('heading', { name: 'Sent. Report 12.' })
    expect(sent).toHaveLength(1)
    expect(sent[0].url).toBe('/api/auth/reports')
    expect(sent[0].body.kind).toBe('problem')
    expect(sent[0].body.context.crash).toBe(true)
    // standalone: "See your reports" is a plain link (there is no router to ask)
    expect(screen.getByRole('link', { name: 'See your reports' }).getAttribute('href')).toBe('/support')
    // closing it hands focus back to the button that opened it
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(reportButton())
  })
})
