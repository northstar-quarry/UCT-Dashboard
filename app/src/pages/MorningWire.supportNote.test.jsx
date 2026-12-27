// Help & Feedback Release 4 (spec F2, ruling R4-3): a member's saved note on the wire can ALSO go to support.
// After "Saved", a member (never an admin, never an owner-only setup control, never without the Help host) sees a
// quiet "Send to support too". Pressing it removes the note panel and opens the report panel as an idea with the same
// words. Nothing is sent by itself, and the wire's own log is written exactly as before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'

const RUNDOWN =
  '<div class="rd-sections">' +
  '<section class="rd-seg" data-seg="tape"><div class="rd-seg-label">THE TAPE</div><p>Breadth narrowed into the close.</p></section>' +
  '<section class="rd-seg" data-seg="picks"><div class="rd-seg-label">TOP PICKS ★</div><p>Two names.</p></section>' +
  '<section class="rd-seg" data-seg="missed:ZZZ"><div class="rd-seg-label">Owner log</div><p>x</p></section>' +
  '<section class="rd-seg" data-seg="mixed"><div class="rd-seg-label">  What the   Fed said </div><p>x</p></section>' +
  '<section class="rd-seg" data-seg="bare"><div class="rd-seg-label"></div><p>x</p></section>' +
  '</div>'
const DATE = '2026-12-23'

const view = vi.hoisted(() => ({ role: 'member', mounted: true, openReport: vi.fn() }))
vi.mock('swr', () => ({
  default: vi.fn((key) => (key === '/api/rundown' ? { data: { html: RUNDOWN, date: DATE } } : { data: null })),
  useSWRConfig: () => ({ mutate: vi.fn() }),
}))
vi.mock('../context/AuthContext', async (orig) => ({
  ...(await orig()),
  useAuth: () => ({ user: { id: 'u1', role: view.role }, isPaid: true, plan: 'pro' }),
}))
vi.mock('../components/feedbackDoor', async (orig) => ({
  ...(await orig()),
  feedbackMenuMounted: () => view.mounted,
  openReport: view.openReport,
}))

import { renderWithProviders } from '../test-utils'
import MorningWire, { SUPPORT_NOTE_MAX, SUPPORT_OFFER_MS } from './MorningWire'

let posts
let saveOk
beforeEach(() => {
  view.role = 'member'
  view.mounted = true
  view.openReport.mockReset()
  posts = []
  saveOk = true
  globalThis.fetch = vi.fn(async (url, opts) => {
    if (opts?.method === 'POST') {
      posts.push({ url, opts, body: JSON.parse(opts.body) })
      return saveOk ? { ok: true, status: 200, json: async () => ({ ok: true }) } : { ok: false, status: 500, json: async () => ({}) }
    }
    return { ok: true, status: 200, json: async () => ({ feedback: {} }) }
  })
})
afterEach(() => { vi.restoreAllMocks() })

/** Opens the page, opens the note on `seg`, types `words`, presses Save and waits for the status.
 *  `before` runs once the page has drawn its controls, to put something more on it first. */
async function saveNote(seg, words, { status = 'Saved', before = null } = {}) {
  const { container } = renderWithProviders(<MorningWire />)
  await waitFor(() => expect(container.querySelector('[data-fb-note="tape"]')).not.toBeNull())
  if (before) before(container)
  expect(container.querySelector(`[data-fb-note="${seg}"]`)).not.toBeNull()
  fireEvent.click(container.querySelector(`[data-fb-note="${seg}"]`))
  await waitFor(() => expect(container.querySelector('.rd-note-input')).not.toBeNull())
  container.querySelector('.rd-note-input').value = words
  const timers = vi.spyOn(globalThis, 'setTimeout')
  fireEvent.click(container.querySelector('[data-fb-note-save]'))
  await waitFor(() => expect(container.querySelector('.rd-note-status')?.textContent).toBe(status))
  const waits = (ms) => timers.mock.calls.filter((c) => c[1] === ms)
  return { container, waits, timers, offer: () => container.querySelector('.rd-note-support') }
}

describe('Morning Wire: a member\'s saved note can also go to support', () => {
  it('CONTROL: before a save there is no offer, and the panel has its text box, status and Save', async () => {
    const { container } = renderWithProviders(<MorningWire />)
    await waitFor(() => expect(container.querySelector('[data-fb-note="tape"]')).not.toBeNull())
    fireEvent.click(container.querySelector('[data-fb-note="tape"]'))
    await waitFor(() => expect(container.querySelector('.rd-note-input')).not.toBeNull())
    expect(container.querySelector('.rd-note-support')).toBeNull()
    expect(container.querySelector('.rd-note-status').textContent).toBe('')
    expect(container.querySelector('[data-fb-note-save]').textContent).toBe('Save note')
  })

  it('a member sees "Send to support too" beside "Saved", and the panel stays 6 seconds instead of 0.7', async () => {
    const { container, waits, offer } = await saveNote('tape', 'the breadth read was a day old')
    const more = offer()
    expect(more).not.toBeNull()
    expect(more.tagName).toBe('BUTTON')
    expect(more.getAttribute('type')).toBe('button')
    expect(more.textContent).toBe('Send to support too')
    // beside the status: in the same row, right after it, before Save
    const actions = container.querySelector('.rd-note-actions')
    expect([...actions.children].map((el) => el.className)).toEqual(['rd-note-status', 'rd-note-support', 'rd-note-save'])
    expect(container.querySelector('.rd-note-status').textContent).toBe('Saved')
    // the removal timer
    expect(SUPPORT_OFFER_MS).toBe(6000)
    expect(waits(6000)).toHaveLength(1)
    expect(waits(700)).toHaveLength(0)
    expect(container.querySelector('.rd-note-panel')).not.toBeNull()
    waits(6000)[0][0]()                                   // the 6 seconds pass
    expect(container.querySelector('.rd-note-panel')).toBeNull()
    expect(view.openReport).not.toHaveBeenCalled()        // nothing opens unless it is pressed
  })

  it('pressing it removes the note panel and opens an idea with the section and the note, coming back to the note button', async () => {
    const { container, offer } = await saveNote('tape', '  the breadth read was a day old  ')
    fireEvent.click(offer())
    expect(container.querySelector('.rd-note-panel')).toBeNull()
    expect(view.openReport).toHaveBeenCalledTimes(1)
    expect(view.openReport).toHaveBeenCalledWith({
      kind: 'idea',
      prefill: 'Morning Wire, The tape: the breadth read was a day old',
      returnTo: container.querySelector('[data-fb-note="tape"]'),
    })
    expect(container.querySelector('[data-fb-note="tape"]')).not.toBeNull()
  })

  it('the section is named as a member reads it: the star and the controls in the label are not part of it', async () => {
    const { offer } = await saveNote('picks', 'second name was extended')
    fireEvent.click(offer())
    expect(view.openReport.mock.calls[0][0].prefill).toBe('Morning Wire, Top picks: second name was extended')
  })

  it('the bar under the brief: "The whole brief", coming back to its own note button', async () => {
    const { container, offer } = await saveNote('overall', 'too long today')
    fireEvent.click(offer())
    const sent = view.openReport.mock.calls[0][0]
    expect(sent.prefill).toBe('Morning Wire, The whole brief: too long today')
    expect(sent.returnTo).toBe(container.querySelector('.rd-overall-fb [data-fb-note="overall"]'))
    expect(sent.kind).toBe('idea')
  })

  it('the wire\'s own log is written exactly as before: one POST, the same body, and the offer sends nothing', async () => {
    const { offer } = await saveNote('tape', 'the breadth read was a day old')
    expect(posts).toHaveLength(1)
    expect(posts[0].url).toBe('/api/wire-feedback')
    expect(posts[0].opts.method).toBe('POST')
    expect(posts[0].opts.credentials).toBe('include')
    expect(posts[0].opts.headers).toEqual({ 'Content-Type': 'application/json' })
    expect(posts[0].body).toEqual({ market_date: DATE, segment_key: 'tape', note: 'the breadth read was a day old' })
    const before = globalThis.fetch.mock.calls.length
    fireEvent.click(offer())
    expect(globalThis.fetch.mock.calls.length).toBe(before)
    expect(posts).toHaveLength(1)
  })

  it('an admin sees no offer: Saved, and the panel goes after 0.7 seconds as it always has', async () => {
    view.role = 'admin'
    const { container, waits, offer } = await saveNote('tape', 'tighten the open')
    expect(offer()).toBeNull()
    expect([...container.querySelector('.rd-note-actions').children].map((el) => el.className)).toEqual(['rd-note-status', 'rd-note-save'])
    expect(waits(700)).toHaveLength(1)
    expect(waits(6000)).toHaveLength(0)
    expect(posts[0].body).toEqual({ market_date: DATE, segment_key: 'tape', note: 'tighten the open' })
    waits(700)[0][0]()
    expect(container.querySelector('.rd-note-panel')).toBeNull()
    expect(view.openReport).not.toHaveBeenCalled()
  })

  it('no Help host on the page: no offer, the old timing', async () => {
    view.mounted = false
    const { waits, offer } = await saveNote('tape', 'tighten the open')
    expect(offer()).toBeNull()
    expect(waits(700)).toHaveLength(1)
    expect(waits(6000)).toHaveLength(0)
  })

  it('a save the server refuses: "Save failed", no offer, the panel stays', async () => {
    saveOk = false
    const { container, waits, offer } = await saveNote('tape', 'tighten the open', { status: 'Save failed — try again' })
    expect(offer()).toBeNull()
    expect(container.querySelector('.rd-note-panel')).not.toBeNull()
    expect(waits(6000)).toHaveLength(0)
    expect(waits(700)).toHaveLength(0)
  })

  it('a note saved empty (cleared): nothing to send, so no offer', async () => {
    const { waits, offer } = await saveNote('tape', '   ')
    expect(posts[0].body).toEqual({ market_date: DATE, segment_key: 'tape', note: '' })
    expect(offer()).toBeNull()
    expect(waits(700)).toHaveLength(1)
  })

  it('an owner-only control (a missed-setup key) never gets the offer, whoever saves it', async () => {
    const { offer, waits } = await saveNote('missed:ZZZ', 'tight under the high')
    expect(posts[0].body.segment_key).toBe('missed:ZZZ')                       // the save itself went through
    expect(offer()).toBeNull()
    expect(waits(700)).toHaveLength(1)
    expect(waits(6000)).toHaveLength(0)
  })

  it('the same for a note on a setup card, even where a member could reach one', async () => {
    // The cards' controls are drawn for the owner only. This puts one on a member's page, to read the rule itself:
    // a setup card with its note control, as setupFeedback.js draws them (the note opens under `.rd-setup-fb`).
    const setupCard = (container) => {
      container.querySelector('.rd-sections').insertAdjacentHTML('beforeend',
        '<div class="rd-pick" data-fb-sym="LITE"><span class="rd-setup-fb"><button data-fb-note="setup:LITE">note</button></span></div>')
    }
    const { offer, waits } = await saveNote('setup:LITE', 'tight under the high', { before: setupCard })
    expect(posts[0].body.segment_key).toBe('setup:LITE')                       // the save itself went through
    expect(offer()).toBeNull()
    expect(waits(700)).toHaveLength(1)
    expect(waits(6000)).toHaveLength(0)
  })

  it('saving again: still one offer, the 6 seconds start again, and the newest words are the ones sent', async () => {
    const { container, waits, timers, offer } = await saveNote('tape', 'first words')
    const firstTimer = timers.mock.results[timers.mock.calls.findIndex((c) => c[1] === 6000)].value
    container.querySelector('.rd-note-input').value = 'second words'
    const clears = vi.spyOn(globalThis, 'clearTimeout')
    fireEvent.click(container.querySelector('[data-fb-note-save]'))
    await waitFor(() => expect(posts).toHaveLength(2))
    await waitFor(() => expect(waits(6000)).toHaveLength(2))
    expect(container.querySelectorAll('.rd-note-support')).toHaveLength(1)
    // the first save's timer was cancelled: the panel does not vanish 6 seconds after the FIRST save
    expect(clears.mock.calls.some((c) => c[0] === firstTimer)).toBe(true)
    fireEvent.click(offer())
    expect(view.openReport.mock.calls[0][0].prefill).toBe('Morning Wire, The tape: second words')
  })

  it('saving again with the words cleared takes the offer away', async () => {
    const { container, offer } = await saveNote('tape', 'first words')
    expect(offer()).not.toBeNull()
    container.querySelector('.rd-note-input').value = ''
    fireEvent.click(container.querySelector('[data-fb-note-save]'))
    await waitFor(() => expect(posts).toHaveLength(2))
    await waitFor(() => expect(container.querySelector('.rd-note-status').textContent).toBe('Saved'))
    // read while the panel is still on the page (it goes 0.7 seconds later): the offer went with the words
    expect(container.querySelector('.rd-note-panel')).not.toBeNull()
    expect(offer()).toBeNull()
  })

  it('a door that throws does not break the page: the panel is still removed', async () => {
    view.openReport.mockImplementation(() => { throw new Error('no host') })
    const { container, offer } = await saveNote('tape', 'x y z')
    const escaped = []
    const onEscape = (reason) => { escaped.push(String(reason?.message || reason)) }
    process.on('unhandledRejection', onEscape)
    try {
      expect(() => fireEvent.click(offer())).not.toThrow()
      await new Promise((done) => setTimeout(done, 30))
    } finally { process.off('unhandledRejection', onEscape) }
    expect(view.openReport).toHaveBeenCalledTimes(1)
    expect(escaped).toEqual([])                            // the click handler swallowed it
    expect(container.querySelector('.rd-note-panel')).toBeNull()
  })
})

describe('the words', () => {
  /** Saves a note on `seg`, presses the offer, and gives back the words the report panel was opened with. */
  async function sentWords(seg, words, opts) {
    const { offer } = await saveNote(seg, words, opts)
    fireEvent.click(offer())
    return view.openReport.mock.calls[0][0].prefill
  }

  it('a title in mixed case is kept as written, its spaces tidied (one in capitals reads as a sentence: "The tape", above)', async () => {
    expect(await sentWords('mixed', 'x')).toBe('Morning Wire, What the Fed said: x')
  })

  it('a section with no title is named by its key', async () => {
    expect(await sentWords('bare', 'x')).toBe('Morning Wire, bare: x')
  })

  it('whatever controls sit in the title are not read as part of it', async () => {
    const moreControls = (container) => {
      const label = container.querySelector('section.rd-seg[data-seg="tape"] > .rd-seg-label')
      label.querySelector('.rd-fb').insertAdjacentHTML('beforeend', '<span>MORE</span>')
      label.insertAdjacentHTML('beforeend', '<button type="button">PIN</button>')
      expect(label.textContent).toMatch(/THE TAPE.*MORE.*PIN/)        // control: they are in the label's own text
    }
    expect(await sentWords('tape', 'x', { before: moreControls })).toBe('Morning Wire, The tape: x')
  })

  it('at most 2,000 characters of the note, counted as characters; the wire\'s own log still has all of it', async () => {
    expect(SUPPORT_NOTE_MAX).toBe(2000)
    const long = `${'a'.repeat(1999)}\u{1F600}${'b'.repeat(50)}`
    expect(await sentWords('tape', long)).toBe(`Morning Wire, The tape: ${'a'.repeat(1999)}\u{1F600}`)
    expect(posts[0].body.note).toBe(long)
  })
})

describe('the look (MorningWire.module.css)', () => {
  const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'MorningWire.module.css'), 'utf8').replace(/\r\n/g, '\n')
  const rule = (selector) => {
    const at = css.indexOf(selector + ' {')
    return at < 0 ? '' : css.slice(at, css.indexOf('}', at) + 1)
  }

  it('a quiet text button, global like the Save button: no fill, no border, the app\'s tokens only', () => {
    const base = rule(':global(.rd-note-support)')
    expect(base).not.toBe('')
    expect(base).toMatch(/background:\s*none/)
    expect(base).toMatch(/border:\s*none/)
    expect(base).toMatch(/color:\s*var\(--ut-gold\)/)
    expect(base).toMatch(/font-size:\s*var\(--text-sm\)/)
    expect(base).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(rule(':global(.rd-note-save)')).toMatch(/background:\s*var\(--ut-gold\)/)   // control: Save is the filled one
    expect(css).toMatch(/:global\(\.rd-note-support:focus-visible\)\s*\{[^}]*outline:\s*2px solid/)
  })

  it('the Save button beside it can be read: it keeps its fill inside the rundown, which strips every other one', () => {
    // why it needs saying: the rundown blanks every background inside it, with !important, at one class of weight
    expect(css).toMatch(/\.rundownWrap,\s*\.rundownWrap \* \{[^}]*background:\s*transparent !important/)
    // so the button's own rule (one class) lost, and its dark words sat on the dark panel. Two classes and !important win.
    const keep = css.match(/^(.*:global\(\.rd-note-save\)) \{ background: var\(--ut-gold\) (!important); \}$/m)
    expect(keep).not.toBeNull()
    expect(keep[1]).toBe('.rundownWrap :global(.rd-note-save)')
    expect(css.indexOf(keep[0])).toBeGreaterThan(css.indexOf('.rundownWrap *'))
    // and the words on it stay the dark ones
    expect(rule(':global(.rd-note-save)')).toMatch(/color:\s*var\(--bg\)/)
  })

  it('44 px tall on touch, in a 1024 block', () => {
    const touch = css.match(/@media \(max-width: (\d+)px\) \{\s*:global\(\.rd-note-support\) \{([^}]*)\}\s*\}/)
    expect(touch).not.toBeNull()
    expect(touch[1]).toBe('1024')
    expect(touch[2]).toMatch(/min-height:\s*44px/)
  })
})
