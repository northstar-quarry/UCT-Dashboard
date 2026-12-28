import { render, waitFor, act, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { MQ } from '../../../../styles/breakpoints'
import FloatingOrb from '../../../../components/voice/FloatingOrb'
import { VoiceProvider } from '../../../../context/VoiceContext'
import { registerFirstRunSlot, isFirstRunStageHeld } from '../../../../components/firstRun/firstRunStage'

// Wave 10 lane D3P round 2 -- OWNER-DELEGATED RULING (a): on a PHONE (<= 640 px, MQ.phone), while the note EDITOR is open,
// the "Meet Compass" coach card (FloatingOrb, portaled into Layout's first-run slot) WAITS. It stays PENDING and shows on the
// next surface that is not the editor: at 390x844 on a first visit it pushed the first body line below the fold.
//
// What this file holds, through the REAL editor, the REAL orb and the REAL mic:
//   1. phone: while the editor is open the card does not show; the persisted first-run state is byte-identical before and
//      after the visit; once the editor closes the card is back in the slot, still pending;
//   2. above 640 px the card is unchanged (it shows IN the editor);
//   3. the mic itself stays in the phone toolbar (the earlier ruling), and says nothing about itself.
// The authority is unchanged: FloatingOrb's `coachmarkOn` already waits while the first-run stage is held (the Notebook
// tour's mechanism).

const P = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })
const NOTE = {
  id: 'n1', title: 'Main note', subtitle: '', folderId: null, ticker: null,
  tags: [], heroImageUrl: null, updatedAt: '2026-01-01T00:00:00Z', isFavorite: false,
  bodyJson: { type: 'doc', content: [P('Start.')] },
}
vi.mock('../../hooks/useJ2Notes', () => ({
  useJ2Note: () => ({ note: NOTE, isLoading: false, update: vi.fn(), refresh: vi.fn() }),
  recordNoteOpened: vi.fn(),
  setNoteFavorite: vi.fn(),
}))
// Paid, so the editor mounts its mic. Only `useAuth` is replaced: the real `useIsPaid` reads
// the context directly and, with no AuthProvider mounted, answers paid.
vi.mock('../../../../context/AuthContext', async (importOriginal) => ({
  ...(await importOriginal()),
  useAuth: () => ({ user: { id: 'u1' }, isPaid: true }),
}))
vi.mock('../../hooks/useJ2NoteFolders', () => ({ default: () => ({ folders: [] }) }))
vi.mock('../../../../hooks/useRealtimeSession', () => ({
  default: () => ({ connect: vi.fn(), disconnect: vi.fn(), isConnected: false }),
}))
vi.mock('../../../../hooks/useHideOnScroll', () => ({ default: () => false }))

Range.prototype.getClientRects = () => []
Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })

const COACH_KEY = 'voice.orb.coachmarkSeen'
/** Every persisted first-run flag, as one string. Byte-compared before and after a visit. */
const firstRunState = () => JSON.stringify(
  Object.keys(localStorage).sort()
    .filter((k) => /seen|dismiss|coach|hint|tour|onboard|first.?run/i.test(k))
    .map((k) => [k, localStorage.getItem(k)]),
)

/** A viewport of `width` px: each (max-width)/(min-width) clause is evaluated, nothing else matches. */
function setViewport(width) {
  window.matchMedia = vi.fn((query) => {
    const clauses = [...String(query).matchAll(/\((max|min)-width:\s*(\d+)px\)/g)]
    const matches = clauses.length > 0 && clauses.every(([, kind, n]) => (kind === 'max' ? width <= Number(n) : width >= Number(n)))
    return {
      matches, media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {},
      addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    }
  })
}

let slot
let originalMatchMedia
let originalSR
beforeEach(() => {
  localStorage.clear()
  originalMatchMedia = window.matchMedia
  originalSR = window.SpeechRecognition
  // a browser that can dictate, so the mic is real
  window.SpeechRecognition = class { start() {} stop() {} abort() {} }
  global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
  slot = document.createElement('div')
  slot.setAttribute('data-first-run-slot', '')
  document.body.appendChild(slot)
  act(() => { registerFirstRunSlot(slot) })
})
afterEach(() => {
  act(() => { registerFirstRunSlot(null) })
  window.matchMedia = originalMatchMedia
  window.SpeechRecognition = originalSR
  vi.clearAllMocks()
  document.body.innerHTML = ''
})

const card = () => slot.querySelector('[data-orb-coachmark]')

// The card waits on every page of the Journal by its route (FloatingOrb.coachmark.test.jsx). This file is about the
// EDITOR's hold on the stage, so the orb lives on a page outside the Journal here: the card's wait below can only come
// from the editor.
function mountOrb() {
  const div = document.createElement('div')
  document.body.appendChild(div)
  return render(
    <MemoryRouter initialEntries={['/uct-20']}><VoiceProvider><FloatingOrb /></VoiceProvider></MemoryRouter>,
    { container: div },
  )
}

async function mountEditor() {
  const NoteEditorPage = (await import('./NoteEditorPage')).default
  const div = document.createElement('div')
  document.body.appendChild(div)
  const view = render(
    <MemoryRouter><NoteEditorPage noteId="n1" onBack={vi.fn()} showBack /></MemoryRouter>,
    { container: div },
  )
  await waitFor(() => {
    if (!div.querySelector('.ProseMirror')?.editor) throw new Error('editor not mounted')
  })
  const toolbar = within(div).getByRole('toolbar', { name: 'Editor toolbar' })
  // the lazy mic arrives in its own Suspense boundary
  await within(toolbar).findByRole('button', { name: /voice input/i })
  return { ...view, toolbar }
}

describe('on a phone the editor DEFERS the first-run card -- never dismisses it', () => {
  it('390 px: it does not show while the editor is open, nothing is marked seen, and it shows on the next surface', async () => {
    setViewport(390)
    mountOrb()
    // CONTROL: the card is pending and would show -- before the editor opens it is in the slot
    expect(card(), 'the card is pending before the editor opens').not.toBeNull()
    const before = firstRunState()
    expect(localStorage.getItem(COACH_KEY)).toBeNull()

    const editor = await mountEditor()
    expect(isFirstRunStageHeld(), 'the phone editor holds the first-run stage').toBe(true)
    await waitFor(() => expect(card(), 'the card waits while the editor is open').toBeNull())
    // the mic stays (the earlier ruling)
    expect(within(editor.toolbar).getByRole('button', { name: /voice input/i })).toBeTruthy()

    // ⛔ the persisted first-run state is byte-identical: waiting is never "seen"
    expect(firstRunState()).toBe(before)

    editor.unmount()
    expect(isFirstRunStageHeld(), 'closing the editor releases the stage').toBe(false)
    await waitFor(() => expect(card(), 'the card shows on the next surface').not.toBeNull())
    expect(firstRunState()).toBe(before)
    expect(localStorage.getItem(COACH_KEY)).toBeNull()
  }, 60000)
})

describe('above 640 px the coach card is unchanged', () => {
  for (const width of [1200, 641]) {
    it(`${width} px: the card shows in the editor`, async () => {
      setViewport(width)
      mountOrb()
      const editor = await mountEditor()
      expect(isFirstRunStageHeld(), 'above a phone the editor holds nothing').toBe(false)
      expect(card(), 'the coach card still shows with the editor open').not.toBeNull()
      expect(within(editor.toolbar).getByRole('button', { name: /voice input/i })).toBeTruthy()
      editor.unmount()
    }, 60000)
  }
})
