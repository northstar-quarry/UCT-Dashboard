// The voice orb sits on every page. Its idle breath animated box-shadow, which cannot run on the
// compositor, with `infinite`: the page repainted every frame forever (~115 paints a second with 12
// chart widgets popped, 2026-11-10). The idle breath is now finite. The listening / thinking /
// responding pulses stay endless on purpose: they run only while the member is using voice.
import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from 'vitest'

const css = fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src/components/voice/FloatingOrb.module.css'), 'utf8')
const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')

function body(selector) {
  const re = new RegExp(`(^|\\})\\s*${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`, 'm')
  const m = clean.match(re)
  return m ? m[2] : null
}

test('the idle orb breathes a finite number of times, never forever', () => {
  const orb = body('.orb')
  expect(orb).not.toBeNull()
  const anim = orb.match(/animation\s*:\s*([^;]+);/)
  expect(anim, 'the orb still has an arrival breath').not.toBeNull()
  expect(anim[1]).toMatch(/idleBreath/)
  expect(anim[1]).not.toMatch(/infinite/)
  expect(anim[1]).toMatch(/\b[1-9]\b/) // an explicit, small iteration count
})

test('the idle state does not reintroduce an endless animation', () => {
  const idle = body('.idle')
  expect(idle === null || !/infinite/.test(idle)).toBe(true)
})

// Each of these runs only while the member is actively using voice (or training it), so an endless
// pulse there costs frames only while it is the thing on screen. Anything else that pulses forever
// would cost every page, all day.
const ACTIVE_STATES = ['.listening', '.thinking', '.responding', '.training']

test('only the active voice states may pulse endlessly', () => {
  const endless = [...clean.matchAll(/([^{}]+)\{[^{}]*animation[^;{}]*infinite[^{}]*\}/g)].map((m) => m[1].trim())
  expect(endless.length).toBeGreaterThan(0) // the scan can see an endless animation at all
  for (const sel of endless) expect(ACTIVE_STATES).toContain(sel)
})

// The cluster rests 18 px off the screen edge, so sliding by its own width less 14 px left 32 px showing: 20 px of it over
// the last column of a Journal board's corner card. Its own corner goes the whole way with a mouse. A member who asked for
// less motion gets the same two places with no slide between them: until 2026-12-28 they got a still, faded orb instead,
// which stood over the figures for good.
test('at its own corner, with a mouse, the tucked orb clears the page to a 14 px sliver, without a slide under reduced motion', () => {
  const flat = clean.replace(/\s+/g, ' ')
  const right = Number(flat.match(/\.orbCluster \{ position: fixed; right: (\d+)px/)[1])
  const m = flat.match(/@media \(min-width: 1025px\) \{ \.orbCluster\.tuckedRight\.tuckDock \{ transform: translateX\(calc\(100% \+ (\d+)px\)\)/)
  expect(m, 'the rule is there').not.toBeNull()
  expect(right - Number(m[1]), 'what stays on screen').toBe(14)
  const still = [...flat.matchAll(/@media \(prefers-reduced-motion: reduce\) \{ (\.orbCluster .*?) \} \}/g)].map(x => x[1])
  expect(still, 'no slide').toEqual(['.orbCluster { transition: none;'])
})
