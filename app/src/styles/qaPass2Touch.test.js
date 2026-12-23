// QA pass 2 (2026-12-21): the last small touch targets the App Store QA pass found, and the decisions the owner made
// about them. Each is a hit area (what is drawn does not move) or a floor on a control that was already 44 px tall.
// ⛔ Structural: jsdom applies no stylesheet. The rendered sizes were measured on production in WebKit app emulation
// (Lane V harness: reports/.../qa-pass-1/scripts); these rails keep the rules from being dropped.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const css = (f) => readFileSync(join(process.cwd(), 'src', f), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')
const touchBlocks = (s) => [...s.matchAll(/@media \(max-width: 1024px\) \{((?:[^{}]|\{[^{}]*\})*)\}/g)].map((m) => m[1]).join(' ')

describe('touch hit areas, QA pass 2', () => {
  it('watchlist: header sort cells fill a 44 px row; Columns and "‹ Lists" get 44x44 hit areas', () => {
    const t = touchBlocks(css('pages/Watchlists.module.css'))
    expect(t).toMatch(/\.gridHead \{ min-height: var\(--tap-min\); \}/)
    expect(t).toMatch(/\.gridHead > \.hSym, \.gridHead > \.hCol \{ align-self: stretch; min-height: var\(--tap-min\); \}/)
    expect(t).toMatch(/\.pickHeader \{ min-height: var\(--tap-min\); \}/)
    expect(t).toMatch(/\.hAddCol::after, \.pickBackBtn::after \{ content: ''; position: absolute;[^}]*width: max\(100%, var\(--tap-min\)\); height: var\(--tap-min\);/)
  })

  it('on a screen with no hover, Columns sits above the mouse-only column-resize handle that hid part of its hit area', () => {
    const s = css('pages/Watchlists.module.css')
    const z = Number((s.match(/\.gridDivider \{[^}]*z-index: (\d+);/) || [])[1])
    const block = (s.match(/@media \(max-width: 1024px\) and \(hover: none\) \{ \.hAddCol \{ z-index: (\d+); \} \}/) || [])[1]
    expect(z).toBeGreaterThan(0)
    expect(Number(block)).toBeGreaterThan(z)
    // the handle is mouse-only: if it ever learns touch, this trade must be looked at again
    expect(readFileSync(join(process.cwd(), 'src/pages/Watchlists.jsx'), 'utf8')).toMatch(/className=\{styles\.gridDivider\}[\s\S]{0,120}onMouseDown=/)
    expect(readFileSync(join(process.cwd(), 'src/pages/Watchlists.jsx'), 'utf8')).not.toMatch(/className=\{styles\.gridDivider\}[\s\S]{0,200}on(Pointer|Touch)Start|className=\{styles\.gridDivider\}[\s\S]{0,200}onPointerDown/)
  })

  it('the Floor agreement: the inline Terms link gets a 44 px hit area', () => {
    expect(touchBlocks(css('pages/community/Community.module.css'))).toMatch(/\.ackText a::after \{ content: ''; position: absolute;[^}]*height: var\(--tap-min\);/)
  })

  it('Report sheet: "Also block this member" is a 44 px label row that wraps its checkbox', () => {
    expect(css('components/community/ReportSheet.module.css')).toMatch(/\.blockRow \{[^}]*min-height: var\(--tap-min, 44px\);/)
    const jsx = readFileSync(join(process.cwd(), 'src/components/community/ReportSheet.jsx'), 'utf8')
    expect(jsx).toMatch(/<label className=\{styles\.blockRow\}>\s*<Checkbox[\s\S]*?\/>\s*<span>Also block this member<\/span>\s*<\/label>/)
  })

  it('the docked orb dot keeps its 24 px look and gets a 44 px-tall hit area anchored at its left edge, clear of More', () => {
    const t = touchBlocks(css('components/voice/FloatingOrb.module.css'))
    expect(t).toMatch(/\.orbCluster\.tuckedRight\.tuckDock \{ transform: translate\(10px, var\(--orb-dock-y\)\) scale\(0\.375\); \}/)
    expect(t).toMatch(/\.orbCluster\.tuckedRight\.tuckDock \.orb::after \{ content: ''; position: absolute; left: 0; top: 50%; width: calc\(var\(--tap-min, 44px\) \/ 0\.375\); height: calc\(var\(--tap-min, 44px\) \/ 0\.375\);/)
  })

  it('Options Flow on a touch screen: the segment buttons have a 44 px width floor too', () => {
    expect(touchBlocks(css('pages/OptionsFlow.mobile.css'))).toMatch(/\.of-mroot \.of-chiprow > button, \.of-mroot \.of-chiprow-wrap > button, \.of-mroot \.of-chiprow-seg > button \{ min-width: var\(--tap-min, 44px\); \}/)
  })
})

describe('search rows say what a tap does on touch', () => {
  afterEach(() => vi.unstubAllGlobals())
  const row = { kind: 'ticker', ticker: 'NVDA', name: 'NVIDIA' }
  it('no Ctrl or Cmd on a screen without hover', async () => {
    vi.stubGlobal('matchMedia', (q) => ({ matches: q === '(hover: none)', media: q, addEventListener() {}, removeEventListener() {} }))
    const { rowAriaLabel } = await import('../components/CommandPalette')
    expect(rowAriaLabel(row)).toBe('NVDA — NVIDIA. Opens Research.')
  })
  it('a mouse keeps the keyboard hint', async () => {
    vi.stubGlobal('matchMedia', (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }))
    const { rowAriaLabel } = await import('../components/CommandPalette')
    expect(rowAriaLabel(row)).toBe('NVDA — NVIDIA. Enter for Research, Ctrl or Cmd Enter for Ask the UCT Agent, Right arrow to flag or set an alert.')
  })
})
