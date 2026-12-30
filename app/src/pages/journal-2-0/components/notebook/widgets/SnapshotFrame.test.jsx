// The shared snapshot frame (Task 7): its title row, and the rows it puts into the card's one "…" (See it now, Change, the
// tick for shared pages). With no card around it the frame draws that "…" itself, which is how most cells press it here.
// Asserted by RENDERED TEXT: what a member reads is the thing under test.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, act, renderHook, cleanup } from '@testing-library/react'
import { useState } from 'react'
import { waitFor, within } from '@testing-library/react'
import SnapshotFrame, { useSnapshotFrame, NA, changeKeysOf } from './SnapshotFrame'
import { widgetEmbedNode } from '../../../lib/notebookWidgets'
import { latchNotebookFlags, __resetNotebookFlags } from '../../../lib/offline/notebookFlags'
import { __resetDedicatedQueue } from '../../../lib/dedicatedWidgets'
import { CardHost, choices, choose, menuRow, pressRow, queryRow, rowNames } from '../../../lib/testing/card.testkit'

const ASOF = '2026-10-20T13:14:00Z'

function frame(props = {}) {
  return render(
    <SnapshotFrame title="My P&L and stats" asOf={ASOF} account={false} share={false} editable
      onRefresh={vi.fn(async () => ({ ok: true }))} onShareChange={vi.fn()} sourceLine="Source: linked broker"
      {...props}>
      <span>+$2,840.00</span>
    </SnapshotFrame>,
  )
}

afterEach(() => vi.useRealTimers())

describe('SnapshotFrame header', () => {
  // The one small date is short (its year only when it is not this one); the full stamp is its tooltip.
  it('shows the title, one small date and the source line, and no chip', () => {
    frame()
    expect(screen.getByText('My P&L and stats')).toBeInTheDocument()
    const date = screen.getByText(/^as of Oct 20(, 2026)?, 9:14 AM$/)
    expect(date).toHaveAttribute('title', 'Oct 20, 2026, 9:14 AM ET')
    expect(screen.getByText('Source: linked broker')).toBeInTheDocument()
    for (const chip of ['Snapshot', 'Only you', 'Offline']) expect(screen.queryByText(chip)).toBeNull()
  })

  it('an account kind says when its numbers are out on shared pages, and says nothing while they are not', () => {
    const { unmount } = frame({ account: true, share: true })
    expect(screen.getByText('· shown on shared pages', { exact: false })).toBeInTheDocument()
    unmount()
    frame({ account: true, share: false })
    expect(screen.queryByText(/shared pages/)).toBeNull()
  })

  it('a card around the frame holds its rows: the frame draws no "…" of its own', () => {
    render(<SnapshotFrame title="My P&L and stats" asOf={ASOF} editable onRefresh={vi.fn()} account />, { wrapper: CardHost })
    expect(screen.getAllByRole('button', { name: 'Options for this card' })).toHaveLength(1)
    expect(screen.getByTestId('card-head').querySelector('[data-card-menu]')).not.toBeNull()
    expect(rowNames()).toEqual(['See it now', 'Show on shared pages'])
  })
})

describe('SnapshotFrame controls', () => {
  it('there are no controls when editable is false', () => {
    frame({ editable: false, account: true })
    expect(screen.queryByRole('button', { name: 'Options for this card' })).toBeNull()
  })

  it('R58 I-8: a market kind says "Not shown on shared pages" where an account kind has its tick', () => {
    frame({ account: false })
    expect(rowNames()).toEqual(['See it now', 'Not shown on shared pages'])
    expect(menuRow('Not shown on shared pages')).toBeDisabled()
  })

  it('control: an account kind offers the tick and never the market line', () => {
    frame({ account: true })
    expect(rowNames()).toEqual(['See it now', 'Show on shared pages'])
  })

  it('an account kind gets the tick, and pressing it asks for the new value', () => {
    const onShareChange = vi.fn()
    frame({ account: true, share: false, onShareChange })
    expect(menuRow('Show on shared pages')).toHaveAttribute('role', 'menuitemcheckbox')
    expect(menuRow('Show on shared pages')).toHaveAttribute('aria-checked', 'false')
    pressRow('Show on shared pages')
    expect(onShareChange).toHaveBeenCalledWith(true)
  })

  it('a failed refresh keeps the rendered numbers and says so for 4 seconds', async () => {
    vi.useFakeTimers()
    const onRefresh = vi.fn(async () => ({ ok: false, reason: 'failed' }))
    frame({ onRefresh })
    pressRow('See it now')
    await act(async () => {})
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(screen.getByText("Couldn't refresh. The saved snapshot is unchanged.")).toBeInTheDocument()
    expect(screen.getByText('+$2,840.00')).toBeInTheDocument()
    await act(async () => { vi.advanceTimersByTime(4000) })
    expect(screen.queryByText("Couldn't refresh. The saved snapshot is unchanged.")).toBeNull()
    expect(screen.getByText('+$2,840.00')).toBeInTheDocument()
  })

  it('offline, the refresh says the saved snapshot is shown', async () => {
    frame({ onRefresh: vi.fn(async () => ({ ok: false, reason: 'offline' })) })
    pressRow('See it now')
    await act(async () => {})
    expect(screen.getByText("You're offline. This shows the saved snapshot.")).toBeInTheDocument()
  })

  it('a refresh that throws is a failure, never a crash', async () => {
    frame({ onRefresh: vi.fn(async () => { throw new Error('boom') }) })
    pressRow('See it now')
    await act(async () => {})
    expect(screen.getByText("Couldn't refresh. The saved snapshot is unchanged.")).toBeInTheDocument()
  })
})

// Spec §6 (final review M-10): offline, See it now is disabled with the reason, and comes back online.
describe('SnapshotFrame offline', () => {
  const setOnline = (v) => Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => v })
  afterEach(() => setOnline(true))

  const SAYS = "You're offline. This shows the saved snapshot."

  it('offline: See it now is disabled, in the open menu too; online enables it again', async () => {
    setOnline(false)
    const onRefresh = vi.fn(async () => ({ ok: true }))
    frame({ onRefresh })
    expect(menuRow('See it now')).toBeDisabled()
    pressRow('See it now')
    expect(onRefresh).not.toHaveBeenCalled()
    setOnline(true)
    act(() => { window.dispatchEvent(new Event('online')) })
    expect(menuRow('See it now')).toBeEnabled()
    // ...and the offline event disables it again, in place.
    act(() => { window.dispatchEvent(new Event('offline')) })
    expect(menuRow('See it now')).toBeDisabled()
  })

  it('online: See it now is enabled and nothing is said about being offline (control)', () => {
    frame()
    expect(menuRow('See it now')).toBeEnabled()
    expect(screen.queryByText(SAYS)).toBeNull()
  })

  it('R58 I-3: offline, the card says so as text, not only in a title', () => {
    setOnline(false)
    frame()
    expect(screen.getByText(SAYS).tagName).toBe('P')
    setOnline(true)
    act(() => { window.dispatchEvent(new Event('online')) })
    expect(screen.queryByText(SAYS)).toBeNull()
  })
})

// R58 (UX I-3): the reason of an unknown figure is reachable without hover: in the button's name, and as text once pressed.
describe('NA', () => {
  it('names its reason for a screen reader and shows it as text when pressed', () => {
    render(<NA reason="No price available right now" />)
    const btn = screen.getByRole('button', { name: 'Not known: No price available right now' })
    expect(btn).toHaveTextContent('—')
    expect(btn).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('No price available right now')).toBeNull()
    fireEvent.click(btn)
    expect(screen.getByText('No price available right now')).toBeInTheDocument()
    expect(btn).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(btn)
    expect(screen.queryByText('No price available right now')).toBeNull()
  })
})

// Final review M-1: two writes before a re-render. The host's attrs reach the hook only on the next render, so a
// refresh that resolves in the same frame as the member switching share OFF must not write share back ON.
describe('useSnapshotFrame: two writes in one frame', () => {
  const realFetch = global.fetch
  afterEach(() => { global.fetch = realFetch })
  const PARAMS = { asOf: ASOF, source: 'broker', share: true, netPnl: 100 }

  const pending = () => {
    let answer
    global.fetch = vi.fn(() => new Promise((r) => { answer = r }))
    return (payload) => answer({ ok: true, status: 200, json: async () => payload })
  }

  it('share switched off, then a refresh resolves before any re-render: the refresh keeps share off', async () => {
    const onUpdateParams = vi.fn(() => true)                 // takes the write, never re-renders the hook
    const { result } = renderHook(() => useSnapshotFrame('myPnlStats', { params: PARAMS }, { editable: true, onUpdateParams }))
    const answer = pending()
    let refreshed
    act(() => { refreshed = result.current.onRefresh() })
    act(() => { result.current.onShareChange(false) })
    answer({ asOf: '2026-10-20T15:00:00Z', source: 'broker', netPnl: 250 })
    await act(async () => { await refreshed })
    expect(onUpdateParams).toHaveBeenCalledTimes(2)
    expect(onUpdateParams.mock.calls[0][0].share).toBe(false)          // the switch
    expect(onUpdateParams.mock.calls[1][0]).toMatchObject({ share: false, netPnl: 250 })   // the refresh
  })

  it('control: with no switch in between, the refresh keeps the member share on', async () => {
    const onUpdateParams = vi.fn(() => true)
    const { result } = renderHook(() => useSnapshotFrame('myPnlStats', { params: PARAMS }, { editable: true, onUpdateParams }))
    const answer = pending()
    let refreshed
    act(() => { refreshed = result.current.onRefresh() })
    answer({ asOf: '2026-10-20T15:00:00Z', source: 'broker', netPnl: 250 })
    await act(async () => { await refreshed })
    expect(onUpdateParams).toHaveBeenCalledTimes(1)
    expect(onUpdateParams.mock.calls[0][0]).toMatchObject({ share: true, netPnl: 250 })
  })

  it('a write the host refused is not written through: the next write starts from the node as it is', async () => {
    const onUpdateParams = vi.fn().mockReturnValueOnce(false).mockReturnValue(true)
    const { result } = renderHook(() => useSnapshotFrame('myPnlStats', { params: PARAMS }, { editable: true, onUpdateParams }))
    act(() => { result.current.onShareChange(false) })          // refused: nothing changed on the node
    const answer = pending()
    let refreshed
    act(() => { refreshed = result.current.onRefresh() })
    answer({ asOf: '2026-10-20T15:00:00Z', source: 'broker', netPnl: 250 })
    await act(async () => { await refreshed })
    expect(onUpdateParams.mock.calls[1][0].share).toBe(true)
  })
})


// Wave 10 (Task 10.14, W10-R4): a ready-made dedicated widget refreshes and changes through its own POST door,
// with the member's settings in the body; a phase 1 kind keeps its GET. Asserted by the request the browser
// sends and by the text a member reads. The embeds land in Task 10.15, so a minimal host draws the frame here.
describe('dedicated kinds: See it now and Change through the POST door', () => {
  const realFetch = global.fetch
  afterEach(() => { global.fetch = realFetch; __resetNotebookFlags(); __resetDedicatedQueue() })

  const PROP = {
    asOf: '2026-10-20T14:00:00Z', source: 'broker', since: '2026-10-01', accountId: 'acc-1',
    daily: { limit: 500, used: 100, left: 400 }, trailing: null, lines: ['$400 left today.'], share: true,
  }
  const ok = (body) => ({ ok: true, status: 200, json: async () => body })

  function Embed({ kind, payload, writes, extra = {} }) {
    const [attrs, setAttrs] = useState(() => {
      const a = widgetEmbedNode(kind, payload).attrs
      return { ...a, params: { ...a.params, ...extra } }
    })
    const onUpdateParams = (next) => { writes.push(next); setAttrs((a) => ({ ...a, params: next })); return true }
    const f = useSnapshotFrame(kind, attrs, { editable: true, onUpdateParams })
    return <SnapshotFrame {...f}><p>{(attrs.params.lines || []).join(' ')}</p></SnapshotFrame>
  }

  it('changeKeysOf: the prop-firm limits, and the phase 1 range keys for the tilt check', () => {
    expect(changeKeysOf('myPropFirm')).toEqual(['dailyLoss', 'maxDrawdown', 'since', 'accountId'])
    expect(changeKeysOf('myTiltCheck')).toEqual(['from', 'to'])
    expect(changeKeysOf('myPlanVsActual')).toEqual([])                  // a trade is chosen from the / menu
    expect(changeKeysOf('myGamePlan')).toEqual([])
    expect(changeKeysOf('myPnlStats')).toEqual(['from', 'to'])          // phase 1 unchanged
  })

  it('prop_firm_change_fields_and_post_refresh', async () => {
    latchNotebookFlags({ notebook_widgets_w5_enabled: true })           // presets on: still none for this kind
    const calls = []
    global.fetch = vi.fn(async (url, init = {}) => {
      calls.push([String(url), init.method || 'GET', init.body ? JSON.parse(init.body) : null])
      if (String(url) === '/api/j2/accounts') return ok({ accounts: [{ id: 'acc-1', name: 'Main' }, { id: 'acc-2', name: 'Funded' }] })
      return ok({ ...PROP, asOf: '2026-10-21T14:00:00Z', daily: { limit: 750, used: 0, left: 750 }, lines: ['$750 left today.'] })
    })
    const writes = []
    render(<Embed kind="myPropFirm" payload={PROP} writes={writes}
      extra={{ settings: { dailyLoss: 500, since: '2026-10-01' } }} />)
    expect(queryRow('Save these settings as a preset')).toBeUndefined()

    // See it now: the member's settings, in the body of a POST to the kind's own door
    pressRow('See it now')
    await screen.findByText('$750 left today.')
    expect(calls[0]).toEqual(['/api/j2/notebook-shelf-widgets/myPropFirm', 'POST',
      { params: { dailyLoss: 500, since: '2026-10-01' } }])
    expect(writes[0]).toMatchObject({ lines: ['$750 left today.'], settings: { dailyLoss: 500, since: '2026-10-01' }, share: true })

    // Change: the four fields, labelled
    pressRow('Change')
    expect(screen.getByLabelText('Daily loss limit ($)')).toHaveValue(500)
    expect(screen.getByLabelText('Daily loss limit ($)')).toHaveAttribute('type', 'number')
    expect(screen.getByLabelText('Max drawdown ($)')).toHaveValue(null)
    expect(screen.getByLabelText('Challenge started')).toHaveValue('2026-10-01')
    expect(screen.getByLabelText('Challenge started')).toHaveAttribute('type', 'date')
    await waitFor(() => expect(choices('Accounts')).toEqual(['All my accounts', 'Main', 'Funded']))   // the member's own accounts
    fireEvent.change(screen.getByLabelText('Daily loss limit ($)'), { target: { value: '750' } })
    fireEvent.change(screen.getByLabelText('Max drawdown ($)'), { target: { value: '2500' } })
    choose('Accounts', 'Funded')
    fireEvent.click(screen.getByRole('button', { name: 'Show these' }))
    await waitFor(() => expect(writes).toHaveLength(2))
    const post = calls.filter((c) => c[1] === 'POST').at(-1)
    expect(post).toEqual(['/api/j2/notebook-shelf-widgets/myPropFirm', 'POST',
      { params: { dailyLoss: 750, maxDrawdown: 2500, since: '2026-10-01', accountId: 'acc-2' } }])
    expect(writes[1].settings).toEqual({ dailyLoss: 750, maxDrawdown: 2500, since: '2026-10-01', accountId: 'acc-2' })
    expect(writes[1].share).toBe(true)
    // never the phase 1 GET, and never a limit in a URL
    expect(calls.some(([u]) => u.includes('/api/j2/notebook-widgets/'))).toBe(false)
    expect(calls.some(([u]) => /750|2500/.test(u))).toBe(false)
  })

  it('Change: an emptied limit is cleared (the server default applies), never re-asked with its old value', async () => {
    const calls = []
    global.fetch = vi.fn(async (url, init = {}) => {
      calls.push([String(url), init.body ? JSON.parse(init.body) : null])
      if (String(url) === '/api/j2/accounts') return ok({ accounts: [] })
      return ok({ ...PROP, asOf: '2026-10-21T14:00:00Z' })
    })
    const writes = []
    render(<Embed kind="myPropFirm" payload={PROP} writes={writes} extra={{ settings: { dailyLoss: 500, maxDrawdown: 2500 } }} />)
    pressRow('Change')
    fireEvent.change(screen.getByLabelText('Daily loss limit ($)'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Show these' }))
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(calls.at(-1)[1]).toEqual({ params: { maxDrawdown: 2500 } })
    expect(writes[0].settings).toEqual({ maxDrawdown: 2500 })
  })

  it('a refused limit shows the server sentence and writes nothing', async () => {
    global.fetch = vi.fn(async (url) => (String(url) === '/api/j2/accounts' ? ok({ accounts: [] })
      : { ok: false, status: 400, json: async () => ({ detail: { code: 'invalid', message: 'Amounts are dollars, like 500.' } }) }))
    const writes = []
    render(<Embed kind="myPropFirm" payload={PROP} writes={writes} />)
    pressRow('Change')
    fireEvent.change(screen.getByLabelText('Daily loss limit ($)'), { target: { value: '-3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Show these' }))
    expect(await screen.findByText('Amounts are dollars, like 500.')).toBeInTheDocument()
    expect(writes).toEqual([])
  })

  it('with wave 10 dark the door answers 404 and the frame says "Not available right now."; the snapshot stays', async () => {
    global.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({ detail: 'Not found' }) }))
    const writes = []
    render(<Embed kind="myGamePlan" payload={{ asOf: '2026-10-20T12:00:00Z', source: 'broker', lines: ['Breadth thrust'] }}
      writes={writes} />)
    pressRow('See it now')
    expect(await screen.findByText('Not available right now.')).toBeInTheDocument()
    expect(screen.getByText('Breadth thrust')).toBeInTheDocument()
    expect(writes).toEqual([])
  })

  it('phase1_kind_still_refreshes_through_get', async () => {
    const calls = []
    global.fetch = vi.fn(async (url, init = {}) => {
      calls.push([String(url), init.method || 'GET'])
      return ok({ asOf: '2026-10-21T14:00:00Z', source: 'broker', range: { from: '2026-10-13', to: '2026-10-17' }, netPnl: 9,
        lines: ['fresh'] })
    })
    const writes = []
    render(<Embed kind="myPnlStats" payload={{ asOf: '2026-10-20T14:00:00Z', source: 'broker',
      range: { from: '2026-10-13', to: '2026-10-17' }, netPnl: 1 }} writes={writes} />)
    pressRow('See it now')
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toMatch(/^\/api\/j2\/notebook-widgets\/myPnlStats/)
    expect(calls[0][1]).toBe('GET')
    expect(calls.some(([u]) => u.includes('notebook-shelf-widgets'))).toBe(false)
  })

  it('four dedicated widgets refreshed at once all land, and none says Busy (10.12 M7: MEMBER_MAX is 2)', async () => {
    let inFlight = 0
    global.fetch = vi.fn(async (url) => {
      inFlight += 1
      try {
        if (inFlight > 2) return { ok: false, status: 503, json: async () => ({ detail: { code: 'busy', message: 'Busy right now. Try again in a moment.' } }) }
        await new Promise((r) => setTimeout(r, 5))
        return ok({ asOf: '2026-10-21T14:00:00Z', source: 'broker', lines: [`fresh ${String(url).split('/').pop()}`] })
      } finally { inFlight -= 1 }
    })
    const kinds = ['myTiltCheck', 'myRevengeClean', 'myRiskLeftToday', 'myAlertsFired']
    const writes = []
    for (const kind of kinds) render(<Embed kind={kind} payload={{ asOf: '2026-10-20T14:00:00Z', source: 'broker', lines: [`old ${kind}`] }} writes={writes} />)
    for (let at = 0; at < kinds.length; at += 1) pressRow('See it now', { at })
    for (const kind of kinds) expect(await screen.findByText(`fresh ${kind}`)).toBeInTheDocument()
    expect(screen.queryByText(/Busy right now/)).toBeNull()
    expect(writes).toHaveLength(4)
  })
})

// Fix round 1, W10-R56 (review I-1): a dedicated widget is private whatever `share` says, and the frame says so.
// m-1: a queued refresh whose widget unmounted sends no POST.
describe('dedicated kinds are private (W10-R56), and a gone widget sends nothing (fix round 1)', () => {
  const realFetch = global.fetch
  afterEach(() => { global.fetch = realFetch; __resetDedicatedQueue() })
  const ok = (body) => ({ ok: true, status: 200, json: async () => body })

  function Embed({ kind, payload, writes = [] }) {
    const [attrs, setAttrs] = useState(() => widgetEmbedNode(kind, payload).attrs)
    const onUpdateParams = (next) => { writes.push(next); setAttrs((a) => ({ ...a, params: next })); return true }
    const f = useSnapshotFrame(kind, attrs, { editable: true, onUpdateParams })
    return <SnapshotFrame {...f}><p>{(attrs.params.lines || []).join(' ')}</p></SnapshotFrame>
  }

  it('private_frame_with_share_on: "Not shown on shared pages", and no tick to share it', () => {
    render(<Embed kind="myPropFirm" payload={{ asOf: '2026-10-20T14:00:00Z', source: 'broker', share: true, lines: ['x'] }} />)
    expect(rowNames()).toEqual(['See it now', 'Change', 'Not shown on shared pages'])
    expect(screen.queryByText(/· shown on shared pages/)).toBeNull()
  })

  it('the frame itself: privateOnly wins over share (the title row and the menu read the one prop)', () => {
    frame({ account: true, share: true, privateOnly: true })
    expect(rowNames()).toEqual(['See it now', 'Not shown on shared pages'])
    expect(screen.queryByText(/· shown on shared pages/)).toBeNull()
    cleanup()
    frame({ account: true, share: true })                                // control: a shared account kind
    expect(rowNames()).toEqual(['See it now', 'Show on shared pages'])
    expect(screen.getByText(/· shown on shared pages/)).toBeInTheDocument()
  })

  it('every one of the seven is private, and the hook offers no share door', () => {
    for (const kind of ['myTiltCheck', 'myRevengeClean', 'myPlanVsActual', 'myRiskLeftToday', 'myPropFirm', 'myGamePlan', 'myAlertsFired']) {
      const { result } = renderHook(() => useSnapshotFrame(kind, { params: { asOf: ASOF, share: true } },
        { editable: true, onUpdateParams: vi.fn(() => true) }))
      expect(result.current, kind).toMatchObject({ privateOnly: true, share: false, account: true })
      expect(result.current.onShareChange, kind).toBeUndefined()
    }
  })

  it('control: a phase 1 account kind shared still offers the tick, and it is on', () => {
    render(<Embed kind="myPnlStats" payload={{ asOf: '2026-10-20T14:00:00Z', source: 'broker', share: true,
      range: { from: '2026-10-13', to: '2026-10-17' } }} />)
    expect(menuRow('Show on shared pages')).toHaveAttribute('aria-checked', 'true')
  })

  it('unmounted_while_queued_sends_no_post: the queued widget is gone before its turn', async () => {
    let release
    const calls = []
    global.fetch = vi.fn((url) => {
      calls.push(String(url))
      return new Promise((r) => { release = () => r(ok({ asOf: '2026-10-21T14:00:00Z', lines: ['fresh'] })) })
    })
    const first = render(<Embed kind="myTiltCheck" payload={{ asOf: '2026-10-20T14:00:00Z', source: 'broker', lines: ['a'] }} />)
    const second = render(<Embed kind="myGamePlan" payload={{ asOf: '2026-10-20T14:00:00Z', source: 'broker', lines: ['b'] }} />)
    pressRow('See it now', { scope: within(first.container) })
    pressRow('See it now', { scope: within(second.container) })
    await waitFor(() => expect(calls).toHaveLength(1))                 // the first is in flight, the second waits
    second.unmount()
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 20)) })
    expect(calls).toEqual(['/api/j2/notebook-shelf-widgets/myTiltCheck'])   // never a POST for the gone widget
    expect(await within(first.container).findByText('fresh')).toBeInTheDocument()
  })
})
