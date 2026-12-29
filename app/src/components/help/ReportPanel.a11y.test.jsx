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
import { setReplyTime } from './replyTime'
import { narrow, restoreWindow, wide } from './testing/reportWindow'

const HERE = path.dirname(fileURLToPath(import.meta.url))
// A Windows checkout hands this file over with CRLF endings; the rules below are written against LF.
const CSS = fs.readFileSync(path.join(HERE, 'ReportPanel.module.css'), 'utf8').replace(/\r\n/g, '\n')
const cssNoComments = CSS.replace(/\/\*[\s\S]*?\*\//g, '')
const TOKENS = fs.readFileSync(path.join(HERE, '..', '..', 'styles', 'tokens.css'), 'utf8')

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
  setReplyTime(null)       // nothing asks how long a reply takes: a held fetch here holds the report alone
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

describe.each([
  ['idea', 'Share an idea', 'What would make this better?'],
  ['question', 'Ask a question', 'What do you want to know?'],
])('axe: the %s panel', (kind, title, ask) => {
  it('writing', async () => {
    openPanel({ kind })
    expect(screen.getByRole('dialog', { name: title })).toBeTruthy()
    expect(box()).toHaveAccessibleName(ask)
    await expectNoAxeViolations(document.body)
  }, 30000)
})

describe.each(LAYOUTS)('axe, the fix round: %s', (_name, size, props) => {
  it('Send pressed with too little written', async () => {
    size()
    openPanel(props)
    write('ab')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(screen.getByRole('alert').textContent).toBe('Write a few words first.')
    await expectNoAxeViolations(document.body)
    // and with the line's room kept, hidden, once the words are there
    write('abc')
    expect(screen.queryByRole('alert')).toBeNull()
    await expectNoAxeViolations(document.body)
  }, 30000)

  it('a receipt that came while the panel was closed, shown on the next open', async () => {
    size()
    let answer
    globalThis.fetch = vi.fn(() => new Promise((resolve) => { answer = resolve }))
    openPanel(props)
    write('Sent while I was away')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Sending…' })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(async () => { answer(sent()); await Promise.resolve(); await Promise.resolve() })
    fireEvent.click(screen.getByRole('button', { name: 'Help' }))
    const heading = await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    await waitFor(() => expect(document.activeElement).toBe(heading))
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
    // named by the question it asks: the dialog around it already says "Report a problem"
    expect(box()).toHaveAccessibleName('What went wrong?')
    expect(box().hasAttribute('aria-labelledby')).toBe(false)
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
    // the panel's own line (Release 3: the picture row and the offline line have quiet ones of their own)
    const status = document.querySelector('[data-report-status]')
    expect(status.getAttribute('role')).toBe('status')
    expect(screen.getAllByRole('status').map((s) => s.textContent).join('')).toBe('')
    write('Say it')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(status.textContent).toBe('Sending…'))
    expect(document.querySelector('[data-report-status]')).toBe(status)
    expect(screen.getAllByRole('status').map((s) => s.textContent).filter(Boolean)).toEqual(['Sending…'])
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
    expect(screen.getAllByRole('status').map((s) => s.textContent).join('')).toBe('')
  })

  it('the receipt\'s heading takes focus (it is read out), and it is not a Tab stop', async () => {
    openPanel()
    write('Say it')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    const heading = await screen.findByRole('heading', { name: 'Sent. Report 1042.' })
    await waitFor(() => expect(document.activeElement).toBe(heading))
    expect(heading.getAttribute('tabindex')).toBe('-1')
  })

  it('Send says it is off with aria-disabled and stays a Tab stop: never the `disabled` attribute', async () => {
    let answer
    globalThis.fetch = vi.fn(() => new Promise((resolve) => { answer = resolve }))
    openPanel()
    const send = screen.getByRole('button', { name: 'Send' })
    expect(send.getAttribute('aria-disabled')).toBe('true')
    expect(send.disabled).toBe(false)
    expect(send.tabIndex).toBe(0)
    write('Say it')
    expect(send.hasAttribute('aria-disabled')).toBe(false)
    fireEvent.click(send)
    const busy = await screen.findByRole('button', { name: 'Sending…' })
    expect(busy.getAttribute('aria-disabled')).toBe('true')
    expect(busy.disabled).toBe(false)
    await act(async () => { answer(sent()) })
  })

  it('"Write a few words first." is an alert the text box points at, like a failed send', () => {
    openPanel()
    write('ab')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe('Write a few words first.')
    expect(box().getAttribute('aria-describedby')).toBe(alert.id)
    expect(document.activeElement).toBe(box())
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

  /** The block of an at-rule, braces balanced. */
  const blockOf = (head) => {
    const from = cssNoComments.indexOf(head)
    if (from === -1) return ''
    let depth = 0
    for (let i = cssNoComments.indexOf('{', from); i < cssNoComments.length; i += 1) {
      if (cssNoComments[i] === '{') depth += 1
      if (cssNoComments[i] === '}') { depth -= 1; if (depth === 0) return cssNoComments.slice(from, i + 1) }
    }
    return ''
  }
  const token = (name) => {
    const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(TOKENS)
    if (!m) throw new Error(`ReportPanel.a11y: tokens.css has no hex --${name}`)
    return m[1]
  }
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  const luminance = (c) => {
    const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const contrast = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (hi + 0.05) / (lo + 0.05)
  }
  /** color-mix(in srgb, a P%, b): each channel of the gamma-encoded colours, weighted. */
  const mix = (a, pct, b) => a.map((v, i) => Math.round((v * pct + b[i] * (100 - pct)) / 100))

  describe('⛔ the edge of the text box can be seen: at least 3:1 (WCAG 1.4.11)', () => {
    const panel = rgb(token('signature-panel'))
    const well = rgb(token('signature-well'))
    const faint = rgb(token('signature-faint'))

    it('CONTROL: the arithmetic (white on black is 21:1, a colour on itself 1:1), and the old edge fails', () => {
      expect(contrast([255, 255, 255], [0, 0, 0])).toBeCloseTo(21, 5)
      expect(contrast(panel, panel)).toBe(1)
      expect(mix([200, 100, 0], 50, [0, 100, 200])).toEqual([100, 100, 100])
      // --signature-outline, the edge the box had: under 2:1 on the panel
      expect(contrast(rgb(token('signature-outline')), panel)).toBeLessThan(2)
    })

    it('the box is drawn on the well, inside the panel, with a 1 px edge of its own', () => {
      expect(rule('.text')).toMatch(/background: var\(--signature-well\);/)
      expect(rule('.text')).toMatch(/border: 1px solid var\(--signature-faint\);/)
      expect(rule('.card')).toMatch(/background: var\(--signature-panel\);/)
    })

    it('the mixed edge is 3:1 or more against the panel around it and the well inside it', () => {
      const m = /\.text \{ border-color: color-mix\(in srgb, var\(--signature-faint\) (\d+)%, var\(--signature-panel\)\); \}/.exec(cssNoComments)
      expect(m, 'the text box edge is no longer a mix of --signature-faint into --signature-panel').not.toBeNull()
      const edge = mix(faint, Number(m[1]), panel)
      expect(contrast(edge, panel)).toBeGreaterThanOrEqual(3)
      expect(contrast(edge, well)).toBeGreaterThanOrEqual(3)
      // and it is still a quiet edge, not a bright one: under 4:1
      expect(contrast(edge, panel)).toBeLessThan(4)
    })

    it('an engine with no color-mix() draws the unmixed grey, which passes too', () => {
      expect(cssNoComments).toMatch(/@supports \(color: color-mix\(in srgb, red, blue\)\) \{\s*\.text \{ border-color: color-mix/)
      expect(contrast(faint, panel)).toBeGreaterThanOrEqual(3)
      expect(contrast(faint, well)).toBeGreaterThanOrEqual(3)
    })

    it('the graphite is fixed: one value of each token, whatever the app theme', () => {
      for (const name of ['signature-panel', 'signature-well', 'signature-faint']) {
        expect(TOKENS.match(new RegExp(`--${name}:`, 'g')), name).toHaveLength(1)
      }
    })

    it('the keyboard focus ring is still there, outside the edge', () => {
      expect(cssNoComments).toMatch(/\.text:focus-visible \{ outline: 2px solid var\(--pick-ring, rgba\(248, 247, 243, 0\.45\)\); outline-offset: 1px; \}/)
    })
  })

  describe('"What we send" opens away from the edge the panel is anchored to', () => {
    it('drawn the other way round where it opens up; the document order is never changed', () => {
      expect(cssNoComments).toMatch(/^\.fold \{ display: flex; flex-direction: column; min-width: 0; \}/m)
      expect(cssNoComments).toMatch(/\.fold\[data-opens="up"\] \{ flex-direction: column-reverse; \}/)
      expect(cssNoComments).toMatch(/\.fold\[data-opens="up"\] \.foldInner \{ flex-direction: column-reverse; \}/)
      // CSS order only: no `order`, which axe and a screen reader would read as a moved control
      expect(cssNoComments).not.toMatch(/[\s;{]order:\s*-?\d/)
    })

    it('the chevron points the way the rows open', () => {
      expect(cssNoComments).toMatch(/\.fold\[data-open\] \.foldChevron \{ transform: rotate\(90deg\); \}/)
      expect(cssNoComments).toMatch(/\.fold\[data-opens="up"\]\[data-open\] \.foldChevron \{ transform: rotate\(-90deg\); \}/)
    })

    it('the corners follow: the row and its rows read as one card either way', () => {
      expect(cssNoComments).toMatch(/\.fold\[data-opens="up"\]\[data-open\] \.foldSummary \{ border-radius: 0 0 9px 9px; \}/)
      expect(cssNoComments).toMatch(/\.fold\[data-opens="up"\] \.rows \{ border-radius: 9px 9px 0 0; \}/)
    })

    it('opening takes 160 ms with an ease, once; a closed region takes no room', () => {
      expect(rule('.foldRegion')).toMatch(/animation: foldOpen 160ms ease 1;/)
      expect(cssNoComments).toMatch(/@keyframes foldOpen \{ from \{ grid-template-rows: 0fr; opacity: 0; \} to \{ grid-template-rows: 1fr; opacity: 1; \} \}/)
      expect(cssNoComments).toMatch(/\.foldRegion\[hidden\] \{ display: none; \}/)
      expect(rule('.foldInner')).toMatch(/min-height: 0;/)
      expect(rule('.foldInner')).toMatch(/overflow: hidden;/)
    })

    it('reduced motion: it opens at once', () => {
      expect(blockOf('@media (prefers-reduced-motion: reduce)')).toMatch(/\.foldRegion \{ animation: none; \}/)
    })

    it('the one-line summary is never cut inside a word: it wraps, with no ellipsis and no nowrap', () => {
      const list = rule('.foldList')
      expect(list).toMatch(/min-width: 0;/)
      expect(list).not.toMatch(/text-overflow|white-space:\s*nowrap|overflow:\s*hidden/)
      expect(rule('.foldSummary')).toMatch(/min-height: 40px;/)
      expect(rule('.foldSummary')).not.toMatch(/[^-]height: 40px;/)
    })
  })

  it('the card shows a thin scrollbar when its content scrolls, and one appearing re-wraps nothing', () => {
    const scroll = rule('.scroll')
    expect(scroll).toMatch(/overflow-y: auto;/)
    expect(scroll).toMatch(/overflow-x: hidden;/)
    expect(scroll).toMatch(/scrollbar-width: thin;/)
    expect(scroll).not.toMatch(/scrollbar-width: none/)
    expect(cssNoComments).not.toMatch(/::-webkit-scrollbar\s*\{\s*display:\s*none/)
    // the lines keep the card's own inner width whether or not a scrollbar takes room beside them
    expect(rule('.card')).toMatch(/--report-w: 400px;\s*width: var\(--report-w\);/)
    // (two classes on purpose: the rule must win over the text box's own `width: 100%`, which would follow the
    // narrower content box and re-wrap the member's words as the scrollbar appears)
    // (the picture row and the recording row stand in one place, `.attach`, which is what the scroller holds)
    expect(cssNoComments).toMatch(/\.scroll > \.text, \.scroll > \.fold, \.scroll > \.attach \{ flex: none; box-sizing: border-box; width: calc\(var\(--report-w\) - 42px\); \}/)
    expect(rule('.text')).toMatch(/width: 100%;/)
    // what scrolls up under the head fades over the scroller's own (empty) top padding, and no further
    expect(scroll).toMatch(/padding: 14px 20px 2px;/)
    expect(scroll).toMatch(/[^-]mask-image: linear-gradient\(to bottom, transparent 0, #000 8px\);/)
  })

  it('a touch screen wider than 1024 still gets finger-high controls on the card, and the width rule keeps the last word', () => {
    const coarse = blockOf('@media (pointer: coarse)')
    expect(coarse).toMatch(/\.send, \.btn, \.btnBright, \.foldSummary, \.close \{ min-height: var\(--tap-min\); \}/)
    expect(coarse).toMatch(/\.close \{ min-width: var\(--tap-min\); \}/)
    expect(cssNoComments.indexOf('@media (pointer: coarse)')).toBeLessThan(cssNoComments.indexOf('@media (max-width: 1024px)'))
    // the buttons are 38 px by `height` on a desktop: a floor only works if `min-height` can win
    expect(rule('.send, .btn, .btnBright')).toMatch(/[^-]height: 38px;/)
  })

  it('Send off: dim, by aria-disabled; the stylesheet has no :disabled left to disagree', () => {
    expect(cssNoComments).toMatch(/\.send\[aria-disabled="true"\] \{ opacity: 0\.45; cursor: default; \}/)
    expect(cssNoComments).toMatch(/\.send:hover:not\(\[aria-disabled="true"\]\)/)
    expect(cssNoComments).not.toMatch(/:disabled/)
  })

  it('the words shown back on the receipt: at most four lines, the cut marked by the engine with an ellipsis', () => {
    const words = rule('.quietWords')
    expect(words).toMatch(/display: -webkit-box;/)
    expect(words).toMatch(/-webkit-box-orient: vertical;/)
    expect(words).toMatch(/-webkit-line-clamp: 4;/)
    expect(words).toMatch(/[^-]line-clamp: 4;/)
    expect(words).toMatch(/overflow: hidden;/)
    expect(words).toMatch(/overflow-wrap: anywhere;/)
    expect(words).toMatch(/white-space: pre-wrap;/)
  })

  it('"Write a few words first." keeps its room when it has nothing more to say', () => {
    expect(cssNoComments).toMatch(/\.problem\[data-spent\] \{ visibility: hidden; \}/)
  })

  it('nothing animates in a loop', () => {
    expect(cssNoComments).not.toMatch(/infinite/)
    const animations = [...cssNoComments.matchAll(/animation:\s*([^;]+);/g)].map((m) => m[1].trim())
    expect(animations.length).toBeGreaterThan(0)
    for (const a of animations) expect(a === 'none' || /\s1$/.test(a), a).toBe(true)
  })

  it('the receipt arrives once, its mark a touch after it, and never for a member who asked for less motion', () => {
    expect(rule('.receipt')).toMatch(/animation: receiptIn 180ms var\(--ease-out\) 1;/)
    expect(rule('.sentMark')).toMatch(/animation: markIn 260ms var\(--ease-out\) 1;/)
    expect(blockOf('@media (prefers-reduced-motion: reduce)')).toMatch(/\.receipt, \.sentMark \{ animation: none; \}/)
  })

  it('the receipt\'s two ways on sit at its foot, where Send was: room left over goes above them', () => {
    expect(rule('.receipt')).toMatch(/display: flex; flex-direction: column;/)
    expect(rule('.receiptActions')).toMatch(/margin-top: auto; padding-top: 16px;/)
  })

  it('a press is answered: every button has a pressed look, and its change of shade is off with reduced motion', () => {
    expect(cssNoComments).toMatch(/\.send:active:not\(\[aria-disabled="true"\]\), \.btnBright:active:not\(\[aria-disabled="true"\]\) \{/)
    expect(cssNoComments).toMatch(/\.btn:active:not\(\[aria-disabled="true"\]\) \{ background: var\(--signature-sel\);/)
    for (const control of ['close', 'back']) expect(cssNoComments, control).toMatch(new RegExp(`\\.${control}:active \\{`))
    // a button that is off (aria-disabled, never `disabled`) shows no press
    expect(cssNoComments).not.toMatch(/\.(send|btn|btnBright):active \{/)
    expect(blockOf('@media (prefers-reduced-motion: reduce)')).toMatch(/\.send, \.btn, \.btnBright, \.close \{ transition: none; \}/)
    expect(cssNoComments).toMatch(/\.back, \.kind \{ transition: none; \}/)
  })

  it('reduced motion turns the entrance and the chevron\'s turn off', () => {
    const at = cssNoComments.indexOf('@media (prefers-reduced-motion: reduce)')
    expect(at).toBeGreaterThan(-1)
    const block = cssNoComments.slice(at, cssNoComments.indexOf('}\n}', at) + 3)
    expect(block).toMatch(/\.card\s*\{\s*animation:\s*none/)
    expect(block).toMatch(/\.foldRegion\s*\{\s*animation:\s*none/)
    expect(block).toMatch(/\.foldChevron\s*\{\s*transition:\s*none/)
  })

  it('every control shows a focus ring to the keyboard', () => {
    for (const control of ['close', 'foldSummary', 'send', 'btn', 'btnBright', 'text']) {
      expect(cssNoComments, control).toMatch(new RegExp(`\\.${control}:focus-visible[^{]*\\{[^}]*outline:\\s*2px solid`))
    }
    // never the box-shadow token as an outline (styles/focusRingOutline.test.js), and never outline: none on a control
    expect(cssNoComments).not.toMatch(/outline:[^;]*var\(--focus-ring\)/)
    const silenced = [...cssNoComments.matchAll(/([^{}]+)\{[^}]*outline:\s*none/g)].map((m) => m[1].trim())
    // the three things the panel focuses that are not controls: the card itself (a press on its padding), the
    // receipt's heading (so it is read out), and the place a page of the panel loads into
    expect(silenced).toEqual(['.card:focus', '.receiptHeading:focus', '.pageWait:focus'])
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

  it('Release 3: what marks the panel inside a sheet has no box, and a quiet line takes room only while it says something', () => {
    // the wrapper is there for the picture's code to find (ReportFrame.jsx); the Sheet lays the panel out as before
    expect(rule('.skip')).toMatch(/display: contents;/)
    expect(rule('.offline:empty')).toMatch(/display: none;/)
    expect(rule('.pictureLine:empty')).toMatch(/display: none;/)
    expect(rule('.offline')).toMatch(/overflow-wrap: anywhere;/)
    // "Edit" dims while a try is on its way, and stays where it is
    expect(rule('.sendRow > .btn[aria-disabled="true"]')).toMatch(/opacity: 0\.45;/)
    expect(touchBlock).toMatch(/\.offline, \.pictureLine \{ font-size: 13\.5px; \}|\.never, \.offline, \.pictureLine \{ font-size: 13\.5px; \}/)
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
