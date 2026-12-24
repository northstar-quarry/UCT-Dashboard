// @vitest-environment node
// app/src/components/help/reportMask.census.test.js
//
// THE CENSUS (Release 3 spec C5, G1): the marks a picture of the page relies on are still where shot/shotMask.js
// looks for them. The masks work by SELECTOR on a copy of the page, so a renamed attribute, a moved panel code or a
// dropped test id would not break a single unit test of the mask itself: the picture would simply show what it was
// meant to hide. This file reads the five marks in their own files and the Terminal's panel codes, and goes red,
// by name, on the day one of them moves.
//
//   chart/PositionPanel.jsx                           data-report-private   (rule 3: the member's open position)
//   pages/Settings.jsx                                data-report-mask x3   (rule 4: the two-factor QR, codes, secret)
//   pages/journal-2-0/components/PersonalApiCard.jsx  data-testid="personal-api-new-token"   (rule 4; that file is
//                                                     another lane's, so it is found by the id it already carries)
//
// Read by AST (acorn + acorn-jsx), never by grep: a mark inside a comment or a string is not a mark.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'
import { FUNCTIONS } from '../../pages/terminal/functions'
import { ALWAYS_MASKED, NUMBER_BLANK_PATHS, PRIVATE_MARK, PRIVATE_PANEL_CODES } from './shot/shotMask'

const APP = (() => {
  let dir = process.cwd()
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(dir, 'index.html')) && fs.existsSync(path.join(dir, 'src'))) return dir
    if (fs.existsSync(path.join(dir, 'app', 'index.html'))) return path.join(dir, 'app')
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  throw new Error(`reportMask.census: could not find app/ from ${process.cwd()}`)
})()
const read = (rel) => fs.readFileSync(path.join(APP, 'src', ...rel.split('/')), 'utf8')
const P = Parser.extend(jsx())
const parse = (src) => P.parse(src, { ecmaVersion: 'latest', sourceType: 'module' })

const POSITION_PANEL = 'components/chart/PositionPanel.jsx'
const SETTINGS = 'pages/Settings.jsx'
const API_CARD = 'pages/journal-2-0/components/PersonalApiCard.jsx'
const SHELL = 'pages/terminal/TerminalShell.jsx'
const MASK = 'components/help/shot/shotMask.js'
const TOKEN_ID = 'personal-api-new-token'

/** A JSX attribute's value as the census reads it: a string literal, `a.b` for a member expression, else '{…}'. */
function valueOf(attr) {
  const v = attr.value
  if (v == null) return true
  if (v.type === 'Literal') return v.value
  if (v.type === 'JSXExpressionContainer') {
    const e = v.expression
    if (e.type === 'Literal') return e.value
    if (e.type === 'MemberExpression' && !e.computed && e.object.type === 'Identifier') return `${e.object.name}.${e.property.name}`
  }
  return '{…}'
}
/** Every JSX element in a source: [{ tag, attrs: { name: value } }]. */
function elementsOf(src) {
  const out = []
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.type === 'JSXOpeningElement') {
      const attrs = {}
      for (const a of node.attributes) if (a.type === 'JSXAttribute') attrs[a.name.name] = valueOf(a)
      out.push({ tag: node.name.name ?? '(member)', attrs })
    }
    for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v)
  }
  walk(parse(src))
  return out
}
/** The elements of a source that carry `attr` (with `value`, when one is asked for), as their class names. */
function marked(src, attr, value) {
  return elementsOf(src)
    .filter((el) => Object.hasOwn(el.attrs, attr) && (value === undefined || el.attrs[attr] === value))
    .map((el) => el.attrs.className ?? '(no class)')
}

describe('the five marks are in their files', () => {
  it('chart/PositionPanel.jsx: the panel\'s root carries data-report-private, once', () => {
    expect(PRIVATE_MARK).toBe('data-report-private')
    expect(marked(read(POSITION_PANEL), PRIVATE_MARK)).toEqual(['styles.panel'])
  })

  it('pages/Settings.jsx: the two-factor QR, the backup codes and the secret carry data-report-mask (three)', () => {
    expect(marked(read(SETTINGS), 'data-report-mask').sort()).toEqual(['styles.totpCodesGrid', 'styles.totpQrBox', 'styles.totpSecret'])
  })

  it('journal-2-0 PersonalApiCard.jsx: the newly made token still carries the test id the mask finds it by', () => {
    expect(marked(read(API_CARD), 'data-testid', TOKEN_ID)).toHaveLength(1)
  })

  it('the mask looks for exactly these: [data-report-mask] and that test id, always; [data-report-private] with the switch', () => {
    expect(ALWAYS_MASKED.split(',').map((s) => s.trim()).sort()).toEqual(['[data-report-mask]', `[data-testid="${TOKEN_ID}"]`].sort())
    const src = read(MASK)
    expect(src).toContain('all(root, ALWAYS_MASKED)')
    expect(src).toContain('all(root, `[${PRIVATE_MARK}]`)')
  })

  it('⛔ PROOF IT FAILS: a mark that is dropped, renamed, moved to a comment or put on another element is seen', () => {
    const panel = read(POSITION_PANEL)
    const dropped = panel.replace(' data-report-private=""', '')
    expect(dropped).not.toBe(panel)
    expect(marked(dropped, PRIVATE_MARK)).toEqual([])
    expect(marked(panel.replace('data-report-private=""', 'data-report-privat=""'), PRIVATE_MARK)).toEqual([])
    // a comment that names the mark is not the mark
    expect(marked(`// data-report-private=""\n${dropped}`, PRIVATE_MARK)).toEqual([])
    const settings = read(SETTINGS)
    const two = settings.replace('className={styles.totpSecret} data-report-mask=""', 'className={styles.totpSecret}')
    expect(two).not.toBe(settings)
    expect(marked(two, 'data-report-mask').sort()).toEqual(['styles.totpCodesGrid', 'styles.totpQrBox'])
    const card = read(API_CARD)
    const renamed = card.replace(`data-testid="${TOKEN_ID}"`, 'data-testid="personal-api-token"')
    expect(renamed).not.toBe(card)
    expect(marked(renamed, 'data-testid', TOKEN_ID)).toEqual([])
  })
})

describe('the Terminal panels that print the member\'s book', () => {
  const byCode = new Map(FUNCTIONS.map((f) => [f.code, f]))

  it('every code in PRIVATE_PANEL_CODES is a code in pages/terminal/functions.js', () => {
    expect(FUNCTIONS.length).toBeGreaterThan(50)
    expect(PRIVATE_PANEL_CODES).toEqual(['SIZE', 'CHK', 'PLAN', 'PERF', 'MYH', 'RISK'])
    for (const code of PRIVATE_PANEL_CODES) expect(byCode.has(code), `${code} is no longer a Terminal function: renamed or retired? Fix PRIVATE_PANEL_CODES in shot/shotMask.js`).toBe(true)
    expect(new Set(PRIVATE_PANEL_CODES).size).toBe(PRIVATE_PANEL_CODES.length)
  })

  it('each of them is drawn INSIDE the shell (a panel or an embedded page), where its section can be found', () => {
    for (const code of PRIVATE_PANEL_CODES) {
      const f = byCode.get(code)
      const variants = [f.ticker, f.market].filter(Boolean)
      expect(variants.length, code).toBeGreaterThan(0)
      for (const v of variants) expect(Boolean(v.panel || v.surface), `${code}: a variant that is a door leaves the Terminal and has no section`).toBe(true)
    }
  })

  it('the page that is the member\'s book from top to bottom is the one RISK embeds', () => {
    expect(NUMBER_BLANK_PATHS).toEqual(['/portfolio-heat'])
    expect(byCode.get('RISK').market.surface).toBe('/portfolio-heat')
    expect(read('App.jsx')).toContain('path="/portfolio-heat"')
  })

  it('TerminalShell.jsx still sets data-code={panel.code} on each panel\'s <section>, and the mask reads it there', () => {
    const sections = elementsOf(read(SHELL)).filter((el) => el.tag === 'section' && Object.hasOwn(el.attrs, 'data-code'))
    expect(sections.map((el) => el.attrs['data-code'])).toEqual(['panel.code'])
    const src = read(MASK)
    expect(src).toContain("all(root, 'section[data-code]')")
    expect(src).toContain("PRIVATE_PANEL_CODES.includes(section.getAttribute('data-code'))")
  })

  it('⛔ PROOF IT FAILS: a section that loses data-code, or carries it on another tag, is seen', () => {
    const shell = read(SHELL)
    const find = (src) => elementsOf(src).filter((el) => el.tag === 'section' && Object.hasOwn(el.attrs, 'data-code')).length
    const lost = shell.replace('data-code={panel.code}', 'data-panel={panel.code}')
    expect(lost).not.toBe(shell)
    expect(find(lost)).toBe(0)
    expect(find('export default () => <div data-code={panel.code} />')).toBe(0)
    expect(find('export default () => <section data-code={panel.code} />')).toBe(1)
  })
})
