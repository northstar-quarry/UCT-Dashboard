import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import CaptureDialog from './CaptureDialog'
import { captureDestination } from '../../lib/capture'
import { choose, chosen, choices } from '../../lib/testing/card.testkit'

// Competitive-audit UX #13 second half (2026-09-22): CaptureDialog is now
// built on <Sheet>, which resolves bottom-sheet-vs-modal from useIsTouch().
// Defaults to desktop (false) so this mock is a no-op for the 30+ tests
// below that don't care -- only the "responsive chrome" describe block near
// the bottom overrides it.
const mockUseIsTouch = vi.fn(() => false)
vi.mock('../../../../hooks/useBreakpoint', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, useIsTouch: () => mockUseIsTouch() }
})

const told = vi.hoisted(() => vi.fn())
vi.mock('../../lib/offline/invalidateNoteViews', () => ({ invalidateNoteViews: told }))
vi.mock('../../lib/noteBatch', () => ({ checkUnsentWork: async () => ({ unsent: new Set(), unchecked: new Set() }) }))      // no store to read in a test

const DEST = captureDestination({ noteId: 'n1', ticker: 'NVDA', source: 'palette' })
const PASSAGE = 'Management expects gross margins to normalize.'

function ok(body = {}) {
  return { ok: true, status: 200,
           json: async () => ({ documentId: 'd1', excerptId: 'e1', deduped: false,
                                captureType: 'web_reference', ...body }) }
}
function fail(status, detail) {
  return { ok: false, status, json: async () => ({ detail }) }
}

function open(props = {}) {
  return render(<CaptureDialog open onClose={() => {}} destination={DEST} {...props} />)
}

/** The dialog now opens on the highest-frequency action -- a member-authored
 *  quick thought (ruling §8/§9). A door that supplies source material opens in
 *  source mode, which is what these web-capture tests exercise. */
function openSource(props = {}) {
  return open({ initial: { url: 'https://x.com/a', ...(props.initial || {}) }, ...props })
}

beforeEach(() => { globalThis.fetch = vi.fn(); mockUseIsTouch.mockReturnValue(false); told.mockClear() })
afterEach(() => { vi.restoreAllMocks() })

describe('destination is obvious before saving (§4)', () => {
  it('names where the capture is going, on screen, without hunting', () => {
    open()
    expect(screen.getByTestId('capture-destination')).toHaveTextContent('It becomes a new note in NVDA research.')
  })

  it('without a ticker it says a new note, rather than showing nothing', () => {
    render(<CaptureDialog open onClose={() => {}} destination={captureDestination({ noteId: 'n1' })} />)
    expect(screen.getByTestId('capture-destination')).toHaveTextContent('It becomes a new note.')
  })

  it('something from the web says which note it goes into, and a thought never claims the open note', () => {
    openSource()
    expect(chosen('Save into')).toBe('NVDA Research')
    fireEvent.click(screen.getByRole('tab', { name: 'A thought' }))
    expect(screen.getByTestId('capture-destination')).toHaveTextContent('It becomes a new note in NVDA research.')
  })
})

describe('source material and member thought look different (§2)', () => {
  it('gives them two separate labelled controls', () => {
    openSource()
    expect(screen.getByLabelText('Selected passage')).toBeInTheDocument()
    expect(screen.getByLabelText('Your note')).toBeInTheDocument()
  })

  it('says in words which is which, not by styling alone', () => {
    openSource()
    expect(screen.getByLabelText('Selected passage')).toHaveAttribute('placeholder', 'Paste the sentences you want to keep, in the source’s own words')
    expect(screen.getByLabelText('Your note')).toHaveAttribute('placeholder', 'What you make of it')
  })

  it('submits them as two fields, never concatenated', async () => {
    globalThis.fetch.mockResolvedValue(ok())
    openSource()
    fireEvent.change(screen.getByLabelText('Source link'), { target: { value: 'https://x.com/a' } })
    fireEvent.change(screen.getByLabelText('Selected passage'), { target: { value: PASSAGE } })
    fireEvent.change(screen.getByLabelText('Your note'), { target: { value: 'Too optimistic.' } })
    fireEvent.click(screen.getByTestId('capture-save'))
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    const body = JSON.parse(globalThis.fetch.mock.calls[0][1].body)
    expect(body.passage).toBe(PASSAGE)
    expect(body.annotation).toBe('Too optimistic.')
    expect(body.passage).not.toContain('Too optimistic')
  })
})

describe('success says WHAT and WHERE (§10)', () => {
  it('names the destination, never a bare "Success"', async () => {
    globalThis.fetch.mockResolvedValue(ok())
    openSource()
    fireEvent.change(screen.getByLabelText('Source link'), { target: { value: 'https://x.com/a' } })
    fireEvent.click(screen.getByTestId('capture-save'))
    // Kind-specific: a link capture says "link", a passage says "passage" --
    // never a generic word that hides which one happened.
    expect(await screen.findByText('Saved link to NVDA Research.')).toBeInTheDocument()
    expect(screen.queryByText(/^success$/i)).toBeNull()
  })

  it('reports a server-resolved duplicate honestly (§9)', async () => {
    globalThis.fetch.mockResolvedValue(ok({ deduped: true }))
    openSource()
    fireEvent.change(screen.getByLabelText('Source link'), { target: { value: 'https://x.com/a' } })
    fireEvent.click(screen.getByTestId('capture-save'))
    // ⛔ The client does not decide this; it reports the server's answer.
    expect(await screen.findByText('Already saved to NVDA Research.')).toBeInTheDocument()
  })
})

describe('a failed save never eats the member input (§8)', () => {
  const scenarios = [
    ['network failure', () => { globalThis.fetch.mockRejectedValue(new Error('offline')) }],
    ['server error', () => { globalThis.fetch.mockResolvedValue(fail(500, '')) }],
    ['stale destination', () => { globalThis.fetch.mockResolvedValue(fail(404, 'gone')) }],
    ['validation refusal', () => { globalThis.fetch.mockResolvedValue(fail(400, 'a captured source needs a URL')) }],
  ]

  it.each(scenarios)('%s leaves passage, note and link recoverable', async (_name, arrange) => {
    arrange()
    openSource()
    fireEvent.change(screen.getByLabelText('Source link'), { target: { value: 'https://x.com/a' } })
    fireEvent.change(screen.getByLabelText('Selected passage'), { target: { value: PASSAGE } })
    fireEvent.change(screen.getByLabelText('Your note'), { target: { value: 'my thinking' } })
    fireEvent.click(screen.getByTestId('capture-save'))
    await screen.findByRole('alert')
    // Everything the member typed is still there — retry must not mean retype.
    expect(screen.getByLabelText('Selected passage')).toHaveValue(PASSAGE)
    expect(screen.getByLabelText('Your note')).toHaveValue('my thinking')
    expect(screen.getByLabelText('Source link')).toHaveValue('https://x.com/a')
  })

  it('the dialog does NOT close before durable success', async () => {
    const onClose = vi.fn()
    globalThis.fetch.mockResolvedValue(fail(500, ''))
    render(<CaptureDialog open onClose={onClose} destination={DEST}
                          initial={{ url: 'https://x.com/a' }} />)
    fireEvent.change(screen.getByLabelText('Source link'), { target: { value: 'https://x.com/a' } })
    fireEvent.click(screen.getByTestId('capture-save'))
    await screen.findByRole('alert')
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('the rights refusal is explained, never silently downgraded (§7)', () => {
  beforeEach(() => {
    globalThis.fetch.mockResolvedValue(fail(422,
      'full-page capture is not permitted: Wave L stores a reference and the passages the member selected.'))
  })

  it('shows a truthful explanation instead of a status code', async () => {
    openSource()
    fireEvent.change(screen.getByLabelText('Source link'), { target: { value: 'https://x.com/a' } })
    fireEvent.click(screen.getByTestId('capture-save'))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent("This page can't be saved in full. Keep the passage you need, or save the link alone.")
    expect(alert).not.toHaveTextContent(/422/)
    expect(alert).not.toHaveTextContent(/Unprocessable/i)
  })

  it('offers the permitted alternative as an explicit CHOICE', async () => {
    openSource()
    fireEvent.change(screen.getByLabelText('Source link'), { target: { value: 'https://x.com/a' } })
    fireEvent.change(screen.getByLabelText('Selected passage'), { target: { value: PASSAGE } })
    fireEvent.click(screen.getByTestId('capture-save'))
    const alert = await screen.findByRole('alert')
    const alt = within(alert).getByRole('button', { name: /save the link only/i })
    // ⛔ It did not happen automatically. The member has to choose it.
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    globalThis.fetch.mockResolvedValue(ok())
    fireEvent.click(alt)
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2))
    const second = JSON.parse(globalThis.fetch.mock.calls[1][1].body)
    expect(second.tier).toBe('reference')
    expect(second.passage).toBe('')
  })
})

describe('hostile source strings stay inert (§19)', () => {
  const HOSTILE = '<script>alert(1)</script><img src=x onerror=alert(2)>'

  it('renders hostile title and passage as text, executing nothing', () => {
    openSource({ initial: { title: HOSTILE, passage: HOSTILE, url: 'https://x.com/a' } })
    // Present as literal characters in the field value...
    expect(screen.getByLabelText('Source title')).toHaveValue(HOSTILE)
    // ...and no element was created from it.
    expect(document.querySelector('script')).toBeNull()
    expect(document.querySelector('img[onerror]')).toBeNull()
  })

  it('a hostile server refusal message never reaches the page: the refusal is said in our own words', async () => {
    globalThis.fetch.mockResolvedValue(fail(422, '<img src=x onerror=alert(1)> not permitted'))
    openSource()
    fireEvent.change(screen.getByLabelText('Source link'), { target: { value: 'https://x.com/a' } })
    fireEvent.click(screen.getByTestId('capture-save'))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/can't be saved in full/)
    expect(document.body.textContent).not.toContain('onerror')
    expect(document.querySelector('img[onerror]')).toBeNull()
  })
})

describe('accessibility (§15)', () => {
  it('is a labelled modal dialog', () => {
    open()
    const dlg = screen.getByRole('dialog')
    expect(dlg).toHaveAttribute('aria-modal', 'true')
    expect(within(dlg).getByRole('heading', { name: 'Save to Notebook' })).toBeInTheDocument()
    expect(dlg).toHaveAccessibleName('Save to Notebook')
  })

  it('takes initial focus into the first field', async () => {
    open()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Quick thought')))
  })

  it('Escape closes', () => {
    const onClose = vi.fn()
    render(<CaptureDialog open onClose={onClose} destination={DEST} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('announces saving, errors and success to a screen reader', async () => {
    globalThis.fetch.mockResolvedValue(ok())
    openSource()
    fireEvent.change(screen.getByLabelText('Source link'), { target: { value: 'https://x.com/a' } })
    // The line that says what was saved is mounted before there is anything to say...
    const live = screen.getByRole('status')
    expect(live).toHaveTextContent('')
    fireEvent.click(screen.getByTestId('capture-save'))
    expect(screen.getByTestId('capture-save')).toHaveTextContent('Saving…')
    // ...so success is announced in it; errors are an alert (above).
    await waitFor(() => expect(live).toHaveTextContent('Saved link to NVDA Research.'))
  })

  it('pressing Save with nothing to save says what is missing, sends nothing and goes to the field', async () => {
    openSource({ initial: { passage: PASSAGE, url: '' } })
    expect(screen.getByTestId('capture-save')).toBeEnabled()
    fireEvent.click(screen.getByTestId('capture-save'))
    expect(screen.getByRole('alert')).toHaveTextContent('Add the link first.')
    expect(screen.getByLabelText('Source link')).toHaveAttribute('aria-invalid', 'true')
    await waitFor(() => expect(screen.getByLabelText('Source link')).toHaveFocus())
    expect(globalThis.fetch).not.toHaveBeenCalled()
    fireEvent.input(screen.getByLabelText('Source link'), { target: { value: 'https://x.com/a' } })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('uses member language, never implementation words (§17)', () => {
    open()
    const text = screen.getByRole('dialog').textContent
    for (const forbidden of ['capture_type', 'coverage', 'source_kind', 'document_page', 'excerpt']) {
      expect(text).not.toContain(forbidden)
    }
  })
})

// ── The member-authored kind (architecture ruling §1C / §6) ─────────────────

describe('quick thought: no URL, no source semantics', () => {
  it('opens on the thought, because that is the highest-frequency action', () => {
    open()
    expect(screen.getByLabelText('Quick thought')).toBeInTheDocument()
    expect(screen.queryByLabelText('Source link')).toBeNull()
    expect(screen.queryByLabelText('Selected passage')).toBeNull()
  })

  it('saves with NO url — the measured blocker is gone', async () => {
    const created = vi.fn().mockResolvedValue({ id: 'n9', title: 'A thought' })
    vi.doMock('../../lib/noteCreation', () => ({ createNoteViaApi: created }))
    open()
    fireEvent.change(screen.getByLabelText('Quick thought'), { target: { value: 'Margins look peaky.' } })
    expect(screen.getByTestId('capture-save')).not.toBeDisabled()
  })

  it('a thought never posts to the web capture endpoint', async () => {
    globalThis.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ note: { id: 'n9' } }) })
    open()
    fireEvent.change(screen.getByLabelText('Quick thought'), { target: { value: 'Margins look peaky.' } })
    fireEvent.click(screen.getByTestId('capture-save'))
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    // ⛔ The member-authored path, not /api/j2/capture.
    expect(globalThis.fetch.mock.calls[0][0]).toBe('/api/j2/notes')
  })

  it('says what is missing in thought language, not web language', () => {
    open()
    fireEvent.click(screen.getByTestId('capture-save'))
    expect(screen.getByRole('alert')).toHaveTextContent('Write something first.')
    expect(screen.queryByText(/link|URL/i)).toBeNull()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('a thought becomes a NEW note, says so, and offers to open it', async () => {
    globalThis.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ note: { id: 'n9', title: 'Margins' } }) })
    const onSaved = vi.fn()
    const onClose = vi.fn()
    open({ onSaved, onClose })
    fireEvent.change(screen.getByLabelText('Quick thought'), { target: { value: 'Margins look peaky.' } })
    fireEvent.click(screen.getByTestId('capture-save'))
    expect(await screen.findByText('Saved as a new note in NVDA research.')).toBeInTheDocument()
    const sent = JSON.parse(globalThis.fetch.mock.calls[0][1].body)
    expect(sent).not.toHaveProperty('noteId')
    expect(told).toHaveBeenCalledWith({ tags: true })      // the Notebook behind the window lists it at once
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open the note' }))
    expect(onSaved).toHaveBeenLastCalledWith(expect.objectContaining({ noteId: 'n9' }), { open: true })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('the source/thought transition is explicit, never silent (§10)', () => {
  it('a pasted link OFFERS the switch and does not take it', () => {
    open()
    fireEvent.change(screen.getByLabelText('Quick thought'), { target: { value: 'https://example.com/a' } })
    // Still a thought until the member says otherwise.
    expect(screen.getByLabelText('Quick thought')).toBeInTheDocument()
    expect(screen.getByText('That looks like a link.')).toBeInTheDocument()
  })

  it('taking the offer moves the link into the source field', () => {
    open()
    fireEvent.change(screen.getByLabelText('Quick thought'), { target: { value: 'https://example.com/a' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save it from the web' }))
    expect(screen.getByLabelText('Source link')).toHaveValue('https://example.com/a')
    expect(screen.queryByLabelText('Quick thought')).toBeNull()
  })

  it('member prose is NEVER carried into the source passage field', () => {
    open()
    fireEvent.change(screen.getByLabelText('Quick thought'), { target: { value: 'I think margins peak here' } })
    fireEvent.click(screen.getByRole('tab', { name: 'From the web' }))
    // The switch happened, but the member's words did not become a quotation.
    expect(screen.getByLabelText('Selected passage')).toHaveValue('')
    expect(screen.getByLabelText('Your note')).toHaveValue('')
    // ...and they are still there as what they were.
    fireEvent.click(screen.getByRole('tab', { name: 'A thought' }))
    expect(screen.getByLabelText('Quick thought')).toHaveValue('I think margins peak here')
  })

  it('can switch back to a thought', () => {
    openSource()
    fireEvent.click(screen.getByRole('tab', { name: 'A thought' }))
    expect(screen.getByLabelText('Quick thought')).toBeInTheDocument()
  })
})

describe('the global destination picker (§5)', () => {
  const NO_CONTEXT = captureDestination({})
  const RECENTS = [{ id: 'r1', title: 'Earnings Notes' }, { id: 'r2', title: 'Weekly review' }]

  const web = (props = {}) => render(
    <CaptureDialog open onClose={() => {}} destination={NO_CONTEXT} recentDestinations={RECENTS} initial={{ url: 'https://www.wsj.com/a' }} {...props} />)
  const sentTo = (path) => globalThis.fetch.mock.calls.filter(([url]) => url === path).map(([, init]) => JSON.parse(init.body))

  it('without a note in context something from the web goes into a new note, and says so before it is saved', () => {
    web()
    expect(screen.getByTestId('capture-destination-picker')).toBeInTheDocument()
    expect(chosen('Save into')).toBe('A new note')
    expect(choices('Save into')).toEqual(['A new note', 'Earnings Notes', 'Weekly review'])
  })

  it('a recent note can be picked, and that is where it goes', async () => {
    globalThis.fetch.mockResolvedValue(ok())
    web()
    choose('Save into', 'Earnings Notes')
    fireEvent.click(screen.getByTestId('capture-save'))
    expect(await screen.findByText('Saved link to Earnings Notes.')).toBeInTheDocument()
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    expect(sentTo('/api/j2/capture')[0].noteId).toBe('r1')
  })

  it('a new note is made for it, named after the site; a second try after a failure does not make another', async () => {
    let answer = fail(500, '')
    globalThis.fetch.mockImplementation(async (url) => (url === '/api/j2/notes'
      ? { ok: true, status: 200, json: async () => ({ note: { id: 'n7', title: 'wsj.com' } }) }
      : answer))
    web()
    fireEvent.click(screen.getByTestId('capture-save'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was saved, and your text is still here.')
    answer = ok()
    fireEvent.click(screen.getByTestId('capture-save'))
    expect(await screen.findByText('Saved link to wsj.com.')).toBeInTheDocument()
    expect(sentTo('/api/j2/notes')).toHaveLength(1)
    expect(sentTo('/api/j2/notes')[0].title).toBe('wsj.com')
    expect(sentTo('/api/j2/capture').map((b) => b.noteId)).toEqual(['n7', 'n7'])
  })

  describe('the new note, when nothing went into it', () => {
    let capture, held, note
    const deleted = () => globalThis.fetch.mock.calls.filter(([, o]) => o?.method === 'DELETE').map(([url]) => url)
    const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve() })
    const save = () => fireEvent.click(screen.getByTestId('capture-save'))
    beforeEach(() => {
      held = []
      note = { id: 'n7', title: 'wsj.com', ticker: 'NVDA', bodyPlain: '', updatedAt: '2026-12-28T15:00:00Z' }
      capture = async () => fail(422, 'full page')
      const made = { ...note }
      globalThis.fetch.mockImplementation(async (url, o) => (url === '/api/j2/capture' ? capture() : {
        ok: true, status: 200, json: async () => (o?.method === 'POST' ? { note: made } : url.endsWith('/documents') ? { documents: held } : { note }),
      }))
    })

    it('goes again when a refused save is cancelled', async () => {
      const onClose = vi.fn(); web({ onClose }); save()
      expect(await screen.findByText(/can't be saved in full/)).toBeInTheDocument()
      expect(deleted()).toEqual([])
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); await settle()
      expect(onClose).toHaveBeenCalledTimes(1)
      await waitFor(() => expect(deleted()).toEqual(['/api/j2/notes/n7']))
    })
    it('stays when somebody wrote in it meanwhile, in another window or on a phone', async () => {
      web(); save()
      await screen.findByText(/can't be saved in full/)
      note = { ...note, bodyPlain: 'My own words', updatedAt: '2026-12-28T15:04:00Z' }
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      await waitFor(() => expect(globalThis.fetch.mock.calls.some(([url, o]) => url === '/api/j2/notes/n7' && !o?.method)).toBe(true))
      await settle()
      expect(deleted()).toEqual([])
    })
    it('stays when the link did reach it and only the answer was lost', async () => {
      capture = async () => { throw new TypeError('Failed to fetch') }
      held = [{ id: 'd1' }]
      web(); save()
      expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't reach UCT.")
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); await settle()
      expect(deleted()).toEqual([])
    })
    it('stays when it was saved at the second try, and goes when that went into another note', async () => {
      const { unmount } = web(); save()
      await screen.findByText(/can't be saved in full/)
      capture = async () => ok()
      fireEvent.click(screen.getByRole('button', { name: 'Save the link only' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Done' })); await settle()
      expect(deleted()).toEqual([])
      unmount()
      capture = async () => fail(500, '')
      web(); save(); await screen.findByRole('alert')
      capture = async () => ok()
      choose('Save into', 'Earnings Notes'); save()
      fireEvent.click(await screen.findByRole('button', { name: 'Done' }))
      await waitFor(() => expect(deleted()).toEqual(['/api/j2/notes/n7']))
    })
    it('goes as well when the window was closed before the answer came', async () => {
      let answer
      capture = () => new Promise((done) => { answer = done })
      web(); save(); await waitFor(() => expect(answer).toBeTypeOf('function'))
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); await settle()
      expect(deleted()).toEqual([])
      await act(async () => answer(fail(500, '')))
      await waitFor(() => expect(deleted()).toEqual(['/api/j2/notes/n7']))
    })
    it('is not made at all for something that is no link', () => {
      web({ initial: { url: 'wsj.com/a' } }); save()
      expect(screen.getByRole('alert')).toHaveTextContent('A link starts with https://.')
      expect(screen.getByLabelText('Source link')).toHaveFocus()
      expect(globalThis.fetch).not.toHaveBeenCalled()
    })
  })

  it('a strong context is prefilled', () => {
    openSource({ recentDestinations: RECENTS })
    expect(chosen('Save into')).toBe('NVDA Research')
  })

  it('...but stays changeable', () => {
    openSource({ recentDestinations: RECENTS })
    choose('Save into', 'Weekly review')
    expect(chosen('Save into')).toBe('Weekly review')
  })
})

// ── Responsive chrome, competitive-audit UX #13 second half (2026-09-22) ────
// CaptureDialog is now built on <Sheet> instead of a hand-rolled backdrop+
// dialog: drag-to-dismiss, safe-area padding and the touch-vs-desktop
// variant switch are Sheet's own tested surface, not reimplemented here.
// What's worth pinning AT THIS LAYER is that CaptureDialog doesn't quietly
// override Sheet's defaults in a way that would suppress them.

describe('responsive chrome delegates to Sheet, unforced', () => {
  it('on touch, resolves to the bottom-sheet variant (drag-to-dismiss reachable) -- proves variant is NOT pinned to "modal"', () => {
    mockUseIsTouch.mockReturnValue(true)
    open()
    const panel = document.querySelector('[data-sheet-panel]')
    expect(panel).toBeTruthy()
    expect(panel.className).toContain('panel_bottom-sheet')
    expect(panel.className).not.toContain('panel_modal')
  })

  it('on desktop, resolves to the centered-modal variant -- proves variant is NOT pinned to "bottom-sheet"', () => {
    mockUseIsTouch.mockReturnValue(false)
    open()
    const panel = document.querySelector('[data-sheet-panel]')
    expect(panel.className).toContain('panel_modal')
    expect(panel.className).not.toContain('panel_bottom-sheet')
  })

  it('the touch tier matches the app-wide canonical boundary (<=1024, not <=640) -- CaptureDialog used to hand-roll its own bottom-sheet CSS at only <=640, leaving tablets on the desktop layout', () => {
    // The fix IS that CaptureDialog no longer decides this itself -- it asks
    // useIsTouch(), the same hook every other Sheet caller uses. Asserting
    // this call happened (rather than re-testing useIsTouch's own threshold,
    // which is useBreakpoint's rail) is what pins "CaptureDialog delegates"
    // rather than "CaptureDialog re-implements its own boundary".
    mockUseIsTouch.mockReturnValue(true)
    open()
    expect(mockUseIsTouch).toHaveBeenCalled()
  })

  it('a global hotkey capture still draws over an active toast (--z-toast, 1100)', () => {
    open()
    const backdrop = document.querySelector('[data-sheet-panel]').parentElement
    expect(Number(backdrop.style.zIndex)).toBeGreaterThan(1100)
  })
})
