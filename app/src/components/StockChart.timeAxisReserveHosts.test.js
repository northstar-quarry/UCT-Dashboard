// (2026-11-28, the tab-click CPU profile) StockChart reads `--time-axis-min-height` only under a host in
// TIME_AXIS_RESERVE_HOSTS (readTimeAxisMinHeight). This rail holds the stylesheets to it: every rule in app/src that
// declares the reserve is scoped by one of those host markers, or is a class whose element carries
// `data-axis-reserve-host` (named below with the JSX file that marks it). A new stylesheet declaring a reserve anywhere
// else would be read as 0, silently; this test names it instead.
//   H1 (red first) every declaration of the reserve sits under a reserve host
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TIME_AXIS_RESERVE_HOSTS } from './StockChart'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
// a class whose element is marked with data-axis-reserve-host, and the JSX that marks it
const MARKED_CLASSES = [{ css: 'pages/study/DrillPlayer.module.css', selector: '.chartBox', jsx: 'pages/study/DrillPlayer.jsx', cls: 'styles.chartBox' }]

function cssFiles(dir) {
  const out = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...cssFiles(p))
    else if (e.name.endsWith('.css')) out.push(p)
  }
  return out
}
/** [{ selector, file }] for every rule body that declares the reserve (comments stripped; nested @media walked). */
function reserveRules(text) {
  const src = text.replace(/\/\*[\s\S]*?\*\//g, '')
  const out = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m
  while ((m = re.exec(src))) {
    if (/--time-axis-min-height\s*:/.test(m[2])) out.push(m[1].trim().replace(/^@media[^{]*$/, '').trim())
  }
  return out
}

describe('the time-axis reserve is declared only under a reserve host', () => {
  it('H1 (red first) every declaration of --time-axis-min-height sits under a host StockChart reads it under', () => {
    const markers = TIME_AXIS_RESERVE_HOSTS.split(',').map((s) => s.trim().replace(/^\[|\]$/g, ''))
    const found = []
    for (const f of cssFiles(SRC)) {
      const rel = path.relative(SRC, f).split(path.sep).join('/')
      for (const sel of reserveRules(fs.readFileSync(f, 'utf8'))) {
        found.push(rel)
        const byMarker = markers.some((mk) => sel.includes(mk))
        const marked = MARKED_CLASSES.find((c) => c.css === rel && sel === c.selector)
        expect(byMarker || !!marked, `${rel}: '${sel}' declares the reserve outside every reserve host`).toBe(true)
        if (marked) {
          const jsx = fs.readFileSync(path.join(SRC, marked.jsx), 'utf8')
          const at = jsx.indexOf(marked.cls)
          expect(at, `${marked.jsx} no longer renders ${marked.cls}`).toBeGreaterThan(-1)
          expect(jsx.slice(at, at + 600).includes('data-axis-reserve-host'), `${marked.jsx}: ${marked.cls} lost data-axis-reserve-host`).toBe(true)
        }
      }
    }
    expect(found.length, 'NON-VACUITY: the reserve is declared somewhere').toBeGreaterThanOrEqual(3)
  })
})
