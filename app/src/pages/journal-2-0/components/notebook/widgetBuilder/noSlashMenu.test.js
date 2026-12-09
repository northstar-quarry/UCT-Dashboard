// The builder never imports the / menu. It is opened from doors that have no note (My tools, a
// Journal board), and an import here made the bundler split the whole / menu out of the Notebook's
// own files so those doors could load it: two more files and about 2 KB on the Notebook's first open
// (measured 2026-12-09). The / menu hands its insert in instead (openWidgetBuilder's `snapshot`).
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const DIR = join(process.cwd(), 'src/pages/journal-2-0/components/notebook/widgetBuilder')
const MENU = 'Slash' + 'Menu'
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
const imports = (text) => [...code(text).matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)].map(m => m[1])
function sources(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return name === '__fixtures__' ? [] : sources(p)
    return /\.(jsx?|mjs)$/.test(name) && !/\.test\./.test(name) ? [p] : []
  })
}

describe('the builder and the / menu', () => {
  it('no builder file imports the / menu', () => {
    const files = sources(DIR)
    expect(files.length).toBeGreaterThan(10)
    const bad = files.filter(f => imports(readFileSync(f, 'utf8')).some(i => i.split('/').pop().replace(/\.jsx?$/, '') === MENU))
    expect(bad).toEqual([])
  })

  it('the check can see an import, and does not count one named in a comment', () => {
    expect(imports(`import { a } from '../${MENU}'`)).toEqual([`../${MENU}`])
    expect(imports(`const m = await import('../${MENU}.jsx')`)).toEqual([`../${MENU}.jsx`])
    expect(imports(`// import { a } from '../${MENU}'\n/* from '../${MENU}' */\nconst x = 1`)).toEqual([])
    // and the / menu does open the builder: the hand-in has somewhere to come from
    const menu = readFileSync(join(DIR, '..', `${MENU}.jsx`), 'utf8')
    expect(imports(menu)).toContain('./widgetBuilder/openWidgetBuilder.js')
    expect(code(menu)).toMatch(/snapshot:\s*snapshotCommand/)
  })
})
