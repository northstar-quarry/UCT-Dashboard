// The developers' hand-off in the admin conversation drawer (Release 5): what each state shows, what each tap posts,
// and what it says afterwards. The views are the server's real answers (api/services/support_handoff.py, view()).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import HandoffPanel from './HandoffPanel'

const CSS = readFileSync(join(globalThis.process.cwd(), 'src/components/admin/HandoffPanel.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const WHAT_IS_SENT = 'Sends the report’s number, their words and page details to the developers’ queue, where a coding session reads them. Their account name and email are masked where we find them. The picture never goes.'
const WHAT_IS_SENT_WITHHELD = 'Sends the report’s number, your note and page details to the developers’ queue, where a coding session reads them. Their words and the picture never go.'
const INCLUDED = 'Their words are included: this member has agreed to AI features.'
// As shipped (the consent sheet does not name support reports): withheld for every member, and no reason is given.
const WITHHELD = 'Their words are not included. Write what the developers need to know, in your own words.'
// What the server says once the sheet names support reports, for a member who has not said yes.
const WITHHELD_NO_YES = 'Their words are NOT included: this member has not agreed to AI features. Write what the developers need to know.'
const OWN_WORDS = 'Your words are included: this is your own report.'
// Where no note can be written (it is with the developers, or the fix is live) the server states the fact and stops.
const WITHHELD_SENT = 'Their words are not included.'
const NOTE_GONE = 'There is no note either, so the developers have nothing to work from. Take it back, then send it again with a note.'
const DELETING = 'This member has asked to delete their account.'
const NOTE_REPEATS = 'That note repeats what the member wrote. Say it in your own words.'
const PREFILL = "We can see the problem and have passed it to our developers. We'll tell you here when it is fixed."
const PREFILL_IDEA = "We have passed your idea to our developers. We'll tell you here when there is news."
// A line no browser could have built: it is the server's, sent back as it came.
const LINE = 'Fixed: The 30 minute chart shows yesterday\'s bars for Pat Member. Tell us if it is still wrong.'
const HANDOFF_URL = '/api/auth/admin/tickets/t1/handoff'
const TOLD_URL = '/api/auth/admin/tickets/t1/handoff/told'
const REPLY_URL = '/api/auth/admin/tickets/t1/reply'
const NO_TAP = { send: false, take_back: false, tell: false, mark_told: false, close_self: false }

/** A server stamp this many minutes ago, as the hand-off stores them. */
const minutesAgo = (m) => new Date(Date.now() - m * 60000).toISOString().slice(0, 19) + 'Z'

function steps(stamps = {}, own = false) {
  return [
    { key: 'queued', label: 'Sent to developers', at: stamps.queued || null },
    { key: 'picked', label: 'Picked up', at: stamps.picked || null },
    { key: 'merged', label: 'Fix merged', at: stamps.merged || null },
    { key: 'live', label: 'Fix live', at: stamps.live || null },
    { key: 'told', label: own ? 'Closed' : 'Reporter told', at: stamps.told || null },
  ]
}
/** The admin thread's "handoff" for a report that was never sent, by a member who has agreed to AI features. */
function view(over = {}) {
  return {
    state: 'none', self: false, round: 0, note: '', pr: null, commit: null, report_open: true, steps: steps(),
    live_how: null, live_why: '', fixed_line: 'Fixed: The filter chip is cut off. Tell us if it is still wrong.',
    member_words: 'included', note_required: false, words_line: INCLUDED,
    told_how: null, deletion_line: '', note_gone_line: '', again_line: '',
    can: { ...NO_TAP, send: true },
    ...over,
  }
}
const withheld = (over = {}) => view({ member_words: 'withheld', note_required: true, words_line: WITHHELD, ...over })
const own = (over = {}) => view({ self: true, fixed_line: '', words_line: OWN_WORDS, steps: steps({}, true), ...over })
const queued = (over = {}) => view({
  state: 'queued', round: 1, note: 'Look at the 30 minute chart', steps: steps({ queued: minutesAgo(5) }),
  can: { ...NO_TAP, take_back: true }, ...over,
})
const picked = (over = {}) => queued({ state: 'picked', steps: steps({ queued: minutesAgo(65), picked: minutesAgo(5) }), ...over })
const merged = (over = {}) => view({
  state: 'merged', round: 1, pr: 6301, commit: '4f2a91c8d0',
  steps: steps({ queued: minutesAgo(200), picked: minutesAgo(190), merged: minutesAgo(5) }),
  can: NO_TAP, ...over,
})
const live = (over = {}) => view({
  state: 'live', round: 1, pr: 6301, commit: '4f2a91c8d0', live_how: 'served', fixed_line: LINE,
  steps: steps({ queued: minutesAgo(300), picked: minutesAgo(290), merged: minutesAgo(60), live: minutesAgo(5) }),
  can: { ...NO_TAP, send: true, tell: true, mark_told: true }, ...over,
})
const liveOwn = (over = {}) => live({
  self: true, fixed_line: '', words_line: OWN_WORDS,
  steps: steps({ queued: minutesAgo(300), picked: minutesAgo(290), merged: minutesAgo(60), live: minutesAgo(5) }, true),
  can: { ...NO_TAP, send: true, close_self: true }, ...over,
})
const told = (over = {}) => view({
  state: 'told', round: 1, pr: 6301, commit: '4f2a91c8d0', report_open: false, fixed_line: LINE, told_how: 'reply',
  steps: steps({ queued: minutesAgo(600), picked: minutesAgo(590), merged: minutesAgo(400), live: minutesAgo(300), told: minutesAgo(125) }),
  can: NO_TAP, ...over,
})

let calls       // every call the panel made: { url, method, body, credentials, type }
let answer      // (url, method) => the response

const ok = (body = {}) => ({ ok: true, status: 200, json: async () => body })
const refused = (status, detail) => ({ ok: false, status, json: async () => ({ detail }) })
function deferred() {
  let resolve
  const promise = new Promise((res) => { resolve = res })
  return { promise, resolve }
}

beforeEach(() => {
  calls = []
  answer = () => ok({ handoff: queued() })
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    calls.push({
      url: String(url), method: init.method || 'GET', body: init.body === undefined ? undefined : JSON.parse(init.body),
      credentials: init.credentials, type: init.headers?.['Content-Type'],
    })
    return answer(String(url), init.method || 'GET')
  })
})
afterEach(() => { vi.restoreAllMocks() })

function show(handoff, props = {}) {
  const onChanged = vi.fn(async () => {})
  const onUseLine = vi.fn()
  const utils = render(<HandoffPanel ticketId="t1" handoff={handoff} onChanged={onChanged} onUseLine={onUseLine} {...props} />)
  const again = (next) => utils.rerender(<HandoffPanel ticketId="t1" handoff={next} onChanged={onChanged} onUseLine={onUseLine} {...props} />)
  return { ...utils, again, onChanged, onUseLine }
}
const panel = () => screen.queryByRole('region', { name: 'Developers' })
const button = (name) => screen.getByRole('button', { name })
const noButton = (name) => screen.queryByRole('button', { name })
const said = () => screen.getByRole('status').textContent
const stepList = () => [...screen.getByRole('list', { name: 'Steps' }).querySelectorAll('li')]
const off = (el) => el.getAttribute('aria-disabled')
const typeNote = (label, text) => fireEvent.change(screen.getByLabelText(label), { target: { value: text } })
/** The declarations of the rule whose selector list is exactly `selector`, in `css`. '' when there is none. */
function rule(css, selector) {
  const m = new RegExp(`(?:^|[}\\n])\\s*${selector.replace(/[.:+[\]"=]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css)
  return m ? m[1].replace(/\s+/g, ' ').trim() : ''
}
/** Everything inside every `@media <query> { ... }` block of the stylesheet, joined. */
function mediaBlock(query) {
  const open = `@media ${query} {`
  let out = ''
  for (let at = CSS.indexOf(open); at !== -1; at = CSS.indexOf(open, at + 1)) {
    let depth = 1
    let i = at + open.length
    const from = i
    for (; i < CSS.length && depth > 0; i++) depth += CSS[i] === '{' ? 1 : CSS[i] === '}' ? -1 : 0
    out += CSS.slice(from, i - 1)
  }
  return out
}

describe('a report that was never sent', () => {
  it('shows one button, whose words go, and what the tap sends', () => {
    show(view())
    expect(panel().getAttribute('data-handoff-panel')).toBe('none')
    expect(button('Send to developers')).toBeInTheDocument()
    expect(screen.getByText(INCLUDED)).toBeInTheDocument()
    expect(screen.getByText(WHAT_IS_SENT)).toBeInTheDocument()
    // nothing of the later states, and no note until he asks for it
    expect(screen.queryByRole('list', { name: 'Steps' })).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(noButton('Cancel')).toBeNull()
    expect(noButton('Take back')).toBeNull()
    expect(noButton('Tell the reporter')).toBeNull()
  })

  it('whose words go is said above the button, before the tap', () => {
    show(view())
    const words = screen.getByText(INCLUDED)
    expect(words.getAttribute('data-member-words')).toBe('included')
    expect(words.compareDocumentPosition(button('Send to developers')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(button('Send to developers').compareDocumentPosition(screen.getByText(WHAT_IS_SENT)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('pressed, it opens in place: an optional note, its hint, Send and Cancel, the cursor in the note', () => {
    show(view())
    fireEvent.click(button('Send to developers'))
    const note = screen.getByLabelText('Note for the developers (optional)')
    expect(note.tagName).toBe('TEXTAREA')
    expect(note.getAttribute('placeholder')).toBe('What to look at first')
    expect(note.maxLength).toBe(300)
    expect(note.getAttribute('aria-required')).toBeNull()
    expect(document.activeElement).toBe(note)
    const hint = screen.getByText('Do not put the member’s name here.')
    expect(note.getAttribute('aria-describedby')).toBe(hint.id)
    expect(button('Send to developers')).toBeInTheDocument()
    expect(off(button('Send to developers'))).toBeNull()
    expect(button('Cancel')).toBeInTheDocument()
    expect(screen.getAllByRole('button')).toHaveLength(2)
    // what the tap sends is still said, under the buttons
    expect(button('Cancel').compareDocumentPosition(screen.getByText(WHAT_IS_SENT)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByText(INCLUDED)).toBeInTheDocument()
  })

  it('Cancel closes the note and puts focus back on the button that opened it; nothing is posted', () => {
    show(view())
    fireEvent.click(button('Send to developers'))
    fireEvent.click(button('Cancel'))
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(noButton('Cancel')).toBeNull()
    expect(document.activeElement).toBe(button('Send to developers'))
    expect(calls).toEqual([])
  })

  it('"Send to developers" posts the note and announces the result', async () => {
    const { onChanged, onUseLine } = show(view())
    fireEvent.click(button('Send to developers'))
    typeNote('Note for the developers (optional)', '  Look at the 30 minute chart  ')
    expect(said()).toBe('')
    fireEvent.click(button('Send to developers'))
    expect(await screen.findByText('Sent to developers.')).toBe(screen.getByRole('status'))
    expect(calls).toEqual([{ url: HANDOFF_URL, method: 'POST', body: { note: 'Look at the 30 minute chart' }, credentials: 'same-origin', type: 'application/json' }])
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    // the holding reply is handed to the drawer, for an EMPTY reply box only
    expect(onUseLine.mock.calls).toEqual([[PREFILL, { onlyIfEmpty: true }]])
    // the note is closed and focus is on the panel, which stays while its buttons change
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(document.activeElement).toBe(panel())
  })

  it('with no note it posts an empty one', async () => {
    show(view())
    fireEvent.click(button('Send to developers'))
    fireEvent.click(button('Send to developers'))
    await screen.findByText('Sent to developers.')
    expect(calls.map(c => c.body)).toEqual([{ note: '' }])
  })

  it('a 409 shows the server\'s sentence, keeps the note, and reloads nothing', async () => {
    answer = () => refused(409, 'Already with the developers')
    const { onChanged, onUseLine } = show(view())
    fireEvent.click(button('Send to developers'))
    typeNote('Note for the developers (optional)', 'The legend')
    fireEvent.click(button('Send to developers'))
    expect(await screen.findByText('Already with the developers')).toBe(screen.getByRole('status'))
    expect(screen.getByLabelText('Note for the developers (optional)').value).toBe('The legend')
    expect(onChanged).not.toHaveBeenCalled()
    expect(onUseLine).not.toHaveBeenCalled()
    await waitFor(() => expect(off(button('Send to developers'))).toBeNull())
  })

  it('a note the server refuses (400) is said in the server\'s words too', async () => {
    answer = () => refused(400, 'The note must be 300 characters or fewer')
    show(view())
    fireEvent.click(button('Send to developers'))
    fireEvent.click(button('Send to developers'))
    expect(await screen.findByText('The note must be 300 characters or fewer')).toBeInTheDocument()
  })

  it('any other failure: "That didn’t go through. Try again."', async () => {
    answer = () => refused(500, 'Internal Server Error')
    const { onChanged } = show(view())
    fireEvent.click(button('Send to developers'))
    fireEvent.click(button('Send to developers'))
    expect(await screen.findByText('That didn’t go through. Try again.')).toBe(screen.getByRole('status'))
    expect(screen.queryByText('Internal Server Error')).toBeNull()
    expect(onChanged).not.toHaveBeenCalled()
    // a second try starts clean (the old line is gone while the call is out), and can work
    const gate = deferred()
    answer = () => gate.promise
    fireEvent.click(button('Send to developers'))
    await waitFor(() => expect(calls).toHaveLength(2))
    expect(said()).toBe('')
    await act(async () => { gate.resolve(ok({ handoff: queued() })) })
    expect(await screen.findByText('Sent to developers.')).toBeInTheDocument()
  })

  it('a call that never reached the server fails the same way, and so does a refusal with no sentence', async () => {
    answer = () => { throw new TypeError('Failed to fetch') }
    show(view())
    fireEvent.click(button('Send to developers'))
    fireEvent.click(button('Send to developers'))
    expect(await screen.findByText('That didn’t go through. Try again.')).toBeInTheDocument()
    answer = () => ({ ok: false, status: 409, json: async () => { throw new SyntaxError('not JSON') } })
    fireEvent.click(button('Send to developers'))
    await waitFor(() => expect(calls).toHaveLength(2))
    expect(await screen.findByText('That didn’t go through. Try again.')).toBeInTheDocument()
  })

  it('from 250 characters on, the form says how many of the 300 are used', () => {
    show(view())
    fireEvent.click(button('Send to developers'))
    typeNote('Note for the developers (optional)', 'x'.repeat(249))
    expect(screen.queryByText('249 of 300')).toBeNull()
    typeNote('Note for the developers (optional)', 'x'.repeat(250))
    expect(screen.getByText('250 of 300')).toBeInTheDocument()
  })

  it('a report that was taken back offers the button again, and no steps', () => {
    show(view({ state: 'off', round: 1, steps: steps({ queued: minutesAgo(30) }) }))
    expect(panel().getAttribute('data-handoff-panel')).toBe('off')
    expect(button('Send to developers')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Steps' })).toBeNull()
  })

  it('a view that does not allow sending shows no button, and still says whose words go', () => {
    show(view({ can: NO_TAP }))
    expect(screen.queryAllByRole('button')).toEqual([])
    expect(screen.queryByText(WHAT_IS_SENT)).toBeNull()
    expect(screen.getAllByText(INCLUDED)).toHaveLength(1)
  })

  it('an idea gets its own holding reply: nothing is broken, and nothing is promised', async () => {
    const { onUseLine } = show(view(), { kind: 'idea' })
    fireEvent.click(button('Send to developers'))
    fireEvent.click(button('Send to developers'))
    await screen.findByText('Sent to developers.')
    expect(onUseLine.mock.calls).toEqual([[PREFILL_IDEA, { onlyIfEmpty: true }]])
  })

  it('any other kind gets the holding reply for a problem', async () => {
    const { onUseLine } = show(view(), { kind: 'problem' })
    fireEvent.click(button('Send to developers'))
    fireEvent.click(button('Send to developers'))
    await screen.findByText('Sent to developers.')
    expect(onUseLine.mock.calls).toEqual([[PREFILL, { onlyIfEmpty: true }]])
  })
})

describe('a member whose words are withheld (ruling R5-1)', () => {
  it('says their words are not included, without a reason, and what the tap sends instead', () => {
    show(withheld())
    const words = screen.getByText(WITHHELD)
    expect(words.getAttribute('data-member-words')).toBe('withheld')
    expect(screen.queryByText(INCLUDED)).toBeNull()
    expect(screen.getByText(WHAT_IS_SENT_WITHHELD)).toBeInTheDocument()
    expect(screen.queryByText(WHAT_IS_SENT)).toBeNull()
    // as shipped, nothing on the panel says a member has not agreed to anything
    expect(panel().textContent).not.toMatch(/agreed|AI features/i)
  })

  it('the server\'s own sentence is the one printed, whatever its reason', () => {
    show(withheld({ words_line: WITHHELD_NO_YES }))
    expect(screen.getByText(WITHHELD_NO_YES).getAttribute('data-member-words')).toBe('withheld')
    expect(screen.queryByText(WITHHELD)).toBeNull()
  })

  it('under the note: "Use your own words. Do not paste what they wrote."', () => {
    show(withheld())
    fireEvent.click(button('Send to developers'))
    const hint = screen.getByText('Use your own words. Do not paste what they wrote.')
    expect(screen.getByLabelText('Note for the developers').getAttribute('aria-describedby')).toBe(hint.id)
    // it stands in for the hint about the name: one hint under the note, never two
    expect(screen.queryByText('Do not put the member’s name here.')).toBeNull()
  })

  it('where their words go, the hint is the one about the name', () => {
    show(view())
    fireEvent.click(button('Send to developers'))
    expect(screen.getByText('Do not put the member’s name here.')).toBeInTheDocument()
    expect(screen.queryByText('Use your own words. Do not paste what they wrote.')).toBeNull()
  })

  it('a note the server refuses for repeating their words: its sentence is shown and the note is kept', async () => {
    answer = () => refused(400, NOTE_REPEATS)
    const { onChanged, onUseLine } = show(withheld())
    fireEvent.click(button('Send to developers'))
    typeNote('Note for the developers', 'They wrote that the chart freezes when they add a second pane')
    fireEvent.click(button('Send to developers'))
    expect(await screen.findByText(NOTE_REPEATS)).toBe(screen.getByRole('status'))
    expect(screen.getByLabelText('Note for the developers').value).toBe('They wrote that the chart freezes when they add a second pane')
    expect(onChanged).not.toHaveBeenCalled()
    expect(onUseLine).not.toHaveBeenCalled()
    // the note form is still open, to say it again in his own words; typing takes the line away
    await waitFor(() => expect(off(button('Send to developers'))).toBeNull())
    typeNote('Note for the developers', 'A second pane freezes the chart')
    expect(said()).toBe('')
  })

  it('the note is required: Send stays aria-disabled until one is written', () => {
    show(withheld())
    fireEvent.click(button('Send to developers'))
    expect(screen.queryByLabelText('Note for the developers (optional)')).toBeNull()
    const note = screen.getByLabelText('Note for the developers')
    expect(note.getAttribute('aria-required')).toBe('true')
    expect(off(button('Send to developers'))).toBe('true')
    expect(button('Send to developers').disabled).toBe(false)
    typeNote('Note for the developers', '   ')
    expect(off(button('Send to developers'))).toBe('true')
    typeNote('Note for the developers', 'The saved layout is dropped on reload')
    expect(off(button('Send to developers'))).toBeNull()
    typeNote('Note for the developers', '')
    expect(off(button('Send to developers'))).toBe('true')
  })

  it('a press without a note says so in plain words, posts nothing, and puts the cursor in the note', async () => {
    const { onChanged } = show(withheld())
    fireEvent.click(button('Send to developers'))
    button('Send to developers').focus()
    fireEvent.click(button('Send to developers'))
    expect(said()).toBe('Write what the developers need to know first.')
    expect(calls).toEqual([])
    expect(onChanged).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(screen.getByLabelText('Note for the developers'))
    // writing one takes the line away
    typeNote('Note for the developers', 'The saved layout is dropped on reload')
    expect(said()).toBe('')
  })

  it('with a note it is sent like any other', async () => {
    const { onUseLine } = show(withheld())
    fireEvent.click(button('Send to developers'))
    typeNote('Note for the developers', 'The saved layout is dropped on reload')
    fireEvent.click(button('Send to developers'))
    expect(await screen.findByText('Sent to developers.')).toBeInTheDocument()
    expect(calls).toEqual([{ url: HANDOFF_URL, method: 'POST', body: { note: 'The saved layout is dropped on reload' }, credentials: 'same-origin', type: 'application/json' }])
    expect(onUseLine.mock.calls).toEqual([[PREFILL, { onlyIfEmpty: true }]])
  })

  it('a server that still finds the note missing answers in its own words', async () => {
    answer = () => refused(400, 'Write what the developers need to know first. This member\'s words are not included.')
    // the view said the words go; the member turned AI features off before the tap
    show(view())
    fireEvent.click(button('Send to developers'))
    fireEvent.click(button('Send to developers'))
    expect(await screen.findByText('Write what the developers need to know first. This member\'s words are not included.')).toBeInTheDocument()
  })
})

describe('his own report', () => {
  it('carries its own words and needs no note', async () => {
    const { onUseLine, onChanged } = show(own())
    expect(screen.getByText(OWN_WORDS)).toBeInTheDocument()
    expect(screen.getByText(WHAT_IS_SENT)).toBeInTheDocument()
    fireEvent.click(button('Send to developers'))
    expect(screen.getByLabelText('Note for the developers (optional)')).toBeInTheDocument()
    expect(off(button('Send to developers'))).toBeNull()
    fireEvent.click(button('Send to developers'))
    expect(await screen.findByText('Sent to developers.')).toBeInTheDocument()
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    // nobody to write to: no holding reply
    expect(onUseLine).not.toHaveBeenCalled()
  })
})

describe('queued and picked up', () => {
  it('queued: the steps, where it stands, and "Take back"', () => {
    show(queued())
    const list = stepList()
    expect(list.map(li => li.querySelector('span').textContent)).toEqual(['Sent to developers', 'Picked up', 'Fix ready', 'Fix live', 'Reporter told'])
    expect(list.map(li => li.getAttribute('aria-current'))).toEqual(['step', null, null, null, null])
    // a reached step says how long ago; one not reached says nothing
    expect(list.map(li => li.lastElementChild.textContent)).toEqual(['5m ago', '', '', '', ''])
    expect(screen.getByText('Waiting for the developers to pick it up.')).toBeInTheDocument()
    expect(button('Take back')).toBeInTheDocument()
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(screen.queryByText(WHAT_IS_SENT)).toBeNull()
    // whose words the developers hold is still said: it can change after sending
    expect(screen.getByText(INCLUDED).getAttribute('data-member-words')).toBe('included')
  })

  it('picked up: "The developers are working on it.", and it can still be taken back', () => {
    show(picked())
    expect(stepList().map(li => li.getAttribute('aria-current'))).toEqual([null, 'step', null, null, null])
    expect(stepList().map(li => li.lastElementChild.textContent)).toEqual(['1h ago', '5m ago', '', '', ''])
    expect(screen.queryByText('Waiting for the developers to pick it up.')).toBeNull()
    expect(screen.getByText('The developers are working on it.')).toBeInTheDocument()
    expect(button('Take back')).toBeInTheDocument()
  })

  it('"Take back" deletes the hand-off and says "Taken back."', async () => {
    answer = () => ok({ handoff: view({ state: 'off' }) })
    const { onChanged, onUseLine } = show(queued())
    button('Take back').focus()
    fireEvent.click(button('Take back'))
    expect(await screen.findByText('Taken back.')).toBe(screen.getByRole('status'))
    // a JSON object goes with it: the server takes nothing else on the owner's hand-off routes
    expect(calls).toEqual([{ url: HANDOFF_URL, method: 'DELETE', body: {}, credentials: 'same-origin', type: 'application/json' }])
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(onUseLine).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(panel())
  })

  it('a take back the server refuses (409) shows its sentence', async () => {
    answer = () => refused(409, 'A fix is already recorded')
    const { onChanged } = show(picked())
    fireEvent.click(button('Take back'))
    expect(await screen.findByText('A fix is already recorded')).toBe(screen.getByRole('status'))
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('a 400 from a route that is not the send is not shown word for word', async () => {
    answer = () => refused(400, 'Something a person should not read')
    show(queued())
    fireEvent.click(button('Take back'))
    expect(await screen.findByText('That didn’t go through. Try again.')).toBeInTheDocument()
    expect(screen.queryByText('Something a person should not read')).toBeNull()
  })

  it('a view that does not allow taking it back shows no button', () => {
    show(queued({ can: NO_TAP }))
    expect(screen.queryAllByRole('button')).toEqual([])
  })
})

describe('whose words the developers hold, after sending', () => {
  it('every state says it, once, in the server\'s sentence', () => {
    for (const v of [queued(), picked(), merged(), live(), told(), told({ report_open: true, can: { ...NO_TAP, send: true } })]) {
      const { unmount } = show(v)
      const said = screen.getAllByText(INCLUDED)
      expect(said, v.state).toHaveLength(1)
      expect(said[0].getAttribute('data-member-words'), v.state).toBe('included')
      unmount()
    }
  })

  it('a member who withdrew after sending: the line changes with the view', () => {
    const { again } = show(picked())
    expect(screen.getByText(INCLUDED)).toBeInTheDocument()
    again(picked({ member_words: 'withheld', note_required: true, words_line: WITHHELD_SENT }))
    expect(screen.queryByText(INCLUDED)).toBeNull()
    expect(screen.getByText(WITHHELD_SENT).getAttribute('data-member-words')).toBe('withheld')
    // a note went with it, so the developers still have something: nothing more is said
    expect(document.querySelector('[data-note-gone]')).toBeNull()
  })

  it('a brief that now holds no words and no note says so, and says what to do: take it back', () => {
    show(queued({ member_words: 'withheld', note_required: true, words_line: WITHHELD_SENT, note: '', note_gone_line: NOTE_GONE }))
    const gone = screen.getByText(NOTE_GONE)
    expect(gone.hasAttribute('data-note-gone')).toBe(true)
    // right under whose words go (it reads on from that line), and before the button it points at
    expect(screen.getByText(WITHHELD_SENT).nextElementSibling).toBe(gone)
    // it is the line that asks something of him, so it is the bright one
    expect(gone.className).toMatch(/wordsWithheld/)
    expect(screen.getByText(WITHHELD_SENT).className).not.toMatch(/wordsWithheld/)
    expect(gone.compareDocumentPosition(button('Take back')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('that line is the server\'s to say: with none, nothing is said, and it is never said once a fix is recorded', () => {
    const { again } = show(queued({ member_words: 'withheld', words_line: WITHHELD_SENT, note: '' }))
    expect(document.querySelector('[data-note-gone]')).toBeNull()
    again(merged({ member_words: 'withheld', words_line: WITHHELD_SENT, note: '', note_gone_line: NOTE_GONE }))
    expect(document.querySelector('[data-note-gone]')).toBeNull()
    expect(screen.queryByText(NOTE_GONE)).toBeNull()
  })

  it('his own report says its own line', () => {
    show(queued({ self: true, fixed_line: '', words_line: OWN_WORDS }))
    expect(screen.getByText(OWN_WORDS)).toBeInTheDocument()
  })

  it('the line is bright only where it asks for a note: before a send, with their words withheld', () => {
    const bright = (text) => /wordsWithheld/.test(screen.getByText(text).className)
    const { again } = show(withheld())
    expect(bright(WITHHELD)).toBe(true)
    // with the developers, or live: a fact, in the quiet colour
    for (const v of [queued, picked, merged, live]) {
      again(v({ member_words: 'withheld', note_required: true, words_line: WITHHELD_SENT }))
      expect(bright(WITHHELD_SENT), v().state).toBe(false)
    }
    // told and open again: a note can be written, so it asks again
    again(told({ report_open: true, member_words: 'withheld', note_required: true, words_line: WITHHELD, can: { ...NO_TAP, send: true } }))
    expect(bright(WITHHELD)).toBe(true)
    // their words go: never bright
    again(view())
    expect(bright(INCLUDED)).toBe(false)
  })
})

describe('a member who has asked to delete their account', () => {
  it('says so above the Developers block, in the server\'s sentence', () => {
    show(withheld({ deletion_line: DELETING }))
    const line = screen.getByText(DELETING)
    expect(line.hasAttribute('data-deletion-line')).toBe(true)
    // above the block, never inside it
    expect(panel().contains(line)).toBe(false)
    expect(line.compareDocumentPosition(panel()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // their words are withheld, and no reason about AI features is given
    expect(screen.getByText(WITHHELD)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/agreed|AI features/i)
  })

  it('"Tell the reporter" still works for them', async () => {
    show(live({ member_words: 'withheld', words_line: WITHHELD_SENT, deletion_line: DELETING }))
    expect(screen.getByText(DELETING)).toBeInTheDocument()
    fireEvent.click(button('Tell the reporter'))
    expect(await screen.findByText('Told. Closed as Fixed.')).toBeInTheDocument()
    expect(calls.map(c => c.url)).toEqual([REPLY_URL])
  })

  it('it is said in every state, and never when the server does not say it', () => {
    for (const v of [view(), queued(), picked(), merged(), live(), told()]) {
      const { unmount } = show({ ...v, deletion_line: DELETING })
      expect(screen.getAllByText(DELETING), v.state).toHaveLength(1)
      unmount()
    }
    for (const v of [view(), view({ deletion_line: undefined }), view({ deletion_line: '   ' }), view({ deletion_line: true })]) {
      const { unmount } = show(v)
      expect(document.querySelector('[data-deletion-line]')).toBeNull()
      unmount()
    }
  })

  it('with no hand-off to show there is no line either', () => {
    const { container } = show({ state: 'shipped', deletion_line: DELETING })
    expect(container.innerHTML).toBe('')
  })
})

describe('fix merged', () => {
  it('the steps, "The fix is ready. It is not live yet.", and the pull request and commit', () => {
    show(merged())
    expect(stepList().map(li => li.getAttribute('aria-current'))).toEqual([null, null, 'step', null, null])
    expect(screen.getByText('The fix is ready. It is not live yet.')).toBeInTheDocument()
    expect(screen.getByText('Pull request 6301, commit 4f2a91c8d0')).toBeInTheDocument()
    // a fix is recorded: there is nothing to take back, and nothing to tell yet
    expect(screen.queryAllByRole('button')).toEqual([])
  })

  it('a fix recorded straight from queued: "Picked up" was never stamped, so it reads skipped, not done', () => {
    show(merged({ steps: steps({ queued: minutesAgo(200), merged: minutesAgo(5) }) }))
    expect(stepList().map(li => li.getAttribute('aria-current'))).toEqual([null, null, 'step', null, null])
    expect(stepList().map(li => li.getAttribute('data-step-state'))).toEqual(['done', 'skipped', 'now', 'ahead', 'ahead'])
    // the word is in the row, where a screen reader reads it with the step's name
    expect(stepList().map(li => li.lastElementChild.textContent)).toEqual(['3h ago', 'skipped', '5m ago', '', ''])
    expect(stepList()[1].textContent).toBe('Picked upskipped')
    // grey, never the colour of a step that was done
    expect(stepList()[1].className).toMatch(/stepSkipped/)
    expect(stepList()[1].className).not.toMatch(/stepDone|stepNow/)
    expect(stepList()[0].className).toMatch(/stepDone/)
  })

  it('a step is done only when the server stamped it', () => {
    show(merged())
    expect(stepList().map(li => li.getAttribute('data-step-state'))).toEqual(['done', 'done', 'now', 'ahead', 'ahead'])
    expect(stepList().filter(li => /stepSkipped/.test(li.className))).toEqual([])
  })

  it('a live fix with two steps never stamped reads both as skipped', () => {
    show(live({ steps: steps({ queued: minutesAgo(300), live: minutesAgo(5) }) }))
    expect(stepList().map(li => li.getAttribute('data-step-state'))).toEqual(['done', 'skipped', 'skipped', 'now', 'ahead'])
    expect(stepList().map(li => li.lastElementChild.textContent)).toEqual(['5h ago', 'skipped', 'skipped', '5m ago', ''])
  })

  it('a step ahead is never skipped, and never says a time (a stamp left on it is not this round\'s)', () => {
    show(queued({ steps: steps({ queued: minutesAgo(5), live: minutesAgo(900) }) }))
    expect(stepList().map(li => li.getAttribute('data-step-state'))).toEqual(['now', 'ahead', 'ahead', 'ahead', 'ahead'])
    expect(stepList().map(li => li.lastElementChild.textContent)).toEqual(['5m ago', '', '', '', ''])
  })
})

describe('fixed and live, a member\'s report', () => {
  it('the heading, the ready line in a box, "Tell the reporter", "Edit first" and what the tap does', () => {
    show(live())
    expect(screen.getByRole('heading', { name: 'Fixed and live' })).toBeInTheDocument()
    expect(stepList().map(li => li.getAttribute('aria-current'))).toEqual([null, null, null, 'step', null])
    const box = screen.getByText(LINE)
    expect(box.hasAttribute('data-ready-line')).toBe(true)
    expect(box.tagName).toBe('P')                      // read-only: words, not a box to type in
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Tell the reporter', 'Edit first', 'Already told them'])
    const hint = screen.getByText('Sends this as your reply, emails the member and closes the report as Fixed.')
    expect(button('Tell the reporter').getAttribute('aria-describedby')).toBe(`${box.id} ${hint.id}`)
    expect(screen.getByText('Pull request 6301, commit 4f2a91c8d0')).toBeInTheDocument()
    // the server allows another send from here; the panel offers the one tap that tells the reporter instead
    expect(noButton('Send to developers')).toBeNull()
    expect(noButton('Send to developers again')).toBeNull()
    expect(noButton('Take back')).toBeNull()
  })

  it('"Tell the reporter" posts the server\'s line with outcome fixed, never a line built in the browser', async () => {
    const { onChanged, onUseLine } = show(live())
    button('Tell the reporter').focus()
    fireEvent.click(button('Tell the reporter'))
    expect(await screen.findByText('Told. Closed as Fixed.')).toBe(screen.getByRole('status'))
    // the round goes with the press: a second one for a round already told is answered with the first result
    expect(calls).toEqual([{ url: REPLY_URL, method: 'POST', body: { message: LINE, outcome: 'fixed', handoff_round: 1 }, credentials: 'same-origin', type: 'application/json' }])
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(onUseLine).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(panel())
  })

  it('⛔ the closing tap says which message it answers; one the member wrote after it stops the close, in words', async () => {
    const { onChanged } = show(live(), { seenMessageId: 'm7' })
    answer = () => refused(409, 'member_wrote_again')
    fireEvent.click(button('Tell the reporter'))
    expect(await screen.findByText('They wrote again. Read their new message first, then press this again.')).toBeInTheDocument()
    expect(calls[0].body).toEqual({ message: LINE, outcome: 'fixed', handoff_round: 1, seen_message_id: 'm7' })
    // nothing was closed: the conversation is read again, so their message is on screen
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(screen.queryByText('member_wrote_again')).toBeNull()
    expect(screen.queryByText('Told. Closed as Fixed.')).toBeNull()
    // the next press, with their message read, goes through
    answer = () => ok({})
    fireEvent.click(button('Tell the reporter'))
    expect(await screen.findByText('Told. Closed as Fixed.')).toBeInTheDocument()
  })

  it('his own report closed from the panel carries it too', async () => {
    show(liveOwn(), { seenMessageId: 'm4' })
    fireEvent.click(button('Close as fixed'))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].body).toEqual({ message: '', outcome: 'fixed', seen_message_id: 'm4' })
  })

  it('the round sent is the view\'s own, whichever it is', async () => {
    show(live({ round: 3 }))
    fireEvent.click(button('Tell the reporter'))
    await screen.findByText('Told. Closed as Fixed.')
    expect(calls[0].body.handoff_round).toBe(3)
  })

  it('whatever the line is, it is sent as it came', async () => {
    const odd = 'Fixed: “Résumé” view… Tell us if it is still wrong.'
    show(live({ fixed_line: odd }))
    fireEvent.click(button('Tell the reporter'))
    await screen.findByText('Told. Closed as Fixed.')
    expect(calls[0].body).toEqual({ message: odd, outcome: 'fixed', handoff_round: 1 })
  })

  it('"Edit first" hands the line and Fixed to the composer and sends nothing', () => {
    const { onUseLine, onChanged } = show(live())
    fireEvent.click(button('Edit first'))
    expect(onUseLine.mock.calls).toEqual([[LINE, { outcome: 'fixed' }]])
    expect(calls).toEqual([])
    expect(onChanged).not.toHaveBeenCalled()
    expect(said()).toBe('')
  })

  it('"Edit first" the composer could not take (an internal note is half written) says what to do', () => {
    const onUseLine = vi.fn(() => false)
    show(live(), { onUseLine })
    fireEvent.click(button('Edit first'))
    expect(onUseLine).toHaveBeenCalledTimes(1)
    expect(said()).toBe('Send or clear your internal note first.')
    expect(screen.getByRole('status').className).toMatch(/saidBad/)
    expect(calls).toEqual([])
    // once the composer takes it, the line goes
    onUseLine.mockImplementation(() => true)
    fireEvent.click(button('Edit first'))
    expect(said()).toBe('')
  })

  it('a report that is already closed keeps its taps and drops "Edit first" (its "Close as" is gone)', () => {
    show(live({ report_open: false, can: { ...NO_TAP, tell: true, mark_told: true } }))
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Tell the reporter', 'Already told them'])
  })

  it('with no composer to hand the line to there is no "Edit first"', () => {
    show(live(), { onUseLine: undefined })
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Tell the reporter', 'Already told them'])
  })

  it('a view with no line offers no tap that sends: an empty reply would close the report and tell nobody', () => {
    show(live({ fixed_line: '   ' }))
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Already told them'])
    expect(screen.getByRole('heading', { name: 'Fixed and live' })).toBeInTheDocument()
    expect(calls).toEqual([])
  })

  it('a fix marked live by hand says so, with the reason', () => {
    show(live({ live_how: 'by_hand', live_why: 'A data repair on the worker' }))
    expect(screen.getByText('Marked live by hand: A data repair on the worker')).toBeInTheDocument()
  })

  it('a fix the tool proved says nothing about how', () => {
    show(live())
    expect(screen.queryByText(/Marked live by hand/)).toBeNull()
  })

  it('a failed tell says so and leaves the button to try again', async () => {
    answer = () => refused(503, 'not ready')
    const { onChanged } = show(live())
    fireEvent.click(button('Tell the reporter'))
    expect(await screen.findByText('That didn’t go through. Try again.')).toBeInTheDocument()
    expect(onChanged).not.toHaveBeenCalled()
    await waitFor(() => expect(off(button('Tell the reporter'))).toBeNull())
  })
})

describe('"Already told them"', () => {
  it('is a text button under the two, with its hint: "Marks this as told. Sends nothing."', () => {
    show(live())
    const told = button('Already told them')
    expect(told.className).toMatch(/quiet/)
    expect(told.className).not.toMatch(/btnPrimary/)
    const hint = screen.getByText('Marks this as told. Sends nothing.')
    expect(told.getAttribute('aria-describedby')).toBe(hint.id)
    expect(button('Edit first').compareDocumentPosition(told) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('marks the round told and sends nothing: no reply, no line to the composer', async () => {
    answer = () => ok({ handoff: told({ told_how: 'by_hand' }) })
    const { onChanged, onUseLine } = show(live())
    button('Already told them').focus()
    fireEvent.click(button('Already told them'))
    expect(await screen.findByText('Marked as told. Nothing was sent.')).toBe(screen.getByRole('status'))
    expect(calls).toEqual([{ url: TOLD_URL, method: 'POST', body: { round: 1 }, credentials: 'same-origin', type: 'application/json' }])
    expect(calls.filter(c => c.url === REPLY_URL)).toEqual([])
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(onUseLine).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(panel())
  })

  it('a report that has moved on (409) shows the server\'s sentence', async () => {
    answer = () => refused(409, 'This report has moved on. Reload it.')
    const { onChanged } = show(live())
    fireEvent.click(button('Already told them'))
    expect(await screen.findByText('This report has moved on. Reload it.')).toBe(screen.getByRole('status'))
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('is offered only where the server allows it, and never on his own report', () => {
    const { again } = show(live({ can: { ...NO_TAP, send: true, tell: true } }))
    expect(noButton('Already told them')).toBeNull()
    expect(screen.queryByText('Marks this as told. Sends nothing.')).toBeNull()
    again(liveOwn({ can: { ...NO_TAP, send: true, close_self: true, mark_told: true } }))
    expect(noButton('Already told them')).toBeNull()
    again(merged({ can: { ...NO_TAP, mark_told: true } }))
    expect(noButton('Already told them')).toBeNull()
  })

  it('afterwards the panel says it was marked, not that a reply went', () => {
    show(told({ told_how: 'by_hand', report_open: true, can: { ...NO_TAP, send: true }, again_line: '' }))
    expect(screen.getByText('Marked as told 2 hours ago.')).toBeInTheDocument()
    expect(screen.queryByText(/Reporter told \d/)).toBeNull()
    // it never closed the report, so nothing "is open again" and nobody "wrote back"
    expect(document.querySelector('[data-again-line]')).toBeNull()
    expect(button('Send to developers again')).toBeInTheDocument()
  })
})

describe('fixed and live, his own report', () => {
  it('shows "Close as fixed" and no line: there is nobody to tell', () => {
    show(liveOwn())
    expect(screen.getByRole('heading', { name: 'Fixed and live' })).toBeInTheDocument()
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Close as fixed'])
    expect(document.querySelector('[data-ready-line]')).toBeNull()
    expect(screen.queryByText('Sends this as your reply, emails the member and closes the report as Fixed.')).toBeNull()
    expect(stepList().map(li => li.querySelector('span').textContent).at(-1)).toBe('Closed')
  })

  it('"Close as fixed" closes it with no words, so no reply and no email go out', async () => {
    const { onChanged, onUseLine } = show(liveOwn())
    fireEvent.click(button('Close as fixed'))
    expect(await screen.findByText('Closed as fixed.')).toBe(screen.getByRole('status'))
    expect(calls).toEqual([{ url: REPLY_URL, method: 'POST', body: { message: '', outcome: 'fixed' }, credentials: 'same-origin', type: 'application/json' }])
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(onUseLine).not.toHaveBeenCalled()
  })

  it('a line the server did send for his own report is still not offered', () => {
    show(liveOwn({ fixed_line: LINE }))
    expect(screen.queryByText(LINE)).toBeNull()
    expect(noButton('Tell the reporter')).toBeNull()
    expect(noButton('Edit first')).toBeNull()
  })
})

describe('reporter told', () => {
  it('says when, and offers nothing while the report stays closed', () => {
    show(told())
    expect(screen.getByText('Reporter told 2 hours ago.')).toBeInTheDocument()
    expect(stepList().map(li => li.getAttribute('aria-current'))).toEqual([null, null, null, null, 'step'])
    expect(stepList().at(-1).lastElementChild.textContent).toBe('2h ago')
    expect(screen.queryAllByRole('button')).toEqual([])
    expect(screen.queryByText('They wrote back after the fix.')).toBeNull()
    expect(screen.queryByRole('heading')).toBeNull()
  })

  it('open again because the member wrote: "They wrote back after the fix." and "Send to developers again"', async () => {
    const { onChanged } = show(told({ report_open: true, again_line: 'They wrote back after the fix.', can: { ...NO_TAP, send: true } }))
    expect(screen.getByText('They wrote back after the fix.').hasAttribute('data-again-line')).toBe(true)
    expect(screen.getByText(INCLUDED)).toBeInTheDocument()
    expect(screen.getAllByRole('button').map(b => b.textContent.trim())).toEqual(['Send to developers again'])
    fireEvent.click(button('Send to developers again'))
    typeNote('Note for the developers (optional)', 'Still wrong on the weekly chart')
    expect(screen.getAllByRole('button').map(b => b.textContent.trim())).toEqual(['Send to developers again', 'Cancel'])
    fireEvent.click(button('Send to developers again'))
    expect(await screen.findByText('Sent to developers.')).toBeInTheDocument()
    expect(calls).toEqual([{ url: HANDOFF_URL, method: 'POST', body: { note: 'Still wrong on the weekly chart' }, credentials: 'same-origin', type: 'application/json' }])
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
  })

  it('open again because the owner opened it: "It is open again.", never "They wrote back"', () => {
    show(told({ report_open: true, again_line: 'It is open again.', can: { ...NO_TAP, send: true } }))
    expect(screen.getByText('It is open again.').hasAttribute('data-again-line')).toBe(true)
    expect(screen.queryByText('They wrote back after the fix.')).toBeNull()
    expect(button('Send to developers again')).toBeInTheDocument()
  })

  it('which of the two it is, is the server\'s to say: a view with no line never claims the member wrote', () => {
    const open = told({ report_open: true, can: { ...NO_TAP, send: true } })
    delete open.again_line
    const { again } = show(open)
    expect(screen.getByText('It is open again.')).toBeInTheDocument()
    expect(screen.queryByText('They wrote back after the fix.')).toBeNull()
    // a line the server left empty on purpose says nothing
    again({ ...open, again_line: '' })
    expect(document.querySelector('[data-again-line]')).toBeNull()
    // and a closed report says neither, whatever the line
    again(told({ again_line: 'They wrote back after the fix.' }))
    expect(document.querySelector('[data-again-line]')).toBeNull()
  })

  it('his own report: "Closed as fixed 2 hours ago."; open again it says only that', () => {
    const closed = told({ self: true, fixed_line: '', words_line: OWN_WORDS, steps: steps({ queued: minutesAgo(600), picked: minutesAgo(590), merged: minutesAgo(400), live: minutesAgo(300), told: minutesAgo(125) }, true) })
    const { again } = show(closed)
    expect(screen.queryByText(/Reporter told/)).toBeNull()
    expect(screen.getByText('Closed as fixed 2 hours ago.')).toBeInTheDocument()
    again({ ...closed, report_open: true, again_line: 'It is open again.', can: { ...NO_TAP, send: true } })
    expect(screen.queryByText('They wrote back after the fix.')).toBeNull()
    expect(screen.getByText('It is open again.')).toBeInTheDocument()
    expect(button('Send to developers again')).toBeInTheDocument()
  })
})

describe('while a call is out', () => {
  it('the buttons are aria-disabled, never disabled, and a second press posts nothing', async () => {
    const gate = deferred()
    answer = () => gate.promise
    const { onChanged } = show(live())
    fireEvent.click(button('Tell the reporter'))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(screen.getAllByRole('button').map(off)).toEqual(['true', 'true', 'true'])
    expect(screen.getAllByRole('button').map(b => b.disabled)).toEqual([false, false, false])
    expect(panel().getAttribute('aria-busy')).toBe('true')
    // a second press, on any of them, posts nothing: the reporter is told once
    fireEvent.click(button('Tell the reporter'))
    fireEvent.click(button('Edit first'))
    fireEvent.click(button('Already told them'))
    expect(calls).toHaveLength(1)
    await act(async () => { gate.resolve(ok({ ok: true })) })
    expect(await screen.findByText('Told. Closed as Fixed.')).toBeInTheDocument()
    await waitFor(() => expect(screen.getAllByRole('button').map(off)).toEqual([null, null, null]))
    expect(panel().getAttribute('aria-busy')).toBeNull()
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  it('"Edit first" pressed while a tell is out hands nothing to the composer', async () => {
    const gate = deferred()
    answer = () => gate.promise
    const { onUseLine } = show(live())
    fireEvent.click(button('Tell the reporter'))
    await waitFor(() => expect(calls).toHaveLength(1))
    fireEvent.click(button('Edit first'))
    expect(onUseLine).not.toHaveBeenCalled()
    await act(async () => { gate.resolve(ok({ ok: true })) })
    await screen.findByText('Told. Closed as Fixed.')
  })

  it('the note\'s buttons too: Send and Cancel wait, and Cancel does not close the note under the call', async () => {
    const gate = deferred()
    answer = () => gate.promise
    show(view())
    fireEvent.click(button('Send to developers'))
    typeNote('Note for the developers (optional)', 'The legend')
    fireEvent.click(button('Send to developers'))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(off(button('Send to developers'))).toBe('true')
    expect(off(button('Cancel'))).toBe('true')
    fireEvent.click(button('Cancel'))
    fireEvent.click(button('Send to developers'))
    expect(screen.getByLabelText('Note for the developers (optional)').value).toBe('The legend')
    expect(calls).toHaveLength(1)
    await act(async () => { gate.resolve(ok({ handoff: queued() })) })
    await screen.findByText('Sent to developers.')
  })

  it('the panel stays busy until the drawer has read the report again', async () => {
    const reload = deferred()
    const onChanged = vi.fn(() => reload.promise)
    answer = () => ok({ handoff: view({ state: 'off' }) })
    show(queued(), { onChanged })
    fireEvent.click(button('Take back'))
    expect(await screen.findByText('Taken back.')).toBeInTheDocument()
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(off(button('Take back'))).toBe('true')
    fireEvent.click(button('Take back'))
    expect(calls).toHaveLength(1)
    await act(async () => { reload.resolve() })
    await waitFor(() => expect(off(button('Take back'))).toBeNull())
  })

  it('a reload that fails does not turn a tap that worked into a failure', async () => {
    const onChanged = vi.fn(async () => { throw new Error('reload') })
    show(queued(), { onChanged })
    fireEvent.click(button('Take back'))
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(off(button('Take back'))).toBeNull())
    expect(said()).toBe('Taken back.')
  })
})

describe('the panel as the report changes under it', () => {
  it('the result stays said when the new view arrives', async () => {
    const { again } = show(view())
    fireEvent.click(button('Send to developers'))
    fireEvent.click(button('Send to developers'))
    await screen.findByText('Sent to developers.')
    again(queued())
    expect(said()).toBe('Sent to developers.')
    expect(button('Take back')).toBeInTheDocument()
    expect(panel().getAttribute('data-handoff-panel')).toBe('queued')
  })

  it('a hand-off that moves while the note is open closes the note, and it does not come back open by itself', () => {
    const { again } = show(view())
    fireEvent.click(button('Send to developers'))
    expect(screen.getByRole('textbox')).toBeInTheDocument()
    again(queued())
    expect(screen.queryByRole('textbox')).toBeNull()
    again(view({ state: 'off', round: 1 }))
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(button('Send to developers')).toBeInTheDocument()
  })

  it('no hand-off to show (an unreadable one, an older server) renders nothing', () => {
    const { container, again } = show(null)
    expect(container.innerHTML).toBe('')
    again(undefined)
    expect(container.innerHTML).toBe('')
    again('queued')
    expect(container.innerHTML).toBe('')
    again(view({ state: 'shipped' }))
    expect(container.innerHTML).toBe('')
  })

  it('a view with no "can" offers no tap', () => {
    show(view({ state: 'queued', can: undefined, steps: steps({ queued: minutesAgo(5) }) }))
    expect(screen.queryAllByRole('button')).toEqual([])
    expect(screen.getByText('Waiting for the developers to pick it up.')).toBeInTheDocument()
  })
})

describe('what a screen reader and a keyboard get', () => {
  it('one status line, in the page from the start and empty until a tap', () => {
    show(view())
    expect(screen.getAllByRole('status')).toHaveLength(1)
    expect(said()).toBe('')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('the panel is a named region that can take focus, and is not a tab stop', () => {
    show(queued())
    expect(panel().tagName).toBe('SECTION')
    expect(panel().getAttribute('tabindex')).toBe('-1')
  })

  it('the steps are an ordered list', () => {
    show(queued())
    expect(screen.getByRole('list', { name: 'Steps' }).tagName).toBe('OL')
  })

  it('no button is ever natively disabled, in any state', () => {
    for (const v of [view(), withheld(), own(), queued(), picked(), merged(), live(), liveOwn(), told({ report_open: true, can: { send: true } }), withheld({ deletion_line: DELETING })]) {
      const { unmount } = show(v)
      expect(screen.queryAllByRole('button').filter(b => b.disabled), v.state).toEqual([])
      expect(screen.queryAllByRole('button').filter(b => b.getAttribute('type') !== 'button'), v.state).toEqual([])
      unmount()
    }
  })

  it('the icon on the button is drawn in the button\'s own colour, never gold', () => {
    show(view())
    const icon = button('Send to developers').querySelector('svg')
    expect(icon).not.toBeNull()
    expect(icon.outerHTML).not.toMatch(/gold|url\(#/i)
  })
})

describe('the stylesheet', () => {
  it('buttons are 44 px tall at 1024 and narrower, and the note is 16 px so a phone does not zoom', () => {
    const touch = mediaBlock('(max-width: 1024px)')
    expect(rule(touch, '.btn, .btnPrimary, .quiet')).toBe('min-height: var(--tap-min, 44px);')
    expect(rule(touch, '.note')).toBe('font-size: 16px;')
  })

  it('an aria-disabled button looks it, and does not light up under the pointer', () => {
    expect(rule(CSS, '.btn[aria-disabled="true"], .btnPrimary[aria-disabled="true"], .quiet[aria-disabled="true"]')).toMatch(/opacity: \.45/)
    expect(CSS).toContain('.btn:hover:not([aria-disabled="true"])')
    expect(CSS).toContain('.btnPrimary:hover:not([aria-disabled="true"])')
    expect(CSS).toContain('.quiet:hover:not([aria-disabled="true"])')
    expect(CSS).not.toMatch(/:disabled/)
  })

  it('every button and the panel show a focus ring', () => {
    expect(rule(CSS, '.btn:focus-visible, .btnPrimary:focus-visible, .quiet:focus-visible')).toMatch(/outline: 2px solid var\(--set-ring\)/)
    expect(rule(CSS, '.panel:focus-visible')).toMatch(/outline: 2px solid var\(--set-ring\)/)
  })

  it('only the two breakpoints, 640 and 1024', () => {
    const queries = [...CSS.matchAll(/@media\s*([^{]+)\{/g)].map(m => m[1].trim())
    expect(queries).toEqual(['(max-width: 1024px)', '(max-width: 640px)'])
  })

  it('no gold here: the one gold mark of a hand-off is on the inbox list', () => {
    expect(CSS).not.toMatch(/gold/i)
  })

  it('colours come from the Signature tokens: no colour is written out', () => {
    expect(CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/)
  })

  it('a skipped step is grey with a broken bar: never the colour of a step that was done', () => {
    expect(rule(CSS, '.stepSkipped')).toBe('border-top-style: dashed;')
    expect(rule(mediaBlock('(max-width: 640px)'), '.stepSkipped')).toBe('border-left-style: dashed;')
    // it sets no colour of its own: the label and the bar keep the grey of a step that was not reached
    expect(CSS.match(/\.stepSkipped[^{]*\{[^}]*\}/g).join(' ')).not.toMatch(/(?:^|[;{\s])color:|border-(?:top|left)-color/)
    expect(rule(CSS, '.stepLabel')).toMatch(/color: var\(--set-faint\)/)
  })

  it('the line above the block is a quiet hairline box, in tokens', () => {
    expect(rule(CSS, '.deletion')).toMatch(/border: 1px solid var\(--set-edge\)/)
    expect(rule(CSS, '.deletion')).toMatch(/color: var\(--set-bright\)/)
  })

  it('on a phone the steps run down the panel instead of across', () => {
    expect(rule(CSS, '.steps')).toMatch(/grid-auto-flow: column/)
    expect(rule(mediaBlock('(max-width: 640px)'), '.steps')).toMatch(/grid-auto-flow: row/)
  })

  it('the status line takes no room while it is empty, and stays in the page', () => {
    expect(rule(CSS, '.said:empty')).toBe('margin-top: calc(-1 * var(--handoff-gap));')
    expect(CSS).not.toMatch(/\.said[^{]*\{[^}]*display:\s*none/)
  })
})
