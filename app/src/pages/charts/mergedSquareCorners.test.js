// Merged board = square corners on EVERY widget frame (owner 12-02).
//
// Bug: a single-tab chart wears `.widgetIntegrated` (not `.widgetUct`), whose 10px radius +
// shadow are declared later in ChartsWorkspace.module.css than `.widgetMerged`. At equal
// specificity the later rule wins, so merged charts kept rounded corners and a sliver of
// board showed at every seam. Invariant: for each frame class WidgetHost can put on a
// widget root, the LAST rule in the file that sets its border-radius in merged mode is 0.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const CSS = readFileSync(join(process.cwd(), 'src/pages/charts/ChartsWorkspace.module.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')

/** Top-level rules (outside @media) as [selectorList[], body]. */
function rules(css) {
  const out = []
  let depth = 0, start = 0, sel = ''
  for (let i = 0; i < css.length; i += 1) {
    const c = css[i]
    if (c === '{') {
      if (depth === 0) { sel = css.slice(start, i).trim(); start = i + 1 }
      depth += 1
    } else if (c === '}') {
      depth -= 1
      if (depth === 0) {
        if (!sel.startsWith('@')) out.push([sel.split(',').map(s => s.trim()), css.slice(start, i)])
        start = i + 1
      }
    }
  }
  return out
}

const classesOf = (sel) => new Set((sel.match(/\.[A-Za-z_][\w-]*/g) || []))
const prop = (body, name) => {
  const m = [...body.matchAll(new RegExp(`(?:^|;|\\s)${name}\\s*:\\s*([^;]+)`, 'g'))]
  return m.length ? m[m.length - 1][1].trim() : null
}

// The last declaration of `name` that would apply to a plain-theme widget root carrying
// exactly `onRoot` classes, among selectors whose only part is classes on that root.
function winning(onRoot, name) {
  let best = null
  for (const [sels, body] of rules(CSS)) {
    const v = prop(body, name)
    if (v == null) continue
    for (const s of sels) {
      if (/[\s>+~:[]/.test(s)) continue          // descendant/pseudo/attribute/:global — not a bare root rule
      const cls = classesOf(s)
      if (![...cls].every(c => onRoot.includes(c))) continue
      const spec = cls.size
      if (!best || spec >= best.spec) best = { spec, v, s }
    }
  }
  return best
}

describe('merged board: every widget frame is square', () => {
  for (const frame of ['.widgetUct', '.widgetIntegrated']) {
    it(`${frame} + .widgetMerged → border-radius 0 and no shadow`, () => {
      const root = ['.widget', '.widgetMerged', frame]
      expect(winning(root, 'border-radius')?.v).toBe('0')
      expect(winning(root, 'box-shadow')?.v).toBe('none')
    })
    it(`${frame} unmerged keeps its rounded card`, () => {
      expect(winning(['.widget', frame], 'border-radius')?.v).toBe('10px')
    })
  }
})
