// Gold marks what is current or chosen, never a hover and never a button (docs/uct-signature-style.md 2b).
// Every stylesheet of the Journal is read, so a new window cannot bring the old look back.
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { render } from '@testing-library/react'
import UIcon from '../../components/ui/UIcon'

const ROOT = resolve(globalThis.process.cwd(), 'src/pages/journal-2-0')
const GOLD = /var\(--(?:ut-gold|accent|color-accent)\b|#dcbb5e|#c9a84c|rgba\((?:220,\s*187,\s*94|201,\s*168,\s*76)/i
// "you are here": the open tab, the current day, a ticked row, a divider being dragged, the highlighted row of a menu
const CHOSEN = /Active|Current|chipOn|:checked|dragging|aria-(?:pressed|selected|current)/
const BUTTON = /\.(?:[A-Za-z]*(?:primary|Primary|Btn|Fab|cta)[A-Za-z]*|fab|go|cta)(?![\w-])/
const FILL = /(?:^|[;\s])(?:background(?:-color)?|border(?:-color)?)\s*:\s*([^;]*)/g

// The only things that may be FILLED with gold: a found word, a warning or notice, where a dragged thing will land,
// a resize handle, and the branded cards made for sharing.
const MAY_FILL = /mark\b|find-match|\.match$|\.(?:nudge|warning|banner|draftBanner|notice|ribbon|sampleRibbon)$|dragOver|dropzoneActive|columnOver|cellOver|resize|divider|swatchDot|\.swatch$|brandMark|\.initials$|\.report$|EdgeScoreCard/

const rulesOf = css => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)]
  .map(m => ({ selector: m[1].trim().replace(/\s+/g, ' '), body: m[2] }))
// The chosen one of a group keeps its gold LINE under the pointer; its words never turn gold.
const GOLD_WORDS = /(?:^|[;{\s])color:[^;]*(?:--ut-gold|--accent\b|--gold)/
const goldHover = r => /:hover/.test(r.selector) && (CHOSEN.test(r.selector) ? GOLD_WORDS.test(r.body) : GOLD.test(r.body))
const goldButton = r => BUTTON.test(r.selector) && !CHOSEN.test(r.selector) && !/:focus|\[aria-expanded/.test(r.selector)
  && [...r.body.matchAll(FILL)].some(m => GOLD.test(m[1]))

const goldFill = r => [...r.body.matchAll(/(?:^|[;\s])background(?:-color|-image)?\s*:\s*([^;]*)/g)].some(m => GOLD.test(m[1]))
// The thin line under or beside the chosen thing, and the dot that says "something in here is on".
const px = (body, name) => { const m = new RegExp(`(?:^|[;{\\s])${name}\\s*:\\s*([\\d.]+)px`).exec(body); return m ? +m[1] : null }
const lineOrDot = ({ body }) => {
  const w = px(body, 'width'); const h = px(body, 'height')
  return (w != null && w <= 3) || (h != null && h <= 3) || (w != null && h != null && w <= 7 && h <= 7) || /background-size:\s*[12]px /.test(body)
}

// A heading, a ticker, a figure or a tag is text, not a place you are. (UCT Intelligence's own mark stays gold: .eyebrow.)
const PLAIN = /\.(?:[a-z]*(?:[tT]itle|[hH]eading|[tT]icker|[sS]ymbol|[vV]alue|[sS]core|[mM]eta|[sS]etup)|head|sym|tk|cash|tag|statHero|headline|kpiValue|expNum|cardWhen|suggested)(?![\w-])/
const goldText = r => PLAIN.test(r.selector) && !CHOSEN.test(r.selector) && !/:focus|mark\b|\.warn\b/.test(r.selector)
  && [...r.body.matchAll(/(?:^|[;\s])color\s*:\s*([^;]*)/g)].some(m => GOLD.test(m[1]))

// A gold line drawn ROUND a thing: a chosen thing is a soft square with one thin gold line under it or beside it, so
// only the few things that have no inside of their own to shade keep a frame.
const MAY_FRAME = /[dD]rag|dropzone|columnOver|[sS]elected|selectWrapOn|cellOver|swatch|^\.today$|tour-active|MathInput|ribbon|Ribbon|sticky|warning|Anchored/
const goldFrame = r => !MAY_FRAME.test(r.selector) && !/data-variant/.test(r.selector)
  && [...r.body.matchAll(/(?:^|[;\s])(?:border(?:-(?:color|left|right|top)(?:-color)?)?|outline|accent-color)\s*:\s*([^;]*)/g)].some(m => GOLD.test(m[1]))
// The same frame drawn as a shadow with no blur ("0 0 0 1px"): today's cell in the Notebook calendar was one.
const goldRing = r => !MAY_FRAME.test(r.selector) && /box-shadow\s*:[^;]*\b0 0 0 [\d.]+px var\(--(?:ut-gold|accent)\)/.test(r.body)
// The Journal has ONE ring for what the keyboard is on, and it is the quiet one (--set-ring; components/window.module.css).
const goldFocus = r => /:focus/.test(r.selector) && GOLD.test(r.body)

const sheets = readdirSync(ROOT, { recursive: true }).map(String).filter(f => f.endsWith('.css')).map(f => ({ file: f.replaceAll('\\', '/'), rules: rulesOf(readFileSync(resolve(ROOT, f), 'utf8')) }))
const found = test => sheets.flatMap(s => s.rules.filter(test).map(r => `${s.file} ${r.selector}`))

describe('gold in the Journal', () => {
  it('reads every stylesheet', () => { expect(sheets.length).toBeGreaterThan(150) })
  it('nothing turns gold because the pointer is over it', () => { expect(found(goldHover)).toEqual([]) })
  it('no button is filled or outlined with gold', () => { expect(found(goldButton)).toEqual([]) })
  it('nothing else is a gold block: a chosen thing is a soft square, with a thin gold line at most', () => {
    expect(found(r => goldFill(r) && !lineOrDot(r)).filter(name => !name.split(' ').some(part => MAY_FILL.test(part)))).toEqual([])
  })
  it('a heading, a ticker, a figure or a tag is never gold', () => { expect(found(goldText)).toEqual([]) })
  it('nothing is framed in gold, and no tick box, circle or side line is gold', () => { expect(found(goldFrame)).toEqual([]); expect(found(goldRing)).toEqual([]) })
  it('what the keyboard is on wears the one quiet ring, never a gold one', () => { expect(found(goldFocus)).toEqual([]) })
  it('a window opened from the Journal gets its soft buttons, and its circles show which one is chosen', () => {
    // both ways a window is known: opened from a page of the Journal, or a form of the Journal opened anywhere in the app
    const HERE = ":is(html[data-journal-page] [role='dialog'], [data-journal-window])"
    const window = sheets.find(s => s.file === 'components/window.module.css').rules
    const soft = window.find(r => r.selector === `:global(${HERE} .btn-primary)`)
    expect(soft?.body).toMatch(/background: var\(--set-soft-top\)/)
    const over = window.find(r => r.selector === `:global(${HERE} .btn-primary:hover:not(:disabled))`)
    expect(over?.body).toMatch(/background: var\(--set-soft-top-hi\)/)
    expect(window.find(r => /type='radio'\]:checked/.test(r.selector))?.body).toMatch(/radial-gradient\(circle, var\(--text-bright\)/)
    expect(readFileSync(resolve(ROOT, 'JournalLayout.jsx'), 'utf8')).toMatch(/setAttribute\('data-journal-page', ''\)/)
  })
  // Colours written into a page, where no stylesheet check reaches. What stays: a warning's own tint, a link, and the
  // lines and marks drawn inside a chart.
  const MAY_WRITE = /\/(?:BrowserCaptureCard|InterventionBanner|NudgesBanner|PreTradeVerdictCard|RiskExitsSection|TradeReplay|ChartPlanPanel|NoteGraphView|BarReplay)\.jsx$|^tabs\/AnalyticsTab\.jsx$/
  const writtenGold = src => [...src.matchAll(/(?<![\w-])(?:color|background(?:Color)?|border(?:Color|Left|Top|Right)?)\s*:\s*[^\n]*?(?:var\(--(?:ut-gold|accent)\b|#c9a84c|#dcbb5e|(?:201, ?168, ?76|220, ?187, ?94))/g)].map(m => m[0].slice(0, 60))
  it('no page writes gold into a colour, a fill or a frame by hand', () => {
    const pages = readdirSync(ROOT, { recursive: true }).map(f => String(f).replaceAll('\\', '/')).filter(f => f.endsWith('.jsx') && !/\.test\.|__/.test(f) && !MAY_WRITE.test(f))
    expect(pages.length).toBeGreaterThan(250)
    expect(pages.flatMap(f => writtenGold(readFileSync(resolve(ROOT, f), 'utf8')).map(hit => `${f}: ${hit}`))).toEqual([])
    expect(writtenGold("{ color: active ? 'var(--ut-gold, #c9a84c)' : 'inherit' }")).toHaveLength(1)
    expect(writtenGold("{ boxShadow: 'inset 0 -2px 0 var(--ut-gold)' }")).toHaveLength(0)
  })
  it('icons are plain, except a mark that carries data-gold', () => {
    // on the pages, and in the windows and menus that hang on <body>
    for (const [file, where] of [['JournalLayout.module.css', /^\.root :global\(/], ['components/window.module.css', /\[role='dialog'\], \[role='menu'\]\), \[data-journal-window\]\) svg/]]) {
      const rule = sheets.find(s => s.file === file).rules.find(r => r.selector.includes("svg[stroke^='url(#uig']:not([data-gold])"))
      expect(rule?.selector, file).toMatch(where)
      expect(rule.body, file).toMatch(/stroke: currentColor;[\s\S]*filter: none !important/)
    }
    // the shared icon still marks its gold the way that rule looks for it
    const { container } = render(createElement(UIcon, { name: 'gear' }))
    expect(container.querySelector("svg[stroke^='url(#uig']")).not.toBeNull()
  })
  it('CONTROL: both are seen when they are there, and a chosen thing is left alone', () => {
    const one = css => rulesOf(css)[0]
    expect(goldHover(one('.row:hover { color: var(--accent); }'))).toBe(true)
    expect(goldHover(one('.tabActive:hover { color: var(--ut-gold); }'))).toBe(true)
    expect(goldHover(one('.tabActive:hover { border-bottom-color: var(--ut-gold); }'))).toBe(false)
    expect(goldButton(one('.saveBtn { background: var(--ut-gold); }'))).toBe(true)
    expect(goldButton(one('.primary { border: 1px solid #dcbb5e; }'))).toBe(true)
    expect(goldText(one('.cardTitle { color: var(--accent); }'))).toBe(true)
    expect(goldText(one('.ticker { color: var(--text-bright); }'))).toBe(false)
    expect(goldFill(one('.rowActive { background: rgba(220, 187, 94, 0.15); }'))).toBe(true)
    expect(goldFill(one('.rowActive { box-shadow: inset 2px 0 0 var(--ut-gold); }'))).toBe(false)
    expect(MAY_FILL.test('.rowActive')).toBe(false)
    expect(goldFrame(one('.tabOn { border-color: var(--accent); }'))).toBe(true)
    expect(goldFrame(one('.quote { border-left: 2px solid var(--ut-gold); }'))).toBe(true)
    expect(goldFrame(one('.tick { accent-color: var(--ut-gold); }'))).toBe(true)
    expect(goldFrame(one('.tabOn { box-shadow: inset 0 -2px 0 var(--ut-gold); }'))).toBe(false)
    expect(goldRing(one('.cellToday { box-shadow: inset 0 0 0 1px var(--ut-gold); }'))).toBe(true)
    expect(goldRing(one('.tabOn { box-shadow: inset 0 -2px 0 var(--ut-gold); }'))).toBe(false)
    expect(goldButton(one('.saveBtn:focus-visible { outline: 2px solid var(--ut-gold); }'))).toBe(false)
    expect(goldFocus(one('.saveBtn:focus-visible { outline: 2px solid var(--ut-gold); }'))).toBe(true)
    expect(goldFocus(one('.saveBtn:focus-visible { outline: 2px solid var(--set-ring); }'))).toBe(false)
  })
})
