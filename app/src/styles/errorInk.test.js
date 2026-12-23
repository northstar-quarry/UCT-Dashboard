// app/src/styles/errorInk.test.js
//
// Errors are red under every up/down pick. The error colour is its own token (`--error` / `--error-ink`,
// styles/tokens.css; `--color-danger` reads it), so "Red up / green down" repaints a DOWN move green and leaves an
// error red. That only holds if error styles read the error token: a rule named for an error (.error, .err, invalid,
// danger, destructive, delete) that colours itself with the DOWN colour (`var(--loss)` / `var(--danger-ink)`) would
// turn green under that pick. This fails by file and selector on one.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const SRC = join(process.cwd(), 'src')
const ERROR_SELECTOR = /error|Error|\.err\b|\.err[A-Z_-]|[a-z]Err\b|[a-z]Err[A-Z_-]|invalid|Invalid|danger|Danger|destruct|Destruct|delete|Delete/
const DOWN_INK = /var\(--(?:loss|danger-ink)[,)]/
/** Not swept yet, each with the reason. A file leaves this list when its error styles move to --error / --error-ink. */
const NOT_YET = new Map([
  ['pages/charts/ChartsWorkspace.module.css', 'chart widgets re-point --loss in nested light scopes; --error must follow them first'],
  ['pages/optionsFlow/', 'partner-owned (flow files)'],
  ['pages/charts/widgets/', 'widgets lane in flight'],
  ['components/mobile/StockPage', 'stock page context lane in flight'],
  ['AlertBell', 'rich notifications lane in flight'],
  ['otification', 'rich notifications lane in flight'],
])

function css(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) { if (name !== 'node_modules') css(p, out) } else if (name.endsWith('.css')) out.push(p)
  }
  return out
}

function offenders(text) {
  const out = []
  for (const m of text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const sel = m[1].trim()
    if (sel.startsWith('@') || !ERROR_SELECTOR.test(sel)) continue
    if (DOWN_INK.test(m[2])) out.push(sel.replace(/\s+/g, ' '))
  }
  return out
}

describe('error styles read the error colour, never the down colour', () => {
  const files = css(SRC).map((p) => relative(SRC, p).replace(/\\/g, '/'))

  it('the scan reads the real tree, and the tokens exist (control)', () => {
    expect(files.length).toBeGreaterThan(300)
    const tokens = readFileSync(join(SRC, 'styles/tokens.css'), 'utf8')
    expect(tokens).toMatch(/--error:\s*#/)
    expect(tokens).toMatch(/--error-ink:\s*#/)
    expect(tokens).toMatch(/--color-danger:\s*var\(--error\)/)
  })

  it('no rule named for an error colours itself with --loss / --danger-ink', () => {
    const bad = []
    for (const p of files) {
      if ([...NOT_YET.keys()].some((k) => p.includes(k))) continue
      for (const sel of offenders(readFileSync(join(SRC, p), 'utf8'))) bad.push(`${p}: ${sel}`)
    }
    expect(bad).toEqual([])
  })

  it('the scanner flags an error rule on the down colour and passes one on the error colour', () => {
    expect(offenders('.saveError { color: var(--danger-ink); }')).toHaveLength(1)
    expect(offenders('.btnDanger:hover { background: var(--loss, #f00); }')).toHaveLength(1)
    expect(offenders('.saveError { color: var(--error-ink); }')).toEqual([])
    expect(offenders('.down { color: var(--danger-ink); }')).toEqual([])
  })
})
