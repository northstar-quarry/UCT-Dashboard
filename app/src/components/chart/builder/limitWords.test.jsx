// The limits a member can meet while making and keeping indicators (member-experience audit 2026-12-21, item 19):
// each says what it is, shows before it is hit, and says what to do. The words as tables, the two mirrored numbers
// held to the server's own constants, then the surfaces that show them.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import * as registry from '../engine/nativeRegistry'
import { mergeChartSettings } from '../chartDefaults'

vi.mock('./inspect/markCompute', () => {
  const compute = (def, bars) => ({ outputs: (def.plots || []).map((p) => ({ key: p.key, values: bars.map(() => 0) })) })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})

import IndicatorStudio from './studio/IndicatorStudio'
import SharePanel, { RECIPIENT_SEES_SENTENCE, LINK_COPIED_LINE } from './SharePanel'
import SaveReceipt, { SHARE_LABEL, OPEN_YOURS_LABEL, WHERE_IT_IS_LINE } from './studio/SaveReceipt'
import { MAX_SAVED_INDICATORS, MAX_LIBRARY_LISTINGS, SAVED_NOTE_WITHIN, savedCountNote, savedIndicatorCount, memoryNote, MEMORY_MESSAGES, LISTING_LIMIT_LINE } from './limitWords'
import { CONVERSE_LIMITS, messageLengthNote } from './authoring/converseClient'
import { IMPORT_MAX_CHARS } from './authoring/codePaste'

const ROOT = (() => {
  let dir = process.cwd()
  for (let i = 0; i < 6; i += 1) {
    if (fs.existsSync(path.join(dir, 'api', 'services', 'user_definitions.py'))) return dir
    dir = path.dirname(dir)
  }
  throw new Error(`limit words rail: could not find the repo root from ${process.cwd()}`)
})()
const serverNumber = (name) => {
  const src = fs.readFileSync(path.join(ROOT, 'api', 'services', 'user_definitions.py'), 'utf8')
  const m = new RegExp(`^${name}\\s*=\\s*(\\d+)\\s*$`, 'm').exec(src)
  if (!m) throw new Error(`${name} is no longer a plain number in user_definitions.py: this rail must be re-pointed`)
  return Number(m[1])
}

afterEach(() => { cleanup(); registry.clearUserDefinitions(); vi.restoreAllMocks() })

describe('the numbers are the server\'s (this PR changes none of them)', () => {
  it('saved indicators', () => { expect(MAX_SAVED_INDICATORS).toBe(serverNumber('MAX_DEFINITIONS_PER_USER')) })
  it('library listings', () => { expect(MAX_LIBRARY_LISTINGS).toBe(serverNumber('LISTINGS_PER_MEMBER_MAX')) })
  it('the five limits are what they were', () => {
    expect([MAX_SAVED_INDICATORS, MAX_LIBRARY_LISTINGS, CONVERSE_LIMITS.maxSnippets, CONVERSE_LIMITS.maxMessage, IMPORT_MAX_CHARS]).toEqual([50, 20, 6, 2000, 24000])
  })
})

describe('saved indicators: the count shows as the limit comes near', () => {
  it.each([[0], [1], [30], [MAX_SAVED_INDICATORS - SAVED_NOTE_WITHIN - 1]])('CONTROL: at %i saved nothing is said', (n) => { expect(savedCountNote(n)).toBe('') })
  it('near the limit it says how many, how much room is left, and what to do after', () => {
    expect(savedCountNote(45)).toBe('You have 45 of 50 saved indicators: room for 5 more. After that, delete one here to save another.')
    expect(savedCountNote(49)).toMatch(/49 of 50 saved indicators: room for 1 more\./)
  })
  it('at the limit it says so and what to do', () => {
    expect(savedCountNote(50)).toBe('You have 50 saved indicators, the most your plan keeps (50). Delete one here to save another.')
  })
  it.each([[null], [undefined], [NaN], [-1], ['50'], [49.5]])('CONTROL: a count that is not known (%s) says nothing, never "0 saved"', (n) => { expect(savedCountNote(n)).toBe('') })
  it('only stored indicators are counted: a preview on the chart is not one of the 50', () => {
    expect(savedIndicatorCount([{ id: 'u_0123456789ab' }, { id: 'u_studio-preview' }, { id: 'rsi' }, null, { id: 'u_ffffffffffff' }])).toBe(2)
    expect(savedIndicatorCount(null)).toBe(0)
  })
})

describe('what the UCT Agent rereads', () => {
  it.each([[0], [1], [CONVERSE_LIMITS.maxSnippets + 1], [MEMORY_MESSAGES]])('CONTROL: with %i messages everything is still read, so nothing is said', (n) => { expect(memoryNote(n)).toBe('') })
  it('past that, it says how many are reread and what to do about the rest', () => {
    expect(memoryNote(MEMORY_MESSAGES + 1)).toBe('This is a long conversation: the UCT Agent rereads your last 23 messages and the indicator as it stands now. If something you said before that still matters and is not in the indicator, say it again.')
  })
})

describe('message length', () => {
  it('over the limit, the count says by how much to shorten it', () => {
    expect(messageLengthNote('a'.repeat(2140))).toEqual({ over: true, text: '2,140 characters: the limit is 2,000. Shorten it by 140 to send it.' })
  })
  it('CONTROL: at the limit it is a count, not a refusal; well under it nothing shows', () => {
    expect(messageLengthNote('a'.repeat(2000)).over).toBe(false)
    expect(messageLengthNote('a'.repeat(900))).toBeNull()
  })
  it('a pasted script is counted against the paste limit, and told by how much it is over', () => {
    const script = (n) => `//@version=5\nindicator("X")\n${'plot(close)\n'.repeat(Math.ceil(n / 12))}`.slice(0, n)
    expect(messageLengthNote(script(3000))).toEqual({ over: false, text: '3,000 of 24,000 characters of pasted code' })
    expect(messageLengthNote(script(24500)).text).toBe('24,500 characters of pasted code: the limit for pasted code is 24,000. Shorten it by 500 to send it.')
  })
})

// ── the studio ──
function bars(n = 60) {
  const out = []
  const d = new Date('2025-01-01T00:00:00Z')
  for (let i = 0; i < n; i += 1) { out.push({ time: d.toISOString().slice(0, 10), open: 10, high: 11, low: 9, close: 10, volume: 1 }); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}
function studio() {
  const converse = vi.fn(async () => ({ ok: true, disposition: 'answer', turn: 'patch', notUnderstood: [], unavailable: [],
    envelope: { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'answer', ops: [] }, reply: 'It marks the day a stock closes above its 50-day average.' }))
  render(<IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={() => {}}
    converse={converse} engineChart={{ bars: bars(), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }} />)
  return converse
}
const type = (text) => fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: text } })
async function say(text) {
  type(text)
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
  await act(async () => {})
}

describe('the studio holds a message that is over the limit', () => {
  it('Send is off and Enter sends nothing; the count says why; shortening it turns Send back on', async () => {
    const converse = studio()
    type('a'.repeat(2140))
    const send = screen.getByTestId('create-indicator-send')
    expect(send.disabled).toBe(true)
    expect(screen.getByTestId('create-indicator-length').textContent).toBe('2,140 characters: the limit is 2,000. Shorten it by 140 to send it.')
    await act(async () => { fireEvent.keyDown(screen.getByTestId('create-indicator-input'), { key: 'Enter' }) })
    expect(converse).not.toHaveBeenCalled()
    // nothing typed is lost
    expect(screen.getByTestId('create-indicator-input').value).toHaveLength(2140)
    type('a'.repeat(2000))
    expect(send.disabled).toBe(false)
  })
  it('CONTROL: a message near the limit is counted and still sent', async () => {
    const converse = studio()
    type('a'.repeat(1900))
    expect(screen.getByTestId('create-indicator-length').textContent).toBe('1,900 of 2,000 characters')
    await act(async () => { fireEvent.keyDown(screen.getByTestId('create-indicator-input'), { key: 'Enter' }) })
    expect(converse).toHaveBeenCalledTimes(1)
  })
})

describe('the studio says what is reread once the conversation is longer than that', () => {
  it('⭐ what they asked before the recent turns is sent with the next message, and nothing tells them to repeat it', async () => {
    const converse = studio()
    for (const q of ['what does it mark', 'on which bars', 'why the 50-day']) await say(q)
    expect(screen.queryByTestId('create-indicator-memory-note')).toBeNull()      // 6 messages: all still read
    expect(converse.mock.calls[2][0].earlier).toBeUndefined()
    await say('and on weekly')
    await say('like the first one')
    expect(screen.queryByTestId('create-indicator-memory-note')).toBeNull()
    expect(converse.mock.calls[4][0].earlier).toEqual(['what does it mark'])
  })
})

// ── sharing and the save receipt (item 25) ──
const jsonRoute = (map) => vi.fn(async (url, opts = {}) => {
  const key = `${opts.method || 'GET'} ${url}`
  for (const [pattern, reply] of map) if (pattern.test(key)) return { ok: !(reply.status >= 400), status: reply.status || 200, json: async () => reply.body }
  return { ok: false, status: 404, json: async () => ({ detail: 'no route' }) }
})
const TOKEN = `sh_${'a'.repeat(32)}`

describe('the share window finishes the step', () => {
  const shared = () => { globalThis.fetch = jsonRoute([[/^GET .*\/share$/, { body: { token: TOKEN } }], [/^GET .*\/list$/, { body: { listed: false, requested: false, shared: true } }]]) }
  it('says what the person who opens the link gets, while the link is on', async () => {
    shared()
    render(<SharePanel defId="u_abc" noun="indicator" />)
    expect((await screen.findByTestId('share-recipient-sees')).textContent).toBe(RECIPIENT_SEES_SENTENCE)
  })
  it('CONTROL: with no link there is no recipient to describe', async () => {
    globalThis.fetch = jsonRoute([[/^GET .*\/share$/, { body: { token: null } }], [/^GET .*\/list$/, { body: { listed: false, requested: false, shared: false } }]])
    render(<SharePanel defId="u_abc" noun="indicator" />)
    await screen.findByText(/This indicator is private/i)
    expect(screen.queryByTestId('share-recipient-sees')).toBeNull()
  })
  it('Copy says the link was copied, in a line a screen reader hears; before the press it says nothing', async () => {
    shared()
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    render(<SharePanel defId="u_abc" noun="indicator" />)
    const line = await screen.findByTestId('share-link-copied')
    expect(line.getAttribute('role')).toBe('status')
    expect(line.textContent).toBe('')
    fireEvent.click(screen.getByRole('button', { name: /Copy/ }))
    await waitFor(() => expect(line.textContent).toBe(LINK_COPIED_LINE))
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining(TOKEN))
  })
  it('CONTROL: a copy the browser refused is not confirmed; the member is told to copy it by hand', async () => {
    shared()
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async () => { throw new Error('denied') }) } })
    render(<SharePanel defId="u_abc" noun="indicator" />)
    const line = await screen.findByTestId('share-link-copied')
    fireEvent.click(screen.getByRole('button', { name: /Copy/ }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/select the link and copy it/)
    expect(line.textContent).toBe('')
  })
  it('the library limit is said beside Publish, before it is met', async () => {
    shared()
    render(<SharePanel defId="u_abc" noun="indicator" />)
    expect((await screen.findByTestId('library-limit')).textContent).toBe(LISTING_LIMIT_LINE)
    expect(LISTING_LIMIT_LINE).toBe('You can have up to 20 indicators in the library at once.')
  })
  it('the version list names versions; it no longer prints a piece of each one\'s internal hash', async () => {
    globalThis.fetch = jsonRoute([
      [/^GET .*\/share$/, { body: { token: null } }], [/^GET .*\/list$/, { body: { listed: false, requested: false, shared: false } }],
      [/^GET .*\/history/, { body: { versions: [{ version: 1, ast_hash: 'sha256:aaaaaaaabbbb', definition: { meta: { name: 'First' } } }] } }],
    ])
    render(<SharePanel defId="u_abc" noun="indicator" />)
    fireEvent.click(await screen.findByRole('button', { name: /Show every saved version/i }))
    await screen.findByText('First')
    expect(document.body.textContent).not.toContain('aaaaaaaa')
  })
})

vi.mock('./EvidenceTab', () => ({ default: () => null }))

describe('the save receipt offers what comes next', () => {
  const receipt = (insight) => ({ status: 'complete', title: 'Indicator saved and added', items: [{ kind: 'definition', ok: true, text: 'Saved.' }], ...(insight ? { insight } : {}) })
  const ID = 'u_0123456789ab'
  it('says where the saved indicator is kept and goes there in one press', () => {
    const onOpenYours = vi.fn()
    const onDismiss = vi.fn()
    render(<SaveReceipt receipt={receipt({ defId: ID, defHash: null, column: null })} onDismiss={onDismiss} onOpenYours={onOpenYours} />)
    expect(screen.getByTestId('save-receipt-where').textContent).toBe(WHERE_IT_IS_LINE)
    fireEvent.click(screen.getByRole('button', { name: OPEN_YOURS_LABEL }))
    expect(onOpenYours).toHaveBeenCalledTimes(1)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
  it('Share opens the share window for THAT indicator, in the receipt; nothing is shared by opening it', async () => {
    globalThis.fetch = jsonRoute([[/^GET .*\/share$/, { body: { token: null } }], [/^GET .*\/list$/, { body: { listed: false, requested: false, shared: false } }]])
    render(<SaveReceipt receipt={receipt({ defId: ID, defHash: null, column: null })} onDismiss={() => {}} />)
    const share = screen.getByRole('button', { name: SHARE_LABEL })
    expect(share.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(share)
    await screen.findByText(/This indicator is private/i)
    expect(share.getAttribute('aria-expanded')).toBe('true')
    const asked = globalThis.fetch.mock.calls.map(([url, opts = {}]) => `${opts.method || 'GET'} ${url}`)
    expect(asked.every((c) => c.startsWith('GET ') && c.includes(ID))).toBe(true)
    // a receipt the member is using does not fade
    expect(screen.getByTestId('save-receipt').getAttribute('data-held')).toBe('true')
  })
  it('CONTROL: a receipt for a save that stored nothing offers neither; a host with no list to open offers Share only', () => {
    const { unmount } = render(<SaveReceipt receipt={receipt(null)} onDismiss={() => {}} onOpenYours={() => {}} />)
    expect(screen.queryByRole('button', { name: SHARE_LABEL })).toBeNull()
    expect(screen.queryByRole('button', { name: OPEN_YOURS_LABEL })).toBeNull()
    expect(screen.queryByTestId('save-receipt-where')).toBeNull()
    unmount()
    render(<SaveReceipt receipt={receipt({ defId: ID, defHash: null, column: null })} onDismiss={() => {}} />)
    expect(screen.getByRole('button', { name: SHARE_LABEL })).toBeTruthy()
    expect(screen.queryByRole('button', { name: OPEN_YOURS_LABEL })).toBeNull()
    expect(screen.queryByTestId('save-receipt-where')).toBeNull()
  })
})
