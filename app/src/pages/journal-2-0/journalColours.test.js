// Every colour in the Journal comes from the member's theme.
//
// The Journal is drawn with the app's own colour names (styles/tokens.css, styles/signature.css), so it wears whatever
// theme, up/down pair or card colour the member picks. Four ways that used to break, each checked here:
//   1. a colour written by hand, which no theme can move;
//   2. a name nothing defines, which always paints its fallback;
//   3. a name a card with its own colour does not set, so the piece keeps the page's colour on that card;
//   4. words that do not read on what they sit on, in one of the themes.
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { auditFile } from './a11y/contrastAudit'
import { opaque, parseColor, resolveVars } from './a11y/cssAudit'
import { contrast } from '../../styles/__tests__/contrastMath'
import { signatureThemes } from '../terminal/a11y/__tests__/terminalContrast'
import { colourVars } from './board/widgetColours'

const SRC = join(globalThis.process.cwd(), 'src')
const ROOT = join(SRC, 'pages/journal-2-0')
const files = readdirSync(ROOT, { recursive: true }).map(f => String(f).replaceAll('\\', '/'))
  .filter(f => /\.(css|jsx?)$/.test(f) && !/\.test\.|__tests__|fixtures?\//.test(f))
const css = files.filter(f => f.endsWith('.css'))
const blank = m => m.replace(/[^\n]/g, ' ')
/** The code without its comments: a colour named in a sentence is not a colour painted. */
const bare = (src, isCss) => (isCss ? src.replace(/\/\*[\s\S]*?\*\//g, blank)
  : src.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, a) => a + ' '.repeat(m.length - a.length)))
const code = Object.fromEntries(files.map(f => [f, bare(readFileSync(join(ROOT, f), 'utf8'), f.endsWith('.css'))]))

// What keeps a colour of its own, and why. A file named here that no longer has one fails, so the list stays true.
const FIXED = {
  'components/ReportPage.module.css': 'a printed page: ink on white paper (what can be pressed on it: WrappedDoor.contrast.test.js)',
  'components/notebook/PdfDocumentViewer.module.css': 'the paper of a PDF and the mat it lies on',
  'components/notebook/NoteEditorPage.module.css': 'the black behind a video',
  'lib/cardPicture.js': "the ground and the words of a picture made for sharing (its gains and losses are the member's own colours)",
  'lib/exportNote.js': 'the white dot that asks how large a picture this browser can make',
  'board/widgetColours.js': 'the inks a coloured card starts from (held to the stylesheets by widgetColours.test.js)',
  'lib/accountColors.js': "the member's own color for an account, a dot beside its name",
  'lib/tweetImportHelpers.js': 'the round picture an author without one gets, white initials on it',
  // the value a chart falls back to where there is no page to read (a test, a server render)
  'lib/chartInk.js': 'fallbacks', 'lib/planColors.js': 'fallbacks', 'lib/tradeInk.js': 'fallbacks', 'board/windows.jsx': 'fallbacks',
  'components/notebook/BarReplay.jsx': 'fallback', 'components/notebook/NoteGraphView.jsx': 'fallbacks',
}
const LITERAL = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b(?![\w-])|\b(?:rgba?|hsla?)\([^()]*\)/gi
const PAINTS = /color|background|fill|stroke|border|shadow|outline|gradient|tint|ink|bg\b|['"`]\s*#|rgba?\(|hsla?\(/i
function literals(f) {
  const isCss = f.endsWith('.css')
  return code[f].split('\n').flatMap((line, i) => {
    if (/mask-image|url\(#|\[style\*=/.test(line)) return []                  // a mask reads only how solid it is
    if (!isCss && (!/['"`]/.test(line) || !PAINTS.test(line))) return []
    return [...line.matchAll(LITERAL)].map(m => `${f}:${i + 1} ${m[0]}`)
  })
}

describe('every colour in the Journal is the theme\'s', () => {
  it('reads the whole section', () => { expect(css.length).toBeGreaterThan(200); expect(files.length).toBeGreaterThan(600) })

  it('no colour is written by hand', () => {
    expect(files.filter(f => !FIXED[f]).flatMap(literals)).toEqual([])
  })
  it('each file that keeps one still has one', () => {
    expect(Object.keys(FIXED).filter(f => !code[f] || !/#[0-9a-f]{3,8}\b|rgba?\(/i.test(code[f]))).toEqual([])
  })
  it('CONTROL: a hand-written colour would be found, and one in a sentence is not', () => {
    code['x.css'] = bare('/* once #ff0000 */\n.a { color: #ff0000; }\n.b { background: rgba(255, 255, 255, 0.04); }', true)
    code['y.jsx'] = bare("// was '#ff0000'\nconst a = { color: '#ff0000' }", false)
    expect([literals('x.css'), literals('y.jsx')]).toEqual([['x.css:2 #ff0000', 'x.css:3 rgba(255, 255, 255, 0.04)'], ['y.jsx:2 #ff0000']])
    delete code['x.css']; delete code['y.jsx']
  })

  // ── names ──
  const sheets = f => readFileSync(join(SRC, 'styles', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const appWide = new Map([...(sheets('tokens.css') + sheets('mobileTokens.css') + sheets('signature.css')).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]).reverse())
  const all = Object.values(code).join('\n')
  const here = new Set([...all.matchAll(/(--[\w-]+)['"`\]]*\s*:/g), ...all.matchAll(/setProperty\(\s*['"`](--[\w-]+)/g)].map(m => m[1]))
  const read = f => [...code[f].matchAll(/var\(\s*(--[\w-]+)/g)].map(m => m[1])
  // set by the host the piece sits in: the Charts' own stylesheets, or a script measuring the page
  const FROM_HOST = /^--(?:uct-|widget-|wc-|bw-|dn-|chart-|vv|kb|sab|nav-|mobile-|header-h|app-|charts?-|legend-|tour-)/
  it('every name is one something defines', () => {
    const unknown = files.flatMap(f => read(f).filter(n => !appWide.has(n) && !here.has(n) && !FROM_HOST.test(n)).map(n => `${f} ${n}`))
    expect([...new Set(unknown)]).toEqual([])
  })

  // A card with its own colour sets every colour name the pieces on it read. These do not depend on the card.
  const ANY_CARD = {
    '--set-shadow': 'a shadow is dark on any card', '--set-shadow-card': 'a shadow', '--set-shadow-window': 'a shadow',
    '--shadow-popover': 'a shadow', '--shadow-modal': 'a shadow', '--header-shadow': 'a shadow',
    '--set-scrim': 'over the whole page, not the card',
    '--menu-text': 'over a picture', '--menu-accent': 'over a picture',
  }
  it('a card with its own colour sets every colour name used on it', () => {
    const card = new Set(Object.keys(colourVars({ bg: '#203040' })))
    const isColour = v => /#[0-9a-f]{3,8}\b|rgba?\(|color-mix\(|^var\(--(?:bg|text|border|gain|loss|warn|set-|success|danger|error|ut-|info)/i.test(v || '')
    const paper = new Set(['components/ReportPage.module.css'])
    const left = files.filter(f => !paper.has(f)).flatMap(f => read(f).filter(n => isColour(appWide.get(n)) && !card.has(n) && !ANY_CARD[n]).map(n => `${n} (${f})`))
    expect([...new Set(left)]).toEqual([])
  })

  // ── what a colour says ──
  // --set-up and --set-down are money, in the member's own pair (Settings, Appearance: red can be up). --set-good and
  // --set-bad are fixed: what went right, what went wrong. These older names follow the pair while their words say "success"
  // and "danger": they turned an error green, and the "Red" a member picked for a word in a note orange.
  const MIXED = /var\(--(?:success-ink|danger-ink|(?:gain|loss)-(?:bg|border)|color-(?:success|danger))\b/
  it('good and bad never wear the up and down colours', () => {
    const found = files.filter(f => !FIXED[f]).flatMap(f => code[f].split('\n').flatMap((l, i) => (MIXED.test(l) ? [`${f}:${i + 1} ${l.trim().slice(0, 90)}`] : [])))
    expect(found).toEqual([])
    expect(MIXED.test('.x { color: var(--danger-ink); }')).toBe(true)
  })

  // Words are made quieter by a quieter ink. The inks are already as quiet as can be read, so one that is also made
  // see-through is under it (43 rules were, 2026-12-28). What may be see-through: a control that cannot be used, a thing
  // being moved or saved, an icon, and the marks of a chart.
  const SEE_THROUGH = /disabled|\.held$|busy|skeleton|^\d+%$|svg$|glyph|icon\b|\.sep$|\.caret$|selectBox$|\.tracker$|dot$|\.(?:bar|col|emoBar|dd)[A-Z]\w*|\bi(?:\[[^\]]*\])?$|^rect\[/i
  const INLINE_SEE_THROUGH = {
    'components/VoiceInputButton.jsx': 'a button this browser cannot use',
  }
  const faded = src => [...src.matchAll(/([^{};]+)\{([^{}]*)\}/g)].flatMap(([, sel, body]) => {
    const v = Number(/(?<![-\w])opacity:\s*([\d.]+)/.exec(body)?.[1])
    return v > 0.03 && v < 0.99 ? sel.split(',').map(s => s.replace(/\s+/g, ' ').trim()).filter(s => !SEE_THROUGH.test(s)) : []
  })
  it('no words are faded', () => {
    expect(css.flatMap(f => faded(code[f]).map(s => `${f} ${s}`))).toEqual([])
    const inline = files.filter(f => /\.jsx?$/.test(f) && /(?<![-\w])opacity:\s*0?\.\d/.test(code[f]))
    expect(inline.filter(f => !INLINE_SEE_THROUGH[f])).toEqual([])
    expect(faded('.muted { font-size: 13px; opacity: 0.7; } .go:disabled { opacity: .5 } .icon { opacity: .7 }')).toEqual(['.muted'])
  })

  // ── reading it ──
  // Rules that do not sit on the page, the one line that is only a card lifting under the pointer, and a choice in a
  // table's row, which is a word until the pointer or the keyboard is on it.
  const NOT_ON_THE_PAGE = /^components\/ReportPage\.module\.css|^board\/Board\.module\.css \.(?:w(?::hover|\[data-card='bare'\])|part:not\(\[data-market\]\) tbody select:not\(:hover, :focus\)$)/
  it('every word, field and focus mark reads in every theme', () => {
    const themes = signatureThemes()
    expect(Object.keys(themes).length).toBeGreaterThan(50)
    const low = []
    for (const f of css) for (const r of auditFile(f, themes)) {
      if (r.kind === 'keyword' || NOT_ON_THE_PAGE.test(`${r.file} ${r.selector}`)) continue
      const bad = Object.entries(r.themes).filter(([, o]) => o.error || o.ratio < o.bar)
      if (bad.length) low.push(`${r.file}:${r.line} ${r.selector.slice(0, 70)} ${r.value} -- ${bad[0][0]} ${bad[0][1].error || `${bad[0][1].ratio.toFixed(2)} on ${bad[0][1].on}`} (${bad.length} themes)`)
    }
    expect(low).toEqual([])
  })
  // A risky answer is red words on a red wash, and the wash is stronger under the pointer. That reads on a window's own ground and on
  // nothing lighter, so the one piece that holds such an answer outside a window has that ground too.
  it('a risky answer reads where it stands, also under the pointer', () => {
    const sheet = code['components/CoachWriting.module.css']
    const ground = /\.ask \{[^}]*background: var\((--[\w-]+)\)/.exec(sheet)[1]
    expect(sheet).toMatch(/\.act\[data-main='danger'\]:hover:not\(:disabled\) \{ background: var\(--set-bad-soft-hi\); \}/)
    const worst = (on) => Math.min(...Object.values(signatureThemes()).map((v) => {
      const rgb = name => parseColor(resolveVars(`var(${name})`, v))
      return contrast(rgb('--set-bad').rgb, opaque(rgb('--set-bad-soft-hi'), rgb(on).rgb))
    }))
    expect(worst(ground)).toBeGreaterThanOrEqual(4.5)
    expect(worst('--set-raised')).toBeLessThan(4.5)          // CONTROL: what it stood on first
  })
})
