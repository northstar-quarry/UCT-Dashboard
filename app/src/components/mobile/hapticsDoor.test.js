// Lane SH haptics audit (2026-12-23): ONE haptic door. components/mobile/haptics.js picks the phone app's engine
// (bridge `haptics`) or navigator.vibrate, never both. Five call sites called both, so the Android app buzzed twice on
// every long-press (its WebView has navigator.vibrate AND the native engine), and the chart drawing overlay buzzed only
// in Android Chrome (nothing in the iOS app). hub/constants.js already said "never add a second navigator.vibrate call
// site"; this makes it a rail. Comments are ignored (they may name the API).
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, test } from 'vitest'

const SRC = join(process.cwd(), 'src')   // vitest runs from app/
const DOOR = 'components/mobile/haptics.js'

function files(dir) {
  const out = []
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const name = ent.name
    if (name === 'node_modules' || name.startsWith('__')) continue
    const p = join(dir, name)
    if (ent.isDirectory()) out.push(...files(p))
    else if (/\.(jsx?|tsx?)$/.test(name) && !/\.test\.|\.spec\./.test(name)) out.push(p)
  }
  return out
}
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')

export function vibrateCallers(root = SRC, read = (p) => readFileSync(p, 'utf8')) {
  return files(root)
    .map((p) => relative(root, p).replace(/\\/g, '/'))
    .filter((rel) => {
      if (rel === DOOR) return false
      const src = read(join(root, rel))
      return src.includes('vibrate') && /navigator\s*\.\s*vibrate/.test(stripComments(src))
    })
}

describe('the one haptics door', () => {
  test('nothing but components/mobile/haptics.js calls navigator.vibrate', () => {
    expect(vibrateCallers()).toEqual([])
  })
  test('the rail can fail (a planted caller is found; a comment is not)', () => {
    const fake = { 'a.js': 'try { navigator.vibrate?.(10) } catch {}', 'b.js': '// navigator.vibrate is iOS-less\nconst x = 1' }
    const found = Object.entries(fake).filter(([, src]) => /navigator\s*\.\s*vibrate/.test(stripComments(src))).map(([k]) => k)
    expect(found).toEqual(['a.js'])
  })
})
