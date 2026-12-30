import { describe, it, expect, vi, beforeEach } from 'vitest'
import { isStillBlank, removeIfLeftBlank } from './NotebookPlusLeftBlank'

// "+ New" and "Quick note" make the note before it opens. One that nothing was put in goes to the Trash again when it
// is left; any doubt keeps it.
const MADE = { id: 'n9', title: '', updatedAt: '2026-11-10T12:00:00Z' }
const BLANK = { ...MADE, bodyPlain: '', ticker: null, tags: [], propertiesJson: {}, isFavorite: false, locked: false }

describe('isStillBlank', () => {
  it('is true for the empty note as it was made', () => {
    expect(isStillBlank(BLANK, MADE)).toBe(true)
    expect(isStillBlank({ ...BLANK, title: '  ', bodyPlain: '\n', tags: undefined, propertiesJson: null }, MADE)).toBe(true)
  })

  it.each([
    ['a title', { title: 'NVDA' }],
    ['a word', { bodyPlain: 'x' }],
    ['a ticker', { ticker: 'NVDA' }],
    ['a picture on top', { heroImageUrl: '/p.png' }],
    ['a tag', { tags: ['plan'] }],
    ['a property', { propertiesJson: { 'builtin:note_kind': 'thesis' } }],
    ['a star', { isFavorite: true }],
    ['a lock', { locked: true }],
    ['a day', { dailyDate: '2026-11-10' }],
    ['any write since it was made', { updatedAt: '2026-11-10T12:00:01Z' }],
  ])('is false with %s', (_, change) => {
    expect(isStillBlank({ ...BLANK, ...change }, MADE)).toBe(false)
  })

  it('is false when either copy is missing or the made one has no time', () => {
    expect(isStillBlank(null, MADE)).toBe(false)
    expect(isStillBlank(BLANK, null)).toBe(false)
    expect(isStillBlank({ ...BLANK, updatedAt: undefined }, { id: 'n9' })).toBe(false)
  })
})

describe('removeIfLeftBlank', () => {
  let note
  let answers
  const clean = async () => ({ unsent: new Set(), unchecked: new Set() })
  const away = () => false
  const sent = () => global.fetch.mock.calls.map(([u, o]) => `${o?.method || 'GET'} ${u}`)
  beforeEach(() => {
    note = BLANK
    answers = {}
    global.fetch = vi.fn(async (_, opts = {}) => answers[opts.method || 'GET'] || { ok: true, json: async () => ({ note }) })
  })

  it('moves the untouched note to the Trash, after asking the server for its copy', async () => {
    await expect(removeIfLeftBlank(MADE, { check: clean, isOnScreen: away })).resolves.toBe('gone')
    expect(sent()).toEqual(['GET /api/j2/notes/n9', 'DELETE /api/j2/notes/n9'])
  })

  it('and nothing is saved into it any more; another note stays the last one', async () => {
    const last = (id) => localStorage.setItem('uct.jw.lastNote', JSON.stringify({ id, ts: Date.now() }))
    last('n9')
    await removeIfLeftBlank(MADE, { check: clean, isOnScreen: away })
    expect(localStorage.getItem('uct.jw.lastNote')).toBeNull()
    last('n2')
    await removeIfLeftBlank(MADE, { check: clean, isOnScreen: away })
    expect(JSON.parse(localStorage.getItem('uct.jw.lastNote')).id).toBe('n2')
    localStorage.removeItem('uct.jw.lastNote')
  })

  it('keeps a note the server has words of', async () => {
    note = { ...BLANK, bodyPlain: 'Watch the open' }
    await expect(removeIfLeftBlank(MADE, { check: clean, isOnScreen: away })).resolves.toBe('kept')
    expect(sent()).toEqual(['GET /api/j2/notes/n9'])
  })

  it.each([['unsent'], ['unchecked']])('keeps a note with %s work on this device, and asks the server nothing', async (key) => {
    const check = async (ids) => ({ unsent: new Set(), unchecked: new Set(), [key]: new Set(ids) })
    await expect(removeIfLeftBlank(MADE, { check, isOnScreen: away })).resolves.toBe('kept')
    expect(sent()).toEqual([])
  })

  it('says "open", and removes nothing, while the address still names the note', async () => {
    await expect(removeIfLeftBlank(MADE, { check: clean, isOnScreen: (id) => id === 'n9' })).resolves.toBe('open')
    expect(sent()).toEqual(['GET /api/j2/notes/n9'])
  })

  it.each([['the main note', '?note=n9'], ['the side note', '?note=n1&side=n9']])('reads the address itself: %s', async (_, search) => {
    window.history.replaceState(null, '', `/journal/notebook${search}`)
    try {
      await expect(removeIfLeftBlank(MADE, { check: clean })).resolves.toBe('open')
      window.history.replaceState(null, '', '/journal/notebook?note=n1')
      await expect(removeIfLeftBlank(MADE, { check: clean })).resolves.toBe('gone')
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })

  it('keeps the note, and never throws, when the server or the device cannot be asked', async () => {
    answers = { GET: { ok: false, status: 502 } }
    await expect(removeIfLeftBlank(MADE, { check: clean, isOnScreen: away })).resolves.toBe('kept')
    answers = { DELETE: { ok: false, status: 500 } }
    await expect(removeIfLeftBlank(MADE, { check: clean, isOnScreen: away })).resolves.toBe('kept')
    global.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    await expect(removeIfLeftBlank(MADE, { check: clean, isOnScreen: away })).resolves.toBe('kept')
    await expect(removeIfLeftBlank(MADE, { check: async () => { throw new Error('no store') } })).resolves.toBe('kept')
  })
})
