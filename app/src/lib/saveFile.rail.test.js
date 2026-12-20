// ⛔ ONE DOWNLOAD DOOR (iOS app program PR-11). WKWebView ignores `<a download>`, so a download
// written as an anchor does nothing in the iOS app. Every file the site saves goes through
// lib/saveFile.js; this fails on a `download=` / `.download =` anywhere else in app/src.
// ALLOWLIST: the files not migrated yet, each with why. It may only SHRINK: an entry whose file no
// longer has a download fails too, so a migration removes its line in the same change.
import { describe, expect, it } from 'vitest'

const SOURCES = import.meta.glob(['../**/*.{js,jsx}', '!../**/*.test.{js,jsx}', '!../**/__tests__/**'],
  { query: '?raw', import: 'default', eager: true })

const DOOR = './saveFile.js'
const PATTERN = /\.download\s?=|download=/

const ALLOWLIST = {
  '../components/StockChart.jsx': 'chart PNG from a data: URL inside the 11k-line chart; next pass',
  '../components/voice/VoiceSessionsPanel.jsx': 'admin voice-session trace (admin only)',
  '../pages/Admin.jsx': 'admin only (spec: exempt)',
  '../pages/ModelBook.jsx': 'chart PNG from a data: URL; next pass',
  '../pages/OptionsFlow.jsx': 'partner-owned file (rebase-safe edits only); watchlist PNG; next pass with the partner',
  '../pages/OptionsFlow_admin.jsx': 'admin only (spec: exempt)',
  '../pages/breadth/v2/BreadthChartsV2.jsx': 'chart PNG from a data: URL; next pass',
  '../pages/charts/mobile/MobileChartsApp.jsx': 'a File the member picked, handed back; next pass',
  '../pages/formulas/referenceDownload.js': 'injected-environment helper with its own tests; next pass',
  '../pages/journal-2-0/components/notebook/DocumentPreviewSheet.jsx': 'an attachment link (server URL); next pass via saveUrl',
  '../pages/journal-2-0/components/notebook/NoteEditorPage.jsx': 'comments only: TipTap emits download= on attachment links (the shell opens them)',
  '../pages/journal-2-0/lib/exportNote.js': 'note image export; next pass',
}

const offenders = () => Object.entries(SOURCES)
  .filter(([p, src]) => p !== DOOR && PATTERN.test(src))
  .map(([p]) => p)
  .sort()

describe('saveFile is the one download door', () => {
  it('CONTROL: the glob reads the tree and the door itself matches the pattern', () => {
    expect(Object.keys(SOURCES).length).toBeGreaterThan(500)
    expect(PATTERN.test(SOURCES[DOOR])).toBe(true)
  })

  it('no download outside lib/saveFile.js except the allowlist', () => {
    expect(offenders().filter((p) => !(p in ALLOWLIST))).toEqual([])
  })

  it('the allowlist only shrinks: every entry still has a download', () => {
    const now = new Set(offenders())
    expect(Object.keys(ALLOWLIST).filter((p) => !now.has(p))).toEqual([])
  })
})
