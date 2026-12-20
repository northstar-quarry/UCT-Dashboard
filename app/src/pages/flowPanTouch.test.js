// QA pass 1 (2026-12-20), changed-surface gate debt: in the iPad app the whole page panned sideways on /live-massive
// (354 px: the 17-column tape) and /options-flow (148 px: the root's zoom:1.18). On a device without hover the tape
// pans in its own box with the header row mirroring it, and Options Flow drops the magnification. Measured on
// production with the CSS injected: <main> pan 349 -> 0 and 144 -> 0 at 1032 and 1376.
// ⛔ Structural: jsdom applies no stylesheet; the gate (tools/mobile_changed_surface.py) measures the rendered page.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (f) => readFileSync(join(process.cwd(), 'src', 'pages', f), 'utf8').replace(/\r\n/g, '\n')
const flat = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')

describe('wide flow tables pan in their own box on touch, not the page', () => {
  it('Live Flow: the tape scrolls itself and the header row follows it', () => {
    const css = flat(read('LiveFlowMassive.mobile.css'))
    expect(css).toMatch(/@media \(hover: none\) and \(min-width: 641px\) \{ \.lfm-mroot \.lfm-tape \{ overflow-x: auto;[^}]*\} \.lfm-mroot \.lfm-headpan \{ overflow: hidden; \} \}/)
    const jsx = read('LiveFlowMassive.jsx')
    expect(jsx.match(/<div className="lfm-tape" onScroll=\{syncHeadPan\}>/g)).toHaveLength(2)
    expect(jsx).toContain('<div className="lfm-headpan" ref={headPanRef}>')
    expect(jsx).toContain('headPanRef.current.scrollLeft = e.currentTarget.scrollLeft')
  })

  it('Options Flow: no magnification on a touch screen', () => {
    expect(flat(read('OptionsFlow.mobile.css'))).toMatch(/@media \(hover: none\) \{ \.of-mroot \{ zoom: 1 !important; \} \}/)
  })
})
