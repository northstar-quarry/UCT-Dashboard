// Rails for styles/nativeFeel.css (top-tier audit #11): the touch-only native-feel baseline.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const SRC = path.resolve(globalThis.process.cwd(), 'src')
const css = fs.readFileSync(path.join(SRC, 'styles', 'nativeFeel.css'), 'utf8')
const body = css.replace(/\/\*[\s\S]*?\*\//g, '')

test('index.css imports it, so every page (and every app) gets it', () => {
  expect(fs.readFileSync(path.join(SRC, 'index.css'), 'utf8')).toMatch(/@import '\.\/styles\/nativeFeel\.css';/)
})

test('every rule sits inside the finger-first media query: desktop browsers and the desktop app are untouched', () => {
  const open = body.indexOf('@media (hover: none) and (pointer: coarse) {')
  expect(open).toBeGreaterThanOrEqual(0)
  expect(body.slice(0, open).trim()).toBe('')
  // the media block is the whole file: its closing brace is the last character
  let depth = 0
  let end = -1
  for (let i = open; i < body.length; i++) {
    if (body[i] === '{') depth++
    else if (body[i] === '}' && --depth === 0) { end = i; break }
  }
  expect(body.slice(end + 1).trim()).toBe('')
})

test('reading stays selectable: no input, textarea, contenteditable or prose is named', () => {
  expect(body).not.toMatch(/\binput\b|\btextarea\b|contenteditable|ProseMirror|\barticle\b|\bp\b\s*[,{]|\*\s*\{/)
  // user-select:none only ever appears in the controls rule
  const rules = body.split('}').filter((r) => /user-select:\s*none/.test(r))
  expect(rules).toHaveLength(1)
  expect(rules[0]).toMatch(/:where\(button, \[role='button'\]/)
})

test('the pressed state has specificity 0 (inside :where), so a component\'s own :active rule always wins', () => {
  const rule = body.split('}').find((r) => /opacity:\s*0\.\d+/.test(r))
  const selector = rule.slice(0, rule.indexOf('{')).trim()
  expect(selector.startsWith(':where(')).toBe(true)
  expect(selector.endsWith(')')).toBe(true)
  expect(selector).toMatch(/button:not\(:disabled\):active/)
})
