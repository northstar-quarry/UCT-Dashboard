// The report panel, read by axe in each state and each layout, plus the accessibility promises of spec B4 and G2:
// the dialog is named by its title, focus starts in the text box, Escape and Close return it to the opener, a status
// while sending and an alert on failure, the fold is a real disclosure, and nothing animates in a loop.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { expectNoAxeViolations } from '../../pages/journal-2-0/a11y/axeHarness'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import { setPlaceDetail } from '../../lib/places'
import { resetTrail } from '../../lib/reportTrail'
import ReportPanel from './ReportPanel'
import { resetDrafts } from './reportDraft'
import { narrow, restoreWindow, wide } from './testing/reportWindow'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CSS = fs.readFileSync(path.join(HERE, 'ReportPanel.module.css'), 'utf8')
const cssNoComments = CSS.replace(/\/\*[\s\S]*?\*\//g, '')

const sent = () => new Response(JSON.stringify({ id: 'r_1', public_no: 1042, kind: 'problem', status_word: 'Sent', created: 1 }), { status: 200 })
const box = () => screen.getByRole('textbox')
const write = (text) => fireEvent.change(box(), { target: { value: text } })

function Page({ kind = 'problem', overModal = false }) {
  const [open, setOpen] = useState(false)
  const [opener, setOpener] = useState(null)
  return (
    <main>
      <h1>Charts</h1>
      <button ref={setOpener} onClick={() => setOpen(true)}>Help</button>
      {open && <ReportPanel kind={kind} overModal={overModal} returnTo={opener} onClose={() => setOpen(false)} />}
    </main>
  )
}
const openPanel = (props) => {
  render(<Page {...props} />)
  const opener = screen.getByRole('button', { name: 'Help' })
  opener.focus()
  fireEvent.click(opener)
  return opener
}

beforeEach(() => {
  __resetSheetHistory()
  resetDrafts()
  resetTrail()
  wide()
  window.history.pushState({}, '', '/charts')
  setPlaceDetail({ path: '/charts', sym: 'NVDA', tf: 'D' })
  globalThis.fetch = vi.fn(async () => sent())
})
afterEach(() => {
  cleanup()
  setPlaceDetail(null)
  restoreWindow()
  window.history.pushState({}, '', '/')
  vi.restoreAllMocks()
})

const LAYOUTS = [
  ['the desktop card', () => wide(), {}],
  ['the bottom sheet', () => narrow(), {}],
  ['the docked pane', () => narrow({ dock: true }), {}],
  ['the modal over another dialog', () => wide(), { overModal: true }],
]

describe.each(LAYOUTS)('axe: %s', (_name, size, props) => {
  it('writing, with the fold closed and open', async () => {
    size()
    openPanel(props)
    expect(screen.getByRole('dialog', { name: 'Report a problem' })).toBeTruthy()
    await expectNoAxeViolations(document.body)
    fireEvent.click(screen.getByRole('button', { name: /^What we send/ }))
    expect(screen.getAllByRole('term').length).toBeGreaterThan(3)
    await expectNoAxeViolations(document.body)
  }, 30000)

  it('sending', async () => {
    size()
    let answer
    globalThis.fetch = vi.fn(() => new Promise((resolve) => { answer = resolve }))
    openPanel(props)
    write('A slow network')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Sending…' })
    await expectNoAxeViolations(document.body)
    await act(async () => { answer(sent()) })
  }, 30000)

  it('after a failure', async () => {
    size()
    globalThis.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    openPanel(props)
    write('It will not go')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('alert')
    await expectNoAxeViolations(document.body)
  }, 30000)

  it('the receipt', async () => {
    size()
    openPanel(props)
    write('The chart froze')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    await expectNoAxeViolations(document.body)
  }, 30000)
})

describe.each([['idea', 'Share an idea'], ['question', 'Ask a question']])('axe: the %s panel', (kind, title) => {
  it('writing', async () => {
    openPanel({ kind })
    expect(screen.getByRole('dialog', { name: title })).toBeTruthy()
    await expectNoAxeViolations(document.body)
  }, 30000)
})

describe.each(LAYOUTS)('names and focus: %s', (_name, size, props) => {
  it('the dialog is named by its visible title, which is a heading', () => {
    size()
    openPanel(props)
    const dialog = screen.getByRole('dialog', { name: 'Report a problem' })
    const title = document.getElementById(dialog.getAttribute('aria-labelledby'))
    expect(title.textContent).toBe('Report a problem')
    expect(screen.getByRole('heading', { name: 'Report a problem' })).toBeTruthy()
    expect(dialog.hasAttribute('aria-label')).toBe(false)
  })

  it('focus starts in the text box, which has a name', async () => {
    size()
    openPanel(props)
    await waitFor(() => expect(document.activeElement).toBe(box()))
    expect(box()).toHaveAccessibleName('Report a problem')
    // and stays there once the sheet's own open-time focus has run
    await act(() => new Promise((resolve) => requestAnimationFrame(() => resolve())))
    expect(document.activeElement).toBe(box())
  })

  it('⛔ Escape returns focus to the opener', () => {
    size()
    const opener = openPanel(props)
    expect(document.activeElement).toBe(box())
    fireEvent.keyDown(box(), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('⛔ Close returns focus to the opener', () => {
    size()
    const opener = openPanel(props)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('Done on the receipt returns focus to the opener too', async () => {
    size()
    const opener = openPanel(props)
    write('All sent')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })
})

describe('what a screen reader is told', () => {
  it('a status is there from the start, empty, and says "Sending…" while sending', async () => {
    let answer
    globalThis.fetch = vi.fn(() => new Promise((resolve) => { answer = resolve }))
    openPanel()
    const status = screen.getByRole('status')
    expect(status.textContent).toBe('')
    write('Say it')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(status.textContent).toBe('Sending…'))
    expect(screen.getByRole('status')).toBe(status)
    await act(async () => { answer(sent()) })
  })

  it('a failure is an alert, and the text box points at it', async () => {
    globalThis.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    openPanel()
    expect(screen.queryByRole('alert')).toBeNull()
    write('Say it')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    const alert = await screen.findByRole('alert')
    expect(box().getAttribute('aria-describedby')).toBe(alert.id)
    expect(screen.getByRole('status').textContent).toBe('')
  })

  it('the receipt\'s heading takes focus (it is read out), and it is not a Tab stop', async () => {
    openPanel()
    write('Say it')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    const heading = await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    await waitFor(() => expect(document.activeElement).toBe(heading))
    expect(heading.getAttribute('tabindex')).toBe('-1')
  })

  it('the fold is a real disclosure: a button that says whether it is open, and the region it controls', () => {
    openPanel()
    const toggle = screen.getByRole('button', { name: /^What we send/ })
    expect(toggle.tagName).toBe('BUTTON')
    expect(toggle.getAttribute('type')).toBe('button')
    const region = document.getElementById(toggle.getAttribute('aria-controls'))
    expect(region).not.toBeNull()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(region.hidden).toBe(true)
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(region.hidden).toBe(false)
    // label and value pairs, not a pile of divs
    expect(screen.getAllByRole('term').length).toBe(screen.getAllByRole('definition').length)
  })

  it('every control is a real button, link or text box (the keyboard reaches each one)', async () => {
    openPanel()
    const dialog = screen.getByRole('dialog')
    expect([...dialog.querySelectorAll('[onclick], [role="button"]:not(button)')]).toEqual([])
    expect([...dialog.querySelectorAll('button')].every((b) => b.getAttribute('type') === 'button')).toBe(true)
    expect([...dialog.querySelectorAll('[tabindex]')].filter((el) => Number(el.getAttribute('tabindex')) > 0)).toEqual([])
  })
})

describe('the stylesheet', () => {
  const rule = (selector) => {
    const at = cssNoComments.indexOf(`${selector} {`)
    return at === -1 ? '' : cssNoComments.slice(at, cssNoComments.indexOf('}', at))
  }
  const touchBlock = (() => {
    const at = cssNoComments.indexOf('@media (max-width: 1024px)')
    let depth = 0
    for (let i = cssNoComments.indexOf('{', at); i < cssNoComments.length; i += 1) {
      if (cssNoComments[i] === '{') depth += 1
      if (cssNoComments[i] === '}') { depth -= 1; if (depth === 0) return cssNoComments.slice(at, i + 1) }
    }
    return ''
  })()

  it('nothing animates in a loop', () => {
    expect(cssNoComments).not.toMatch(/infinite/)
    const animations = [...cssNoComments.matchAll(/animation:\s*([^;]+);/g)].map((m) => m[1].trim())
    expect(animations.length).toBeGreaterThan(0)
    for (const a of animations) expect(a === 'none' || /\s1$/.test(a), a).toBe(true)
  })

  it('reduced motion turns the entrance and the chevron\'s turn off', () => {
    const at = cssNoComments.indexOf('@media (prefers-reduced-motion: reduce)')
    expect(at).toBeGreaterThan(-1)
    const block = cssNoComments.slice(at, cssNoComments.indexOf('}\n}', at) + 3)
    expect(block).toMatch(/\.card\s*\{\s*animation:\s*none/)
    expect(block).toMatch(/\.foldChevron\s*\{\s*transition:\s*none/)
  })

  it('every control shows a focus ring to the keyboard', () => {
    for (const control of ['close', 'foldSummary', 'send', 'btn', 'btnBright', 'text']) {
      expect(cssNoComments, control).toMatch(new RegExp(`\\.${control}:focus-visible[^{]*\\{[^}]*outline:\\s*2px solid`))
    }
    // never the box-shadow token as an outline (styles/focusRingOutline.test.js), and never outline: none on a control
    expect(cssNoComments).not.toMatch(/outline:[^;]*var\(--focus-ring\)/)
    const silenced = [...cssNoComments.matchAll(/([^{}]+)\{[^}]*outline:\s*none/g)].map((m) => m[1].trim())
    expect(silenced).toEqual(['.receiptHeading:focus'])
  })

  it('at 1024 or narrower every control is at least the 44 px tap floor, and the text box is 16 px', () => {
    expect(touchBlock).toMatch(/\.send, \.btn, \.btnBright, \.foldSummary, \.close \{ min-height: var\(--tap-min\); \}/)
    expect(touchBlock).toMatch(/\.close \{ min-width: var\(--tap-min\); \}/)
    expect(touchBlock).toMatch(/\.text \{ font-size: 16px; \}/)
  })

  it('the phone sheet stays inside the visual viewport and above the keyboard', () => {
    expect(touchBlock).toMatch(/\.sheet\.sheet\.sheetBottom \{[^}]*max-height: min\(92dvh, var\(--vvh, 100dvh\)\);[^}]*margin-bottom: var\(--vv-inset, 0px\);/)
  })

  it('the card sits bottom right, 16 px in, as tall as its content and never taller than the window', () => {
    const card = rule('.card')
    expect(card).toMatch(/position: fixed;/)
    expect(card).toMatch(/right: 16px;/)
    expect(card).toMatch(/bottom: 16px;/)
    expect(card).toMatch(/max-height: calc\(100dvh - 32px\);/)
    expect(card).not.toMatch(/[^-]height:\s*100/)
    expect(card).toMatch(/z-index: var\(--z-drawer\);/)
  })

  it('long words wrap in everything a member or the page can put there', () => {
    for (const cls of ['title, .sheetTitle', 'context', 'text', 'rowValue', 'problem', 'receiptHeading', 'quietWords']) {
      expect(rule(`.${cls}`), cls).toMatch(/overflow-wrap: anywhere;/)
    }
  })

  it('only the two breakpoints the app has', () => {
    const widths = [...cssNoComments.matchAll(/\((?:max|min)-width:\s*(\d+)px\)/g)].map((m) => Number(m[1]))
    expect(widths.length).toBeGreaterThan(0)
    expect(widths.every((w) => w === 640 || w === 1024)).toBe(true)
  })

  it('graphite only: no gold in the panel (nothing in it is current or chosen)', () => {
    expect(cssNoComments).not.toMatch(/--ut-gold|--accent\b|--focus-ring/)
  })
})
