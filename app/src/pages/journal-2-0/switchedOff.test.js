// A row or a button that is switched off does not light up under the pointer: it would look as if it could be pressed.
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const ROOT = resolve(globalThis.process.cwd(), 'src/pages/journal-2-0')
const rulesOf = (css) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)]
  .map((m) => ({ parts: m[1].split(/,(?![^(]*\))/).map((p) => p.trim()), body: m[2] }))
const LAST = /\.([A-Za-z][\w-]*)((?:\[[^\]]*\]|:[\w-]+(?:\([^)]*\))?)*)$/

/** The classes with a look of their own while switched off, whose hover paints them all the same. A switched-off rule that
 *  stands behind the hover and paints the ground itself settles it too. */
function lit(css) {
  const rules = rulesOf(css), off = new Map()
  rules.forEach(({ parts, body }, at) => parts.forEach((part) => {
    const name = /\.([A-Za-z][\w-]*)(?:\[[^\]]*\])*:(?:is\()?:?disabled/.exec(part)?.[1]
    if (name) off.set(name, { at, ground: /background/.test(body) })
  }))
  return rules.flatMap(({ parts, body }, at) => parts.filter((part) => {
    const m = LAST.exec(part)
    if (!m || !/:hover/.test(m[2]) || /disabled/.test(m[2]) || !off.has(m[1]) || !/background|color|border/.test(body)) return false
    const rest = off.get(m[1])
    return !(rest.ground && rest.at > at)
  }))
}

describe('what is switched off', () => {
  it('stays as it is under the pointer, in every stylesheet of the Journal', () => {
    const sheets = readdirSync(ROOT, { recursive: true }).map(String).filter((f) => f.endsWith('.css'))
    expect(sheets.length).toBeGreaterThan(150)
    expect(sheets.flatMap((f) => lit(readFileSync(resolve(ROOT, f), 'utf8')).map((part) => `${f.replaceAll('\\', '/')} ${part}`))).toEqual([])
  })
  it('the check itself can see one', () => {
    const hover = '.a:hover { background: red; }'
    expect(lit(`${hover} .a:disabled { opacity: .5; }`)).toEqual(['.a:hover'])
    expect(lit(`${hover} .a:is(:disabled, [data-disabled]) { color: grey; }`)).toEqual(['.a:hover'])
    expect(lit(`${hover} .a:disabled { background: none; }`)).toEqual([])
    expect(lit('.a:hover:not(:disabled) { background: red; } .a:disabled { opacity: .5; }')).toEqual([])
    expect(lit(hover)).toEqual([])
  })
})
