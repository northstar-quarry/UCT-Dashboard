// Lane M: the tab switch's crossfade stays subtle (<= 200 ms), is off under Reduce Motion, and reaches every page.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { expect, test } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const css = readFileSync(resolve(HERE, 'viewTransitions.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

test('index.css imports it', () => {
  expect(readFileSync(resolve(HERE, '../index.css'), 'utf8')).toMatch(/@import '\.\/styles\/viewTransitions\.css';/)
})

test('the root crossfade is 200 ms or less', () => {
  const rule = css.match(/::view-transition-old\(root\),\s*::view-transition-new\(root\)\s*\{([^}]*)\}/)
  expect(rule).toBeTruthy()
  const ms = Number(rule[1].match(/animation-duration:\s*(\d+)ms/)[1])
  expect(ms).toBeGreaterThan(0)
  expect(ms).toBeLessThanOrEqual(200)
})

test('Reduce Motion stops every view transition animation', () => {
  expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^@]*::view-transition-group\(\*\)[^}]*animation:\s*none !important/)
})

test('only root is captured: no element is given its own view-transition-name (fixed bars would blink)', () => {
  expect(css).not.toMatch(/view-transition-name/)
})
