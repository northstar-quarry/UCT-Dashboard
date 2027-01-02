// The day's note on the day's own page. What it must never do: write while somebody only looks, lose or double a letter, or put words into
// a note others can read without being asked to. The card, its hook, its two small helpers and the text editor are REAL here; the network,
// the Notebook around the editor and the store on the device are not.
import { readFileSync } from 'node:fs'
import { StrictMode, useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { SWRConfig } from 'swr'

// `log`: everything that was asked for or happened, in order. `opened`: each editor that was put on the page.
const nb = vi.hoisted(() => ({ log: [], opened: [], ready: true, attached: true, notes: {}, unsent: { unsent: false, why: null } }))
vi.mock('../../surfaces/NotebookSurface', async () => {
  const { useEffect, useRef } = await import('react')
  const { useSWRConfig } = await import('swr')
  const { Editor } = await import('@tiptap/core')
  const { default: StarterKit } = await import('@tiptap/starter-kit')
  function NoteInPlace({ noteId, onReady, onBack }) {
    const host = useRef(null)
    const { cache } = useSWRConfig()
    const givenRef = useRef(null)
    useEffect(() => { givenRef.current = { onReady, onBack } })
    useEffect(() => {
      const copy = cache.get(`/api/j2/notes/${noteId}`)?.data?.note ?? null
      const element = nb.attached ? host.current : document.createElement('div')
      const editor = new Editor({ element, extensions: [StarterKit], content: (copy ?? nb.notes[noteId]).bodyJson })
      const me = { noteId, copy, editor, saves: 0, ready: () => givenRef.current.onReady(editor), back: (how) => givenRef.current.onBack(how), attach: () => host.current.append(element) }
      editor.on('update', () => { me.saves += 1 })
      nb.opened.push(me)
      nb.log.push(`editor on ${noteId}`)
      if (nb.ready) me.ready()
      return () => { nb.log.push('editor closed'); editor.destroy() }
    }, [cache, noteId])
    return <div><textarea data-note-title="" aria-label="Title" /><div ref={host} /></div>
  }
  return { default: () => null, NoteInPlace }
})
vi.mock('../../lib/offline/noteHasUnsentWork', async (real) => ({ ...(await real()), noteHasUnsentWork: vi.fn(async () => nb.unsent) }))
vi.mock('../../lib/offline/settleNoteWrite', () => ({ settleNoteWrite: vi.fn(async (id, note) => { nb.log.push(`settled ${id} ${note.updatedAt}`) }) }))
vi.mock('../../../../hooks/usePreferences', () => ({ default: () => ({ prefs: { notebook_daily_template: 't1' } }) }))
vi.mock('../../../../components/voice/CompassAssistButton', () => ({ default: ({ pageHint }) => <button type="button">Assist on {pageHint}</button> }))
import DayNote from './DayNote'
import { AuthContext } from '../../../../context/AuthContext'
import { setCurrentAccountId } from '../../lib/offline/currentAccount'
import { holdReload, reloadHolds } from '../../../../lib/reloadHolds'

const TODAY = '2026-12-30'
const PAST = '2026-11-12'
const LATER = '2027-01-04'
const text = (t) => ({ kind: 'text', text: t })
const para = (t) => ({ type: 'paragraph', ...(t ? { content: [{ type: 'text', text: t }] } : {}) })
const PREP = { key: 'prepNotes', name: 'Pre-market prep', lines: ['Watch NVDA over 450', 'Stop 441'] }
const RECAP = { key: 'recapNotes', name: 'Post-market recap', lines: ['Sold too early.'] }

/** A server with the days of one member. `on`: an answer of the test's own for a request, by its name in the log. */
function serve(days = {}) {
  const on = {}
  const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => structuredClone(body) })
  const day = (d) => (days[d] ??= {})
  const noteOf = (d, made = []) => {
    const at = day(d)
    at.note ??= { id: `n-${d}`, title: d, lines: made.map(text) }
    return (nb.notes[at.note.id] ??= { id: at.note.id, updatedAt: 'first', bodyJson: { type: 'doc', content: (at.note.lines.length ? at.note.lines : [text('')]).map((l) => para(l.text)) } })
  }
  for (const d of Object.keys(days)) if (days[d].note) noteOf(d)
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const sent = init.body ? JSON.parse(init.body) : null
    const at = new URL(url, 'http://test')
    const d = sent?.date ?? at.searchParams.get('date') ?? at.pathname.match(/day\/([\d-]+)/)?.[1]
    const name = init.method !== 'POST' ? `read ${d}` : at.pathname.endsWith('/move') ? 'move' : at.pathname.endsWith('/words') ? `words for ${d}` : 'make'
    nb.log.push(sent ? `${name} ${JSON.stringify(sent)}` : name)
    if (on[name]) { const own = await on[name](sent, init); if (own) return own }
    if (name === 'make') return reply({ note: noteOf(d, ['Plan for today']), created: true, templateMissing: false })
    if (name.startsWith('words')) { day(d).old = [...(day(d).old ?? []), { key: 'notes', name: 'General notes', lines: sent.text.split('\n') }]; return reply({ ok: true }) }
    if (name === 'move') {
      const words = (day(d).old ?? []).flatMap((part) => [part.name, ...part.lines])
      const note = noteOf(d)
      if (!words.length) return reply({ state: 'nothing', note })
      note.updatedAt = 'after the move'
      note.bodyJson.content = [...note.bodyJson.content.filter((n) => n.content), ...words.map(para)]
      day(d).note.lines = note.bodyJson.content.map((n) => text(n.content[0].text))
      delete day(d).old
      return reply({ state: 'done', note })
    }
    return reply({ note: day(d).note ?? null, ...(day(d).old ? { old: day(d).old } : {}) })
  }))
  return { days, on, reply }
}

let go
function Nav() { const n = useNavigate(); useEffect(() => { go = n }); return null }
function Where() { const at = useLocation(); return <output data-testid="address">{at.pathname}{at.search}</output> }
function Page(props) { const { date } = useParams(); return <DayNote key={date} date={date} toCome={date > TODAY} {...props} /> }
const user = { id: 'member-1' }
/** @param {Map} [store] - the app's read cache, for a page that is opened again or that read something before */
function open(date, { strict = false, store = new Map(), ...props } = {}) {
  const Around = strict ? StrictMode : ({ children }) => children
  return render(<Around><AuthContext.Provider value={{ user }}><SWRConfig value={{ provider: () => store, dedupingInterval: 0 }}>
    <MemoryRouter initialEntries={[`/calendar/${date}`]}><Nav /><Where /><input aria-label="Add a rule" />
      <Routes><Route path="/calendar/:date" element={<Page {...props} />} /><Route path="*" element={<p>elsewhere</p>} /></Routes>
    </MemoryRouter></SWRConfig></AuthContext.Provider></Around>)
}
const pass = (ms = 60) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
/** A promise that the test lets go of. */
function held() { let free; const wait = new Promise((r) => { free = r }); return { wait, free } }
const card = () => screen.getByRole('region', { name: 'Note' })
const button = (name) => within(card()).queryByRole('button', { name })
const press = async (name) => { const b = await within(card()).findByRole('button', { name }); await act(async () => { fireEvent.click(b) }) }
const field = () => screen.queryByRole('textbox', { name: /^Write/ })
const letters = (t) => act(async () => { fireEvent.change(field(), { target: { value: t } }) })
const last = () => nb.opened[nb.opened.length - 1]
/** The editor is shown and takes words: what stands under it is there only then. */
const takes = () => waitFor(() => expect(button(/^Assist/)).toBeInTheDocument())
const inEditor = () => last().editor.getJSON().content.map((n) => n.content?.[0]?.text ?? '')
const writes = () => nb.log.filter((l) => /^(make|move|words)/.test(l))

const boxes = { rects: Range.prototype.getClientRects, box: Range.prototype.getBoundingClientRect }
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  vi.setSystemTime(new Date('2026-12-30T17:00:00Z'))
  // jsdom measures no text; the editor asks for the caret's place when it scrolls to it
  Range.prototype.getClientRects = () => []
  Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 })
})
afterAll(() => {
  Object.assign(Range.prototype, { getClientRects: boxes.rects, getBoundingClientRect: boxes.box })
  vi.useRealTimers()
})
beforeEach(() => {
  Object.assign(nb, { log: [], opened: [], ready: true, attached: true, notes: {}, unsent: { unsent: false, why: null } })
  localStorage.clear()
  setCurrentAccountId(user.id)
})
/** Off the page first, then two seconds on: it reads the calendar again after the last save, and the read cache goes with the rest. */
async function leaveThePage() {
  await act(async () => { go('/elsewhere') })
  await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
  cleanup()
}
afterEach(async () => {
  if (screen.queryByTestId('address')) await leaveThePage()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('to read', () => {
  const ALL = [
    { kind: 'heading', level: 2, text: 'Plan' }, text('NVDA over 182.50'), { kind: 'task', text: 'Stops in', done: true }, { kind: 'task', text: 'Size set', done: false },
    { kind: 'item', text: 'Only longs' }, { kind: 'item', text: 'No adds', n: 2 }, { kind: 'image', src: '/api/j2/a.png', text: 'NVDA daily' }, { kind: 'rule', text: '' },
    { kind: 'block', text: 'NVDA chart' }, { kind: 'block', text: '' },
  ]

  it('shows all of the note without a press, each kind of line as what it is', async () => {
    serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: ALL, more: true } } })
    open(PAST)
    expect(await screen.findByRole('heading', { name: 'Plan', level: 3 })).toHaveAttribute('data-level', '2')
    const said = within(card())
    expect(said.getByText('NVDA over 182.50')).toBeInTheDocument()
    expect(said.getByText('Stops in').closest('p')).toHaveTextContent(/^Done: Stops in$/)
    expect(said.getByText('Size set').closest('p')).toHaveTextContent(/^To do: Size set$/)
    expect(said.getByText('Only longs')).toBeInTheDocument()
    expect(said.getByText('No adds').closest('p')).toHaveTextContent(/^2\.No adds$/)
    expect(said.getByRole('img', { name: 'NVDA daily' })).toHaveAttribute('src', '/api/j2/a.png')
    expect(said.getByRole('separator')).toBeInTheDocument()
    expect(said.getByText('NVDA chart')).toBeInTheDocument()
    expect(said.getByText('A chart or another part without text. Open the note to see it.')).toBeInTheDocument()
    expect(said.getByText('The rest of this note is in the Notebook.')).toBeInTheDocument()
    expect(said.getByRole('link', { name: 'Open in the Notebook' })).toHaveAttribute('href', '/journal/notebook?note=n1')
    expect(said.queryByText(PAST)).toBeNull()                                   // the title is the date, which the page says already
  })

  it('a picture is as wide and stands where its member put it', async () => {
    serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [
      { kind: 'image', src: '/api/j2/a.png', text: 'Small', width: 240, align: 'center' }, { kind: 'image', src: '/api/j2/b.png', text: 'Plain' },
    ] } } })
    open(PAST)
    const small = await screen.findByRole('img', { name: 'Small' })
    expect([small.getAttribute('width'), small.dataset.align]).toEqual(['240', 'center'])
    const plain = screen.getByRole('img', { name: 'Plain' })
    expect([plain.hasAttribute('width'), plain.hasAttribute('data-align')]).toEqual([false, false])
  })

  it('only looks: a day with old words, a day without a note and the days turned send nothing but reads', async () => {
    serve({ [TODAY]: { note: { id: 'n1', title: TODAY, lines: [text('Plan')] }, old: [PREP] } })
    open(TODAY)
    await screen.findByText('Stop 441')
    for (const d of ['2026-12-31', '2026-12-29', TODAY]) { await act(async () => { go(`/calendar/${d}`) }); await pass() }
    await screen.findByText('Stop 441')
    expect(nb.log.length).toBeGreaterThanOrEqual(4)
    expect(nb.log.filter((l) => !l.startsWith('read '))).toEqual([])
    expect(fetch.mock.calls.every(([, init]) => (init.method ?? 'GET') === 'GET')).toBe(true)
  })

  it('shows what still stands in the old boxes under the note: a divider, each part by its name, its lines', async () => {
    serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('NVDA over 182.50')] }, old: [PREP, RECAP] } })
    open(PAST)
    await screen.findByText('Stop 441')
    expect([...card().querySelector('[class*=lines]').children].map((el) => (el.tagName === 'HR' ? '---' : el.textContent)))
      .toEqual(['NVDA over 182.50', '---', 'Pre-market prep', 'Watch NVDA over 450', 'Stop 441', 'Post-market recap', 'Sold too early.'])
    expect(button('Write')).toBeEnabled()
  })

  it('has no divider over them where the day has no note', async () => {
    serve({ [PAST]: { old: [RECAP] } })
    open(PAST)
    expect(await screen.findByText('Sold too early.')).toBeInTheDocument()
    expect(screen.queryByRole('separator')).toBeNull()
    expect(screen.queryByRole('link', { name: 'Open in the Notebook' })).toBeNull()
    expect(button('Write')).toBeEnabled()
  })

  it.each([[TODAY, 'Write about this day'], [PAST, 'Write about this day'], [LATER, 'Write the plan for this day']])('a day without a note, %s, is one wide button: %s', async (d, name) => {
    serve()
    open(d)
    expect(await screen.findByRole('button', { name })).toBeInTheDocument()
    expect(within(card()).getAllByRole('button')).toHaveLength(1)
    expect(within(card()).queryByRole('link')).toBeNull()
  })

  it('a day that could not be read says so and offers no field: not known is not empty', async () => {
    const s = serve({ [TODAY]: { note: { id: 'n1', title: TODAY, lines: [text('Plan')] } } })
    s.on[`read ${TODAY}`] = () => s.reply({}, 500)
    open(TODAY)
    expect(await screen.findByText("Couldn't load your note for this day.")).toBeInTheDocument()
    expect(button(/^Write/)).toBeNull()
    expect(field()).toBeNull()
    delete s.on[`read ${TODAY}`]
    await press('Try again')
    expect(await screen.findByText('Plan')).toBeInTheDocument()
  })

  it('...and words of this member that are still on this device are shown with the way to add them, once', async () => {
    localStorage.setItem(`uct.j2.dayWords.${user.id}.${TODAY}`, 'Sold half')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const s = serve()
    s.on[`read ${TODAY}`] = () => s.reply({}, 500)
    s.on[`words for ${TODAY}`] = () => s.reply({}, 500)
    open(TODAY)
    await pass()
    expect(screen.getByText('Sold half')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t open the note. Your words are still here. Try again')
    expect(screen.queryByText(/Couldn't load/)).toBeNull()
  })

  it('...and raise no alarm while they are on their way: only when that has failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    localStorage.setItem(`uct.j2.dayWords.${user.id}.${PAST}`, 'Sold half')
    const s = serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')] } } })
    const { wait, free } = held()
    s.on[`words for ${PAST}`] = async () => { await wait; return s.reply({}, 503) }
    open(PAST)
    expect(screen.getByText('Sold half')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()                              // the first drawing: nothing was tried yet
    await pass()
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => { free() })
    expect(await screen.findByRole('alert')).toHaveTextContent('Some words are still on this device only. Try again')
  })

  it('a later read that fails leaves the note on the page', async () => {
    const s = serve({ [TODAY]: { note: { id: 'n1', title: TODAY, lines: [text('Plan')] } } })
    open(TODAY)
    await screen.findByText('Plan')
    s.on[`read ${TODAY}`] = () => s.reply({}, 500)
    await act(async () => { go(`/calendar/${PAST}`) })
    await act(async () => { go(`/calendar/${TODAY}`) })
    expect(await screen.findByText(/Couldn't refresh your note for this day/)).toBeInTheDocument()
    expect(screen.getByText('Plan')).toBeInTheDocument()
    expect(button('Write')).toBeEnabled()
  })

  it('marks the amounts for privacy mode, in the note, in its name and in the old words, and no other word', async () => {
    serve({ [PAST]: { note: { id: 'n1', title: 'Down $300', named: true, lines: [text('Risk $1,240 on NVDA at 182.50')] }, old: [{ ...PREP, lines: ['Made $75'] }] } })
    open(PAST)
    await screen.findByText('$75')
    expect([...card().querySelectorAll('[data-private]')].map((el) => el.textContent)).toEqual(['$300', '$1,240', '$75'])
  })

  it('shows the name the member gave the note, as its first line', async () => {
    serve({ [PAST]: { note: { id: 'n1', title: 'CPI day', named: true, lines: [text('Wait for the number')] } } })
    open(PAST)
    expect(await screen.findByRole('heading', { name: 'CPI day', level: 3 })).toBeInTheDocument()
  })

  it.each([
    ['shared', 'Others can read this note, so these words were not added to it.', true],
    ['locked', 'This note is locked. Unlock it to add these words.', false],
  ])('says at once why old words are not in a note that is %s', async (how, sentence, offers) => {
    serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')], [how]: true }, old: [PREP] } })
    open(PAST)
    expect(await screen.findByText(new RegExp(sentence))).toBeInTheDocument()
    expect(button('Add to the note') !== null).toBe(offers)
    expect(screen.queryByText('This note is shared. Others may read what you write here.') !== null).toBe(how === 'shared')
  })
})

describe('the press on "Write"', () => {
  it('puts the caret into a field inside the press, before anything was answered', async () => {
    const s = serve()
    const { wait, free } = held()
    s.on.make = async () => { await wait }
    open(TODAY)
    const wide = await screen.findByRole('button', { name: 'Write about this day' })
    fireEvent.click(wide)                                                       // no wait here: an iPhone opens its keyboard only now
    expect(document.activeElement).toBe(field())
    expect(field()).toHaveAccessibleName('Write about this day')
    await act(async () => { free() })
    await waitFor(() => expect(document.activeElement).toBe(last()?.editor.view.dom))
    expect(field()).toBeNull()
  })

  it('makes one note however often it is pressed, for THAT day, from the member\'s template', async () => {
    serve()
    open(LATER)
    const wide = await screen.findByRole('button', { name: 'Write the plan for this day' })
    act(() => { fireEvent.click(wide); fireEvent.click(wide) })
    await waitFor(() => expect(nb.opened).toHaveLength(1))
    await pass()
    expect(writes()).toEqual([`make ${JSON.stringify({ date: LATER, templateId: 't1' })}`])
    expect(nb.opened).toHaveLength(1)
  })

  it('asks for the plan\'s lines only today', async () => {
    serve()
    open(TODAY)
    await press('Write about this day')
    await waitFor(() => expect(writes()).toEqual([`make ${JSON.stringify({ date: TODAY, templateId: 't1', seedToday: true })}`]))
  })

  it('a past day with old words gets its note from them, without the template', async () => {
    serve({ [PAST]: { old: [PREP, RECAP] } })
    open(PAST)
    await press('Write')
    await takes()
    expect(nb.opened).toHaveLength(1)
    expect(writes()).toEqual([`move ${JSON.stringify({ date: PAST, pressed: false })}`])
    expect(inEditor()).toEqual(['Pre-market prep', 'Watch NVDA over 450', 'Stop 441', 'Post-market recap', 'Sold too early.', ''])
  })

  it('today with old words and no note: first the note with the plan, then the words', async () => {
    serve({ [TODAY]: { old: [PREP] } })
    open(TODAY)
    await press('Write')
    await waitFor(() => expect(nb.opened).toHaveLength(1))
    expect(writes().map((w) => w.split(' ')[0])).toEqual(['make', 'move'])
    expect(inEditor().slice(0, 4)).toEqual(['Plan for today', 'Pre-market prep', 'Watch NVDA over 450', 'Stop 441'])
  })

  it('⛔ what the move answered is settled and is the page\'s copy of the note BEFORE the editor is there', async () => {
    serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')] }, old: [PREP] } })
    const stale = { id: 'n1', updatedAt: 'an hour ago', bodyJson: { type: 'doc', content: [para('an older text')] } }
    open(PAST, { store: new Map([['/api/j2/notes/n1', { data: { note: stale } }]]) })
    await press('Write')
    await waitFor(() => expect(nb.opened).toHaveLength(1))
    expect(nb.log.filter((l) => /^(move|settled|editor)/.test(l))).toEqual([expect.stringContaining('move'), 'settled n1 after the move', 'editor on n1'])
    expect(last().copy.updatedAt).toBe('after the move')
  })

  it('a copy this tab read earlier is not what the editor starts from', async () => {
    serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('as it is now')] } } })
    const stale = { id: 'n1', updatedAt: 'an hour ago', bodyJson: { type: 'doc', content: [para('an older text')] } }
    open(PAST, { store: new Map([['/api/j2/notes/n1', { data: { note: stale } }]]) })
    await press('Write')
    await waitFor(() => expect(nb.opened).toHaveLength(1))
    expect(last().copy).toBeNull()
    expect(inEditor()[0]).toBe('as it is now')
    expect(writes()).toEqual([])                                                // the note is there and nothing waits: no request at all
  })

  it('...but without a connection that copy is all there is', async () => {
    serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')] } } })
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const copy = { id: 'n1', updatedAt: 'an hour ago', bodyJson: { type: 'doc', content: [para('what this tab read')] } }
    open(PAST, { store: new Map([['/api/j2/notes/n1', { data: { note: copy } }]]) })
    await press('Write')
    await waitFor(() => expect(nb.opened).toHaveLength(1))
    expect(inEditor()[0]).toBe('what this tab read')
  })

  it('the words that went in are not shown a second time under the open note', async () => {
    const s = serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')] }, old: [PREP] } })
    open(PAST)
    await screen.findByText('Stop 441')
    const { wait, free } = held()
    s.on[`read ${PAST}`] = async () => { await wait }                           // the day is not read again yet
    await press('Write')
    await takes()
    expect(screen.getAllByText('Stop 441')).toHaveLength(1)
    expect(last().editor.view.dom).toContainElement(screen.getByText('Stop 441'))
    await act(async () => { free() })
  })

  it('says so when the chosen template is gone', async () => {
    const s = serve()
    s.on.make = () => s.reply({ note: (nb.notes.n9 = { id: 'n9', updatedAt: 'first', bodyJson: { type: 'doc', content: [para('')] } }), created: true, templateMissing: true })
    open(TODAY)
    await press('Write about this day')
    expect(await screen.findByText('Your daily template no longer exists, so this note started blank.')).toBeInTheDocument()
  })

  it('opens once in React\'s strict mode too', async () => {
    serve({ [TODAY]: { old: [PREP] } })
    open(TODAY, { strict: true })
    await press('Write')
    await takes()
    expect(writes().map((w) => w.split(' ')[0])).toEqual(['make', 'move'])
  })
})

describe('old words that stay where they are', () => {
  it.each(['dirty', 'queued', 'guard-unknown-only', 'unreadable'])('this device holds unsent words of that note (%s): nothing moves, the note opens', async (why) => {
    serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')] }, old: [PREP] } })
    open(PAST)
    await screen.findByText('Stop 441')
    nb.unsent = { unsent: why !== 'guard-unknown-only', why }                   // what production answers: `unsent: false` with a why
    await press('Write')
    expect(await screen.findByText('Words from this device are still being sent. These are added the next time you write here.')).toBeInTheDocument()
    await waitFor(() => expect(nb.opened).toHaveLength(1))
    expect(writes()).toEqual([])
    expect(screen.getByText('Stop 441')).toBeInTheDocument()
    expect(button('Add to the note')).toBeNull()
  })

  it.each([
    ['full', 'This note is full. These words stay here.'],
    ['shared', 'Others can read this note, so these words were not added to it.'],
  ])('%s: the note opens, the words stay under it and it says why', async (state, sentence) => {
    const s = serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')] }, old: [PREP] } })
    s.on.move = () => s.reply({ state, note: null })
    open(PAST)
    await press('Write')
    expect(await screen.findByText(new RegExp(sentence))).toBeInTheDocument()
    await takes()
    expect(screen.getByText('Stop 441')).toBeInTheDocument()
    expect(button('Add to the note') !== null).toBe(state === 'shared')
  })

  it.each([
    ['locked', 'This note is locked. Unlock it to add these words.'],
    ['unreadable', 'This note can’t be read right now. These words stay here.'],
  ])('%s: the editor is shown at once with its own words, and letters typed meanwhile go to the old boxes', async (state, sentence) => {
    nb.ready = false                                                            // it never takes words
    const s = serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')] }, old: [PREP] } })
    const { wait, free } = held()
    s.on.move = async () => { await wait; return s.reply({ state, note: null }) }
    open(PAST)
    await press('Write')
    await letters('And one more')
    await act(async () => { free() })
    expect(await screen.findByText(sentence)).toBeInTheDocument()
    expect(card()).toHaveAttribute('data-day-note')
    expect(field()).toBeNull()
    await waitFor(() => expect(screen.getByText('And one more')).toBeInTheDocument())
    expect(writes().slice(1)).toEqual([`words for ${PAST} {"text":"And one more"}`])
  })

  it.each([
    ['the move fails', 'move', 500, undefined],
    ['the server is busy', 'move', 200, { state: 'busy', note: null }],
    ['the note cannot be made', 'make', 503, undefined],
  ])('%s: the letters stay in the field, and "Try again" goes on with them', async (_what, name, status, body) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const s = serve({ [TODAY]: { old: [PREP] } })
    s.on[name] = () => s.reply(body ?? {}, status)
    open(TODAY)
    await press('Write')
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t open the note. Your words are still here. Try again')
    await letters('NVDA held')
    expect(nb.opened).toHaveLength(0)
    expect(screen.getByText('Stop 441')).toBeInTheDocument()
    delete s.on[name]
    await press('Try again')
    await takes()
    expect(inEditor()).toEqual(['Plan for today', 'Pre-market prep', 'Watch NVDA over 450', 'Stop 441', 'NVDA held'])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a locked note that does not open can be read as before, with the way to try again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const s = serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')], locked: true }, old: [PREP] } })
    s.on.move = () => s.reply({}, 500)
    open(PAST)
    await press('Write')
    expect(await screen.findByRole('alert')).toHaveTextContent(/Couldn’t open the note/)
    expect(button('Write')).toBeEnabled()
    expect(field()).toBeNull()
    expect(screen.getByText('a')).toBeInTheDocument()
    expect(screen.getByText('Stop 441')).toBeInTheDocument()
  })

  it('another tab took them meanwhile and there is nothing left: the day\'s note opens', async () => {
    const s = serve({ [PAST]: { old: [PREP] } })
    s.on.move = () => s.reply({ state: 'nothing', note: null })
    open(PAST)
    await press('Write')
    await waitFor(() => expect(nb.opened).toHaveLength(1))
    expect(writes().map((w) => w.split(' ')[0])).toEqual(['move', 'make'])
  })

  it('...and a note that was made just before is read anew: the copy held here is without the words of that tab', async () => {
    const s = serve({ [TODAY]: { old: [PREP] } })
    s.on.move = () => s.reply({ state: 'nothing', note: null })
    open(TODAY)
    await press('Write')
    await waitFor(() => expect(nb.opened).toHaveLength(1))
    expect(writes().map((w) => w.split(' ')[0])).toEqual(['make', 'move'])
    expect(last().copy).toBeNull()
  })
})

describe('"still being sent"', () => {
  /** An open note whose editor had unsent words at the press, and has sent them since. */
  const sentSince = async () => {
    const s = serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')] }, old: [PREP] } })
    open(PAST)
    await screen.findByText('Stop 441')
    nb.unsent = { unsent: true, why: 'dirty' }
    await press('Write')
    await takes()
    await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
    expect(screen.getByText(/Words from this device are still being sent/)).toBeInTheDocument()
    expect(button('Add to the note')).toBeNull()
    nb.unsent = { unsent: false, why: null }
    await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
    return s
  }

  it('is said only while it is so, and then the old words can be added', async () => {
    await sentSince()
    expect(screen.queryByText(/still being sent/)).toBeNull()
    await press('Add to the note')
    await waitFor(() => expect(nb.opened).toHaveLength(2))
    expect(writes()).toEqual([`move ${JSON.stringify({ date: PAST, pressed: false })}`])
    expect(screen.queryByText(/were not added/)).toBeNull()
  })

  it('⛔ that press is no yes for a note that was shared meanwhile: it says so, and the next one is', async () => {
    const s = await sentSince()
    s.on.move = (sent) => (sent.pressed ? null : s.reply({ state: 'shared', note: null }))
    await press('Add to the note')
    expect(await screen.findByText(/Others can read this note, so these words were not added to it/)).toBeInTheDocument()
    await takes()
    expect(inEditor()).toEqual(['a', ''])
    await press('Add to the note')
    await waitFor(() => expect(nb.opened).toHaveLength(3))
    await takes()
    expect(inEditor()).toEqual(['a', 'Pre-market prep', 'Watch NVDA over 450', 'Stop 441', ''])
    expect(writes()).toEqual([false, true].map((pressed) => `move ${JSON.stringify({ date: PAST, pressed })}`))
  })
})

describe('a note others can read', () => {
  const shared = () => serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')], shared: true }, old: [PREP] } })

  it('says so while it is written in as well', async () => {
    const s = shared()
    s.on.move = (sent) => (sent.pressed ? null : s.reply({ state: 'shared', note: null }))
    open(PAST)
    await press('Write')
    await takes()
    expect(screen.getByText('This note is shared. Others may read what you write here.')).toBeInTheDocument()
  })

  it('⛔ words that only this device holds stay out of it too, until the member adds them', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    localStorage.setItem(`uct.j2.dayWords.${user.id}.${PAST}`, 'I broke my own rule')
    const s = serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')], shared: true } } })
    s.on[`words for ${PAST}`] = () => s.reply({}, 503)
    open(PAST)
    expect(await screen.findByText(/Others can read this note, so these words were not added to it/)).toBeInTheDocument()
    await pass()
    expect(screen.queryByRole('alert')).toBeNull()
    await press('Write')
    await takes()
    expect(inEditor()).toEqual(['a', ''])
    expect(screen.getByText('I broke my own rule')).toBeInTheDocument()
    await press('Add to the note')
    await waitFor(() => expect(nb.opened).toHaveLength(2))
    await takes()
    expect(inEditor()).toEqual(['a', 'I broke my own rule'])
    expect(localStorage).toHaveLength(0)
  })

  it('⛔ ...nor by "Try again" on a day that could not be read: nobody knows then who can read its note', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    localStorage.setItem(`uct.j2.dayWords.${user.id}.${PAST}`, 'I broke my own rule')
    const s = serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')], shared: true } } })
    s.on[`read ${PAST}`] = s.on[`words for ${PAST}`] = () => s.reply({}, 502)
    open(PAST)
    expect(await screen.findByRole('alert')).toHaveTextContent('Your words are still here. Try again')
    delete s.on[`read ${PAST}`]                                                 // the server is back
    await press('Try again')
    await takes()
    expect(inEditor()).toEqual(['a', ''])
    expect(await screen.findByText(/Others can read this note, so these words were not added to it/)).toBeInTheDocument()
    expect(screen.getByText('I broke my own rule')).toBeInTheDocument()
  })

  it('takes the old words on the member\'s own press, from reading', async () => {
    shared()
    open(PAST)
    await press('Add to the note')
    await takes()
    expect(nb.opened).toHaveLength(1)
    expect(writes()).toEqual([`move ${JSON.stringify({ date: PAST, pressed: true })}`])
    expect(inEditor()).toEqual(['a', 'Pre-market prep', 'Watch NVDA over 450', 'Stop 441', ''])
  })

  it('...and while it is open: the editor first sends what it holds and is closed, or it would save over them', async () => {
    const s = shared()
    s.on.move = (sent) => (sent.pressed ? null : s.reply({ state: 'shared', note: null }))
    open(PAST)
    await press('Write')
    await takes()
    const free = holdReload('a note being saved')                               // what the editor holds while it saves
    nb.log.length = 0
    const add = button('Add to the note')
    await act(async () => { fireEvent.click(add); fireEvent.click(add) })
    await pass(400)
    expect(nb.log).toEqual([])
    expect(button('Add to the note')).toBeDisabled()
    free()
    await waitFor(() => expect(nb.opened).toHaveLength(2))
    await takes()
    expect(nb.log.filter((l) => !l.startsWith('read'))).toEqual(['editor closed', `move ${JSON.stringify({ date: PAST, pressed: true })}`, 'settled n1 after the move', 'editor on n1'])
    expect(inEditor()).toEqual(['a', 'Pre-market prep', 'Watch NVDA over 450', 'Stop 441', ''])
  })

  it('...also a word typed in that moment', async () => {
    const s = shared()
    s.on.move = (sent) => (sent.pressed ? null : s.reply({ state: 'shared', note: null }))
    open(PAST)
    await press('Write')
    await takes()
    let free = null
    s.on[`read ${PAST}`] = async () => { free ??= holdReload('a note being saved') }   // typed while the day is read again
    nb.log.length = 0
    await press('Add to the note')
    await pass(400)
    expect(nb.log.filter((l) => !l.startsWith('read'))).toEqual([])
    free()
    await waitFor(() => expect(nb.opened).toHaveLength(2))
    await takes()
  })

  it('(2027-01-02) ...and who went on to another field meanwhile is not taken out of it', async () => {
    const s = shared()
    s.on.move = (sent) => (sent.pressed ? null : s.reply({ state: 'shared', note: null }))
    open(PAST)
    await press('Write')
    await takes()
    const free = holdReload('a note being saved')
    await press('Add to the note')
    const rule = screen.getByLabelText('Add a rule')
    act(() => rule.focus())
    await pass(200)
    free()
    await waitFor(() => expect(nb.opened).toHaveLength(2))
    expect(document.activeElement).toBe(rule)
    await takes()
    expect(document.activeElement).toBe(rule)
    expect(inEditor()).toEqual(['a', 'Pre-market prep', 'Watch NVDA over 450', 'Stop 441', ''])
  })

  it('...and when it cannot send them, nothing moves and it stays open', async () => {
    const s = shared()
    s.on.move = (sent) => (sent.pressed ? null : s.reply({ state: 'shared', note: null }))
    open(PAST)
    await press('Write')
    await takes()
    nb.unsent = { unsent: false, why: 'guard-unknown-only' }
    nb.log.length = 0
    await press('Add to the note')
    await act(async () => { await vi.advanceTimersByTimeAsync(7000) })
    expect(await screen.findByText(/Words from this device are still being sent/)).toBeInTheDocument()
    expect(nb.log).toEqual([])
    expect(nb.opened).toHaveLength(1)
  })
})

describe('the letters typed while the editor loads', () => {
  const day = () => serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('The last line')] } } })

  it('arrive once and in order, on lines of their own after the last one, as one step to undo; the caret stands after them', async () => {
    nb.ready = false
    day()
    open(PAST)
    await press('Write')
    await waitFor(() => expect(nb.opened).toHaveLength(1))
    await letters('Sold half')
    await letters('Sold half\n\nStop to ')
    expect(card()).not.toHaveAttribute('data-day-note')                         // the note is still there to read, the editor is not shown
    expect(within(card().querySelector('[class*=lines]')).getByText('The last line')).toBeInTheDocument()
    await act(async () => { last().ready() })
    await waitFor(() => expect(field()).toBeNull())
    expect(inEditor()).toEqual(['The last line', 'Sold half', '', 'Stop to '])
    const { editor } = last()
    expect(editor.state.selection.$from.parent.textContent).toBe('Stop to ')
    expect(editor.state.selection.$from.parentOffset).toBe('Stop to '.length)
    expect(last().saves).toBe(1)
    await pass()
    nb.log.length = 0
    await act(async () => { last().ready(); last().ready() })                   // the editor says "ready" again after each save
    await pass()
    expect(inEditor()).toEqual(['The last line', 'Sold half', '', 'Stop to '])
    expect(nb.log).toEqual([])
    act(() => { editor.commands.undo() })
    expect(inEditor()).toEqual(['The last line'])
    expect(writes()).toEqual([])
  })

  it('the line that is written stays where it was: the page scrolls by what came in above it', async () => {
    nb.ready = false
    day()
    open(PAST)
    await press('Write')
    await waitFor(() => expect(nb.opened).toHaveLength(1))
    await letters('Sold half')
    const page = card().parentElement
    page.style.overflowY = 'auto'
    Object.defineProperties(page, { scrollHeight: { value: 1200 }, clientHeight: { value: 600 } })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function box() {
      const bottom = this === field() ? 300 : this.parentElement === last().editor.view.dom && !this.nextElementSibling ? 384 : 0
      return { left: 0, right: 0, top: 0, bottom, width: 0, height: 0 }
    })
    page.scrollTop = 50
    await act(async () => { last().ready() })
    await takes()
    expect(page.scrollTop).toBe(134)
  })

  it('without any, the caret stands on an empty line and the note is not changed for it', async () => {
    day()
    open(PAST)
    await press('Write')
    await takes()
    expect(last().editor.state.selection.$from.parent.textContent).toBe('')
    expect(last().editor.state.selection.$from.before()).toBeGreaterThan(0)
    expect(last().saves).toBe(0)
  })

  describe('⛔ stay in the field until the editor really has the keyboard', () => {
    const loaded = async () => {
      nb.ready = false
      day()
      open(PAST)
      await press('Write')
      await waitFor(() => expect(nb.opened).toHaveLength(1))
      return last().editor.view.dom
    }

    it('a browser refuses it for some frames, and the field has lost it too', async () => {
      const editor = await loaded()
      const refused = vi.spyOn(editor, 'focus').mockImplementation(() => { field().blur() })
      await letters('Sold')
      await act(async () => { last().ready() })
      await pass(150)
      expect(refused.mock.calls.length).toBeGreaterThan(1)
      expect(document.activeElement).toBe(field())
      expect(inEditor()).toEqual(['The last line'])
      await letters('Sold half')
      refused.mockRestore()
      await takes()
      expect(inEditor()).toEqual(['The last line', 'Sold half'])
      expect(document.activeElement).toBe(editor)
      expect(field()).toBeNull()
    })

    it('...and go into it after a second all the same', async () => {
      vi.spyOn(await loaded(), 'focus').mockImplementation(() => {})
      await letters('Sold half')
      await act(async () => { last().ready() })
      await waitFor(() => expect(inEditor()).toEqual(['The last line', 'Sold half']), { timeout: 4000 })
      await waitFor(() => expect(field()).toBeNull())
    })

    it('another part of the page took the keyboard meanwhile: it is not fought over', async () => {
      const editor = await loaded()
      const other = document.body.appendChild(document.createElement('input'))
      const asked = vi.spyOn(editor, 'focus').mockImplementation(() => { other.focus() })
      await letters('Sold half')
      await act(async () => { last().ready() })
      await takes()
      expect(inEditor()).toEqual(['The last line', 'Sold half'])
      expect(asked.mock.calls.length).toBeLessThan(4)
      other.remove()
    })

    it.each([['with letters', 'Sold half'], ['without any', '']])('the member went on in another field of the page: the keyboard stays there, %s', async (_how, typed) => {
      await loaded()
      if (typed) await letters(typed)
      const other = document.body.appendChild(document.createElement('input'))
      act(() => other.focus())
      await act(async () => { last().ready() })
      await takes()
      await pass(120)
      expect(inEditor()).toEqual(['The last line', typed])
      expect(document.activeElement).toBe(other)
      other.remove()
    })

    it('while it loads the editor is out of reach, and not by `visibility`, which takes time to end under "Reduce Motion"', async () => {
      const editor = await loaded()
      const host = card().querySelector('[inert]')
      expect(host).toContainElement(editor)
      await act(async () => { last().ready() })
      await takes()
      expect(host).not.toHaveAttribute('inert')
      const css = readFileSync('src/pages/journal-2-0/components/calendar/DayNote.module.css', 'utf8')
      expect(css.match(/\.host:not\(\[data-shown\]\) \{[^}]*\}/)[0]).not.toMatch(/visibility|display/)
    })
  })

  it('wait for the editor to stand in the page', async () => {
    nb.attached = false
    day()
    open(PAST)
    await press('Write')
    await letters('Sold half')
    await waitFor(() => expect(nb.opened).toHaveLength(1))
    await pass()
    expect(field()).toHaveValue('Sold half')
    act(() => { last().attach() })
    await waitFor(() => expect(field()).toBeNull())
    expect(inEditor()).toEqual(['The last line', 'Sold half'])
  })

  it('wait for the end of a word that is being composed', async () => {
    nb.ready = false
    day()
    open(PAST)
    await press('Write')
    await waitFor(() => expect(nb.opened).toHaveLength(1))
    fireEvent.compositionStart(field())
    await letters('にほ')
    await act(async () => { last().ready() })
    await pass(200)
    expect(field()).toHaveValue('にほ')
    expect(last().saves).toBe(0)
    await letters('日本')
    await act(async () => { fireEvent.compositionEnd(field()) })
    await waitFor(() => expect(field()).toBeNull())
    expect(inEditor()).toEqual(['The last line', '日本'])
  })

  it('...also of one that begins in the moment the editor is ready', async () => {
    nb.ready = false
    day()
    open(PAST)
    await press('Write')
    await waitFor(() => expect(nb.opened).toHaveLength(1))
    await letters('Sold ')
    act(() => { last().ready(); fireEvent.compositionStart(field()) })
    await pass(200)
    expect(field()).toHaveValue('Sold ')
    await act(async () => { fireEvent.compositionEnd(field()) })
    await takes()
    expect(inEditor()).toEqual(['The last line', 'Sold '])
  })

  it('a pause ends the word too: an Android keyboard composes every word', async () => {
    nb.ready = false
    day()
    open(PAST)
    await press('Write')
    await waitFor(() => expect(nb.opened).toHaveLength(1))
    fireEvent.compositionStart(field())
    await letters('Sold')
    await act(async () => { last().ready() })
    await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
    await waitFor(() => expect(field()).toBeNull())
    expect(inEditor()).toEqual(['The last line', 'Sold'])
  })

  it('go to that day\'s old boxes when the next day is opened first, and never show on the next day', async () => {
    nb.ready = false
    const s = day()
    open(PAST)
    await press('Write')
    await letters('Sold half')
    await act(async () => { go('/calendar/2026-11-13') })
    expect(await screen.findByRole('button', { name: 'Write about this day' })).toBeInTheDocument()
    expect(screen.queryByText('Sold half')).toBeNull()
    expect(writes()).toEqual([`words for ${PAST} {"text":"Sold half"}`])
    expect(fetch.mock.calls.find(([u]) => u.endsWith('/words'))[1]).toMatchObject({ method: 'POST', keepalive: true, credentials: 'include' })
    expect(s.days[PAST].old).toEqual([{ key: 'notes', name: 'General notes', lines: ['Sold half'] }])
    await act(async () => { go(`/calendar/${PAST}`) })
    expect(await screen.findByText('Sold half')).toBeInTheDocument()
  })

  it('go there when the note was not even made yet, and nothing more is asked for', async () => {
    const s = serve({ [TODAY]: { old: [PREP] } })
    const { wait, free } = held()
    s.on.make = async () => { await wait }
    open(TODAY)
    await press('Write')
    await letters('Sold half')
    await act(async () => { go(`/calendar/${PAST}`) })
    await act(async () => { free() })
    await pass()
    expect(writes().map((w) => w.split(' {')[0])).toEqual(['make', `words for ${TODAY}`])
    expect(nb.opened).toHaveLength(0)
  })

  it('go there when the page is put away, and stand under the note when it comes back', async () => {
    nb.ready = false
    day()
    open(PAST)
    await press('Write')
    await letters('Sold half')
    const seen = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    seen.mockRestore()
    expect(field()).toHaveValue('')
    await pass()
    expect(writes()).toEqual([`words for ${PAST} {"text":"Sold half"}`])
    expect(screen.getAllByText('Sold half')).toHaveLength(1)
    await letters('and the rest')
    await act(async () => { last().ready() })
    await waitFor(() => expect(field()).toBeNull())
    expect(inEditor()).toEqual(['The last line', 'and the rest'])
    await press('Add to the note')
    await waitFor(() => expect(nb.opened).toHaveLength(2))
    expect(writes()[1]).toBe(`move ${JSON.stringify({ date: PAST, pressed: false })}`)
  })

  it('⛔ the server has them and only its answer got lost: they stand here once, and go into the note once', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    nb.ready = false
    const s = day()
    s.on[`words for ${PAST}`] = () => {
      s.days[PAST].old = [{ key: 'notes', name: 'General notes', lines: ['Sold half'] }]
      throw new TypeError('Failed to fetch')
    }
    open(PAST)
    await press('Write')
    await letters('Sold half')
    await act(async () => { go('/calendar/2026-11-13') })
    await pass()
    await act(async () => { go(`/calendar/${PAST}`) })
    await screen.findByText('General notes')
    await pass()
    expect(screen.getAllByText('Sold half')).toHaveLength(1)
    expect(screen.queryByRole('alert')).toBeNull()
    nb.ready = true
    await press('Write')
    await takes()
    expect(inEditor()).toEqual(['The last line', 'General notes', 'Sold half', ''])
  })

  it('⛔ without a connection they stay on this device, are shown on the day, and go into the note at the next press', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    nb.ready = false
    const s = day()
    s.on[`words for ${PAST}`] = () => { throw new TypeError('Failed to fetch') }
    open(PAST)
    await press('Write')
    await letters('Sold half')
    await act(async () => { go('/calendar/2026-11-13') })
    await pass()
    await act(async () => { go(`/calendar/${PAST}`) })
    expect(await screen.findByText('Sold half')).toBeInTheDocument()
    expect(await screen.findByRole('alert')).toHaveTextContent('Some words are still on this device only. Try again')
    nb.ready = true
    await press('Try again')
    await takes()
    expect(inEditor()).toEqual(['The last line', 'Sold half'])
    expect(screen.getAllByText('Sold half')).toHaveLength(1)
    await leaveThePage()
    nb.log.length = 0
    open(PAST)                                                                  // nothing is left to send
    await pass()
    expect(writes()).toEqual([])
  })

  it('...or to the old boxes as soon as there is one again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    nb.ready = false
    const s = day()
    s.on[`words for ${PAST}`] = () => { throw new TypeError('Failed to fetch') }
    open(PAST)
    await press('Write')
    await letters('Sold half')
    await act(async () => { go('/calendar/2026-11-13') })
    await pass()
    delete s.on[`words for ${PAST}`]
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await pass()
    expect(s.days[PAST].old).toEqual([{ key: 'notes', name: 'General notes', lines: ['Sold half'] }])
  })

  it('what is left on this device goes at the next opening of a day, once the app has named its member', async () => {
    localStorage.setItem(`uct.j2.dayWords.${user.id}.${PAST}`, 'Sold half')
    localStorage.setItem(`uct.j2.dayWords.${user.id}.2026-11-10`, 'From another day')
    setCurrentAccountId(null)
    const s = day()
    open(PAST)
    setCurrentAccountId(user.id)                                                // the app does it in an effect of its own, after the page's
    await pass()
    expect(writes().sort()).toEqual([`words for 2026-11-10 {"text":"From another day"}`, `words for ${PAST} {"text":"Sold half"}`])
    expect(s.days[PAST].old).toHaveLength(1)
    await waitFor(() => expect(screen.getAllByText('Sold half')).toHaveLength(1))
    expect(Object.keys(localStorage)).toEqual([])
  })

  it('⛔ another member\'s are never sent and never shown', async () => {
    localStorage.setItem(`uct.j2.dayWords.member-2.${PAST}`, 'Not mine')
    day()
    open(PAST)
    await screen.findByText('The last line')
    await pass()
    expect(screen.queryByText('Not mine')).toBeNull()
    await press('Write')
    await takes()
    expect(inEditor()).toEqual(['The last line', ''])
    expect(writes()).toEqual([])
    expect(localStorage.getItem(`uct.j2.dayWords.member-2.${PAST}`)).toBe('Not mine')
  })

  it('a text longer than the old boxes take is not cut: it stays on this device and goes into the note at the next press', async () => {
    const LONG = 'NVDA over 450. '.repeat(900).trim()
    nb.ready = false
    const s = day()
    s.on[`words for ${PAST}`] = () => s.reply({ detail: 'too long' }, 400)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    open(PAST)
    await press('Write')
    expect(field()).not.toHaveAttribute('maxlength')
    await letters(LONG)
    await act(async () => { go(`/calendar/${TODAY}`) })
    await act(async () => { go(`/calendar/${PAST}`) })
    expect(await screen.findByText(LONG)).toBeInTheDocument()
    nb.ready = true
    await press('Try again')
    await takes()
    expect(inEditor()).toEqual(['The last line', LONG])
  })

  it('hold back a reload of the app while they stand in the field', async () => {
    nb.ready = false
    day()
    open(PAST)
    expect(reloadHolds()).toEqual([])
    await press('Write')
    expect(reloadHolds()).toEqual(['words for a day'])
    await act(async () => { last().ready() })
    await takes()
    expect(reloadHolds()).toEqual([])
  })

  it('an editor that does not get ready is shown as it is after four seconds: it may have something to ask', async () => {
    nb.ready = false
    day()
    open(PAST)
    await press('Write')
    await waitFor(() => expect(nb.opened).toHaveLength(1))
    await letters('Sold half')
    expect(card()).not.toHaveAttribute('data-day-note')
    await act(async () => { await vi.advanceTimersByTimeAsync(4100) })
    expect(card()).toHaveAttribute('data-day-note')
    expect(field()).toHaveValue('Sold half')
    await act(async () => { last().ready() })
    await waitFor(() => expect(inEditor()).toEqual(['The last line', 'Sold half']))
  })
})

it('...and what was read stays on the page until the editor has the text of the note', async () => {
  nb.ready = false
  nb.attached = false                                                           // no connection: it shows that, and no text
  serve({ [PAST]: { note: { id: 'n1', title: 'CPI day', named: true, lines: [text('The last line')] } } })
  open(PAST)
  await press('Write')
  await waitFor(() => expect(nb.opened).toHaveLength(1))
  await act(async () => { await vi.advanceTimersByTimeAsync(4100) })
  expect(card()).toHaveAttribute('data-day-note')
  expect(screen.getByText('The last line')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'CPI day' })).toBeInTheDocument()
  await act(async () => { last().attach() })
  await waitFor(() => expect(card().querySelector('[class*=lines]')).toBeNull())
  expect(screen.getAllByText('The last line')).toHaveLength(1)
})

describe('another tab or device', () => {
  it('what was written there stands here when the member comes back to this page', async () => {
    const s = serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')] } } })
    open(PAST)
    await screen.findByText('a')
    await act(async () => { await vi.advanceTimersByTimeAsync(11000) })          // the app reads again at most every ten seconds
    s.days[PAST].note.lines = [text('a'), text('written on the phone')]
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(await screen.findByText('written on the phone')).toBeInTheDocument()
    expect(writes()).toEqual([])
  })
})

describe('words this device never sent', () => {
  it('of a note that was just made here: its editor is open, so it is not opened again', async () => {
    serve()
    open(TODAY)
    await screen.findByRole('button', { name: 'Write about this day' })
    nb.unsent = { unsent: true, why: 'dirty' }
    await press('Write about this day')
    await takes()
    await pass(150)
    expect(nb.opened).toHaveLength(1)
    expect(button(/^Assist/)).toBeInTheDocument()
  })

  it.each([['dirty', true], ['guard-unknown-only', true], ['unreadable', false], [null, false]])('%s: the editor opens by itself: %s', async (why, opens) => {
    nb.unsent = { unsent: why === 'dirty' || why === 'unreadable', why }
    serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('an older text')] }, old: [PREP] } })
    open(PAST)
    await screen.findByText('Stop 441')
    await pass(150)
    expect(nb.opened).toHaveLength(opens ? 1 : 0)
    expect(writes()).toEqual([])
    if (!opens) return
    expect(screen.getByText(/Words from this device are still being sent/)).toBeInTheDocument()
    expect(document.activeElement).toBe(document.body)                          // nobody pressed anything: the caret is not taken
    expect(field()).toBeNull()
  })
})

describe('a locked note', () => {
  it('opens without a field, and after Unlock the old words can be added', async () => {
    nb.ready = false                                                            // not while it is locked
    const s = serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')], locked: true }, old: [PREP] } })
    s.on.move = (sent) => (sent.pressed ? null : s.reply({ state: 'locked', note: null }))
    open(PAST)
    await press('Write')
    expect(field()).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Note' }))
    await waitFor(() => expect(card()).toHaveAttribute('data-day-note'))
    expect(screen.getByText('This note is locked. Unlock it to add these words.')).toBeInTheDocument()
    expect(button('Add to the note')).toBeNull()
    s.days[PAST].note.locked = false
    await act(async () => { last().ready() })                                   // unlocked in the editor: it takes words now
    await waitFor(() => expect(button('Add to the note')).toBeInTheDocument())
    expect(screen.queryByText(/This note is locked/)).toBeNull()
    await press('Add to the note')
    await waitFor(() => expect(nb.opened).toHaveLength(2))
  })

  it('takes no letters when the editor cannot be written in, whatever it said', async () => {
    nb.ready = false
    serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')] } } })
    open(PAST)
    await press('Write')
    await letters('Sold half')
    await waitFor(() => expect(nb.opened).toHaveLength(1))
    act(() => { last().editor.setEditable(false, false) })
    await act(async () => { last().ready() })
    await waitFor(() => expect(writes()).toEqual([`words for ${PAST} {"text":"Sold half"}`]))
    expect(inEditor()).toEqual(['a'])
    expect(button(/^Assist/)).toBeNull()
  })
})

describe('while it is written in', () => {
  const OPTIONS = 'Closed 1 option strategy:\n- NVDA: +$310 (1.20R), Win\n\nExpiring today (1):\n- TSLA'
  const writing = async (props) => {
    serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')] } } })
    const shown = open(PAST, props)
    await press('Write')
    await takes()
    return shown
  }

  it('has Assist for that day, the way into the Notebook, and no "Write"', async () => {
    await writing()
    expect(button(`Assist on Daily Notes · ${PAST}`)).toBeInTheDocument()
    expect(button('Write')).toBeNull()
    expect(button('Add the day’s option trades')).toBeNull()
    expect(screen.getByRole('link', { name: 'Open in the Notebook' })).toHaveAttribute('href', '/journal/notebook?note=n1')
    expect(card()).toHaveAttribute('data-day-note')
  })

  it('adds the day\'s option trades once, and offers them again when they are taken out', async () => {
    await writing({ options: OPTIONS })
    await press('Add the day’s option trades')
    expect(inEditor()).toEqual(['a', ...OPTIONS.split('\n')])
    await waitFor(() => expect(button('Add the day’s option trades')).toBeNull())
    act(() => { last().editor.commands.undo() })
    await waitFor(() => expect(button('Add the day’s option trades')).toBeInTheDocument())
  })

  it('a note that was locked in the editor meanwhile takes no option trades: it says so, until it is unlocked', async () => {
    await writing({ options: OPTIONS })
    act(() => { last().editor.setEditable(false, false) })                      // as the editor does it: no event tells this page
    await press('Add the day’s option trades')
    expect(inEditor()).toEqual(['a', ''])
    expect(screen.getByText('This note is locked. Unlock it to add these words.')).toBeInTheDocument()
    await act(async () => { last().editor.setEditable(true, false); last().ready() })
    expect(screen.queryByText(/This note is locked/)).toBeNull()
    await press('Add the day’s option trades')
    expect(inEditor()).toEqual(['a', ...OPTIONS.split('\n')])
  })

  it('the note goes to the Trash from its own menu: the day is without one again', async () => {
    const s = serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')] } } })
    open(PAST)
    await press('Write')
    await takes()
    delete s.days[PAST].note
    await act(async () => { last().back({ trashed: 'n1' }) })
    expect(await screen.findByRole('button', { name: 'Write about this day' })).toBeInTheDocument()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Note' })))
    expect(card()).not.toHaveAttribute('data-day-note')
  })

  it('(2027-01-02) ...and who is in another field by then stays there', async () => {
    const s = serve({ [PAST]: { note: { id: 'n1', title: PAST, lines: [text('a')] } } })
    open(PAST)
    await press('Write')
    await takes()
    delete s.days[PAST].note
    act(() => screen.getByLabelText('Add a rule').focus())
    await act(async () => { last().back({ trashed: 'n1' }) })
    expect(await screen.findByRole('button', { name: 'Write about this day' })).toBeInTheDocument()
    await pass(100)
    expect(document.activeElement).toBe(screen.getByLabelText('Add a rule'))
  })

  it('a link to another note opens it in the Notebook, and "back" comes here again', async () => {
    await writing()
    await act(async () => { go({ search: '?note=n7&block=b2' }) })               // what the editor does with a link to a note
    expect(screen.getByTestId('address')).toHaveTextContent('/journal/notebook?note=n7&block=b2')
    await act(async () => { go(-1) })
    expect(screen.getByTestId('address')).toHaveTextContent(`/calendar/${PAST}`)
  })

  it('once the page is left, the calendar and the day are read again: at once, and after the last save', async () => {
    const store = new Map()
    await writing({ store })
    const asked = []
    store.set('/api/j2/calendar?month=11', { data: {}, _k: '/api/j2/calendar?month=11' })
    const keys = store.keys.bind(store)
    store.keys = () => { asked.push('all'); return keys() }
    await act(async () => { go('/elsewhere') })
    expect(asked).toHaveLength(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
    expect(asked).toHaveLength(2)
  })
})
