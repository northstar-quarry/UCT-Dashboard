// Gold marks what is current or chosen, never a hover and never a button (docs/uct-signature-style.md 2b).
// Every stylesheet of the Journal is read, so a new window cannot bring the old look back.
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const ROOT = resolve(globalThis.process.cwd(), 'src/pages/journal-2-0')
const GOLD = /var\(--(?:ut-gold|accent|color-accent)\b|#dcbb5e|#c9a84c|rgba\((?:220,\s*187,\s*94|201,\s*168,\s*76)/i
// "you are here": the open tab, the current day, a ticked row, a divider being dragged, the highlighted row of a menu
const CHOSEN = /Active|Current|chipOn|:checked|dragging|aria-(?:pressed|selected|current)/
const BUTTON = /\.(?:[A-Za-z]*(?:primary|Primary|Btn|Fab|cta)[A-Za-z]*|fab|go|cta)(?![\w-])/
const FILL = /(?:^|[;\s])(?:background(?:-color)?|border(?:-color)?)\s*:\s*([^;]*)/g

// The only things that may be FILLED with gold: a found word, a warning or notice, where a dragged thing will land,
// a resize handle, and the branded cards made for sharing.
const MAY_FILL = /mark\b|find-match|\.match$|\.(?:nudge|warning|banner|draftBanner|notice|ribbon|sampleRibbon)$|dragOver|dropzoneActive|columnOver|cellOver|resize|divider|swatchDot|brandMark|\.initials$|\.report$|EdgeScoreCard|UnlimitedBadge/

const rulesOf = css => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)]
  .map(m => ({ selector: m[1].trim().replace(/\s+/g, ' '), body: m[2] }))
const goldHover = r => /:hover/.test(r.selector) && !CHOSEN.test(r.selector) && GOLD.test(r.body)
const goldButton = r => BUTTON.test(r.selector) && !CHOSEN.test(r.selector) && !/:focus|\[aria-expanded/.test(r.selector)
  && [...r.body.matchAll(FILL)].some(m => GOLD.test(m[1]))

const goldFill = r => [...r.body.matchAll(/(?:^|[;\s])background(?:-color|-image)?\s*:\s*([^;]*)/g)].some(m => GOLD.test(m[1]))

// A heading, a ticker, a figure or a tag is text, not a place you are. (UCT Intelligence's own mark stays gold: .eyebrow.)
const PLAIN = /\.(?:[a-z]*(?:[tT]itle|[hH]eading|[tT]icker|[sS]ymbol|[vV]alue|[sS]core|[mM]eta|[sS]etup)|head|sym|tk|cash|tag|statHero|headline|kpiValue|expNum|cardWhen|suggested)(?![\w-])/
const goldText = r => PLAIN.test(r.selector) && !CHOSEN.test(r.selector) && !/:focus|mark\b|\.warn\b/.test(r.selector)
  && [...r.body.matchAll(/(?:^|[;\s])color\s*:\s*([^;]*)/g)].some(m => GOLD.test(m[1]))

const sheets = readdirSync(ROOT, { recursive: true }).map(String).filter(f => f.endsWith('.module.css')).map(f => ({ file: f.replaceAll('\\', '/'), rules: rulesOf(readFileSync(resolve(ROOT, f), 'utf8')) }))
const found = test => sheets.flatMap(s => s.rules.filter(test).map(r => `${s.file} ${r.selector}`))

describe('gold in the Journal', () => {
  it('reads every stylesheet', () => { expect(sheets.length).toBeGreaterThan(150) })
  it('nothing turns gold because the pointer is over it', () => { expect(found(goldHover)).toEqual([]) })
  it('no button is filled or outlined with gold', () => { expect(found(goldButton)).toEqual([]) })
  it('nothing else is a gold block: a chosen thing is a soft square, with a thin gold line at most', () => {
    expect(found(goldFill).filter(name => !name.split(' ').some(part => MAY_FILL.test(part)))).toEqual([])
  })
  it('a heading, a ticker, a figure or a tag is never gold', () => { expect(found(goldText)).toEqual([]) })
  it('CONTROL: both are seen when they are there, and a chosen thing is left alone', () => {
    const one = css => rulesOf(css)[0]
    expect(goldHover(one('.row:hover { color: var(--accent); }'))).toBe(true)
    expect(goldHover(one('.tabActive:hover { color: var(--ut-gold); }'))).toBe(false)
    expect(goldButton(one('.saveBtn { background: var(--ut-gold); }'))).toBe(true)
    expect(goldButton(one('.primary { border: 1px solid #dcbb5e; }'))).toBe(true)
    expect(goldText(one('.cardTitle { color: var(--accent); }'))).toBe(true)
    expect(goldText(one('.ticker { color: var(--text-bright); }'))).toBe(false)
    expect(goldFill(one('.rowActive { background: rgba(220, 187, 94, 0.15); }'))).toBe(true)
    expect(goldFill(one('.rowActive { box-shadow: inset 2px 0 0 var(--ut-gold); }'))).toBe(false)
    expect(MAY_FILL.test('.rowActive')).toBe(false)
    expect(goldButton(one('.saveBtn:focus-visible { outline: 2px solid var(--ut-gold); }'))).toBe(false)
  })
})
