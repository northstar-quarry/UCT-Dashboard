// THE MENU'S OWN STYLESHEET IS LOADED, AND EVERY CLASS READ OFF IT IS DECLARED (2026-12-29).
//
// `ScreensManager.module.css` declared the rows that "cannot be a screen yet" and nothing imported it: the component
// read those classes off `styles` (ScannerPro.module.css), which declares none of them. Under vitest a CSS module
// answers ANY key, so every test stayed green while a member read "Gap from averagethis tree returns a number" with
// no gap, no weight and no colour between the name and the reason.
//
// Read from the SOURCE, comments stripped: the keys the component reads against the selectors the sheet declares.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const DIR = path.join(process.cwd(), 'src', 'pages', 'screener')
const stripJs = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
const stripCss = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '')
const JSX = stripJs(fs.readFileSync(path.join(DIR, 'ScreensManager.jsx'), 'utf8'))
const CSS = stripCss(fs.readFileSync(path.join(DIR, 'ScreensManager.module.css'), 'utf8'))
const declared = new Set([...CSS.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]))
const read = [...new Set([...JSX.matchAll(/\bownStyles\.([A-Za-z_]\w*)/g)].map((m) => m[1]))]

describe('ScreensManager reads its own stylesheet', () => {
  it('the sheet is imported', () => {
    expect(JSX).toMatch(/import\s+ownStyles\s+from\s+'\.\/ScreensManager\.module\.css'/)
  })
  it('every class read off it is one it declares, and the rows that cannot be a screen read theirs', () => {
    expect(read.length).toBeGreaterThanOrEqual(6)
    expect(read.filter((k) => !declared.has(k))).toEqual([])
    for (const k of ['unscannableHead', 'unscannableRow', 'unscannableName', 'unscannableWhy', 'unscannableHow', 'unscannableDoor']) {
      expect(read, k).toContain(k)
    }
  })
  it('⛔ none of them is read off the other sheet, which declares none of them', () => {
    expect([...JSX.matchAll(/\bstyles\.(unscannable\w*)/g)].map((m) => m[1])).toEqual([])
    const other = stripCss(fs.readFileSync(path.join(DIR, 'ScannerPro.module.css'), 'utf8'))
    expect(/\.unscannable/.test(other)).toBe(false)
  })
  it('CONTROL: the reader sees a class in code and not one in a comment', () => {
    expect([...stripJs('a // ownStyles.ghost\nownStyles.real').matchAll(/\bownStyles\.([A-Za-z_]\w*)/g)].map((m) => m[1])).toEqual(['real'])
  })
})
