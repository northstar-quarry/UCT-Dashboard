// Wave 10 lane FX -- proof walk wk-7bd834b9f clause 6c ("app chrome covers Notebook controls at rest"). At 390px this card was
// the last one in Settings -> Connections, and its "Connect" button landed directly under the app-wide voice widget
// (GlobalVoiceLayer's `.wrap`, fixed bottom-right: bottom:16px + 64px tall = an 80px zone).
//
// The card then kept 100px of empty room at its end. Other cards follow it now, so its last row always scrolls clear of the
// widget and that room was an empty band in the middle of the page. This rail holds the reason: a card that always draws, and
// is taller than the widget's zone, stands behind it.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(process.cwd(), 'src', 'pages')
const read = (...p) => readFileSync(join(SRC, ...p), 'utf8')

/** The cards of Settings, Connections, in their order: [[id, component], ...]. */
function order(settings) {
  const [, list] = /\n {4}connections: \[([\s\S]*?)\n {4}\],/.exec(settings)
  return [...list.replace(/\/\/.*$/gm, '').matchAll(/card\('(\w+)', <(\w+) \/>\)/g)].map((m) => [m[1], m[2]])
}
const alwaysDraws = (src) => !/return null/.test(src.slice(src.indexOf('export default function')))

describe('the last row of Connected apps scrolls clear of the voice widget', () => {
  it('a card that always draws comes after it', () => {
    const cards = order(read('Settings.jsx'))
    const at = cards.findIndex(([, name]) => name === 'ConnectedAppsCard')
    expect(at).toBeGreaterThanOrEqual(0)
    const after = cards.slice(at + 1).map(([, name]) => name)
    expect(after).toContain('BrowserCaptureCard')
    expect(alwaysDraws(read('journal-2-0', 'components', 'BrowserCaptureCard.jsx'))).toBe(true)
  })

  it('and the card keeps no empty band of its own', () => {
    const css = read('journal-2-0', 'components', 'connectors', 'ConnectedAppsCard.module.css')
    expect(css).toMatch(/\.section \{/)
    expect(css).not.toMatch(/padding-bottom/)
  })

  it('control: the scan reads the order, and sees a card that may draw nothing', () => {
    expect(order("\n    connections: [\n      card('a', <A />),\n      // card('b', <B />),\n      card('c', <C />),\n    ],")).toEqual([['a', 'A'], ['c', 'C']])
    expect(alwaysDraws(read('journal-2-0', 'components', 'SharingCard.jsx'))).toBe(false)
  })
})
