// (2026-12-02, key-task census of the owner board) THE BOARD'S OWN SAVES RENDER NO SHARED READER.
// The board saves its layout and its linked tickers while the member works; each save is an optimistic update of the
// preferences cache, and every unkeyed reader on the page rendered again for it. usePlacedTheme alone is called by nearly
// every widget. These are the real hooks over the real usePreferences (no mock of either):
//   KS1 (red first) a save of the board's layout and of its linked tickers renders none of the shared readers
//   KS2 NON-VACUITY, per reader: a save of its own key renders it, with the new value where it returns one
//   KS3 AlertBell (the shell's bell, on every page) renders for neither save; since Alerts v2 (2026-12-28) it reads no
//       sound preference (the ring is the center alert's), so not even the sound keys render it. It reads only
//       alert_center_settings (the member's Inbox choices, 2026-12-29).
// usePreferences.keyedConsumers.test.js holds the other half: every reader on /charts names its keys (KC3), and reads
// no key it does not name (KC1).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { Profiler } from 'react'
import { render, act, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import usePreferences from './usePreferences'
import usePlacedTheme from './usePlacedTheme'
import useSavedColors from './useSavedColors'
import useTagColors from './useTagColors'
import useMyTickers from './useMyTickers'
import useAppFocus from './useAppFocus'
import useHubSettings from '../hub/useHubSettings'
import { useWatchlistTemplates } from '../pages/watchlist/watchlistTemplates'
import AlertBell from '../components/AlertBell'

let server
beforeEach(() => {
  server = { theme: 'oled', chart_saved_colors: '["#111111"]', charts_workspace_layout: '{"widgets":[]}', charts_workspace_groups: '{"A":"AAPL"}' }
  global.fetch = vi.fn(async (url, init) => {
    if (init && init.method === 'POST') {
      const body = JSON.parse(init.body || '{}')
      if (body.key) server[body.key] = body.value
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({ ok: true }) }
    }
    if (String(url).includes('/api/auth/preferences')) return { ok: true, status: 200, headers: new Headers(), json: async () => ({ ...server }) }
    return { ok: false, status: 404, headers: new Headers(), json: async () => ({}) }
  })
})
afterEach(() => { vi.restoreAllMocks(); delete global.fetch })

const renders = {}
const seen = {}
const probe = (id, useIt) => function Probe() {
  seen[id] = useIt()
  renders[id] = (renders[id] || 0) + 1
  return null
}
// each: the hook, its own key, a value to save for it
const READERS = {
  placedTheme: { use: () => usePlacedTheme(), key: 'theme', value: 'light' },
  savedColors: { use: () => useSavedColors().savedColors, key: 'chart_saved_colors', value: '["#222222"]' },
  tagColors: { use: () => useTagColors().tagColors, key: 'tag_labels', value: '{"red":"Mine"}' },
  myTickers: { use: () => useMyTickers({ enabled: false }), key: 'calendar_mystocks_sources', value: '["watchlists"]' },
  hubSettings: { use: () => useHubSettings().settings, key: 'joystick_hub', value: '{"enabled":true}' },
  watchlistTemplates: { use: () => useWatchlistTemplates().templates, key: 'watchlist_templates', value: '[{"id":"t1","name":"One"}]' },
}
const PROBES = Object.entries(READERS).map(([id, r]) => [id, probe(id, r.use)])
// the page's ticker focus reads the linked tickers themselves: quiet for the layout save only
const FocusProbe = probe('appFocus', () => useAppFocus().symbol)

let writer = null
function Writer() {
  writer = usePreferences(true, { keys: ['notebook_tours'] })
  return null
}
let plain = 0
function PlainReader() { usePreferences(); plain++; return null }
let bell = 0

function mountAll() {
  const map = new Map()
  return render(
    <MemoryRouter>
      <SWRConfig value={{ provider: () => map }}>
        {PROBES.map(([id, P]) => <P key={id} />)}
        <FocusProbe />
        <Profiler id="bell" onRender={() => { bell++ }}><AlertBell /></Profiler>
        <PlainReader />
        <Writer />
      </SWRConfig>
    </MemoryRouter>,
  )
}
const counts = () => ({ ...renders, bell })
const save = (key, value) => act(async () => { await writer.setPref(key, value) })

describe('the board saves render no shared reader of the preferences', () => {
  it('KS1 (red first) a save of the layout, then of the linked tickers', async () => {
    mountAll()
    await waitFor(() => expect(seen.savedColors).toEqual(['#111111']))
    const before = counts(), p0 = plain
    await save('charts_workspace_layout', '{"widgets":[],"v":2}')
    expect(plain, 'NON-VACUITY: the unkeyed reader saw the save').toBeGreaterThan(p0)
    expect(counts(), 'a reader rendered for the layout save').toEqual(before)
    const p1 = plain
    await save('charts_workspace_groups', '{"A":"MSFT"}')
    expect(plain).toBeGreaterThan(p1)
    expect(seen.appFocus, 'NON-VACUITY: the reader of the linked tickers took the new one').toBe('MSFT')
    const after = counts()
    expect({ ...after, appFocus: before.appFocus }, 'a reader rendered for the linked-ticker save').toEqual(before)
  })

  for (const [id, r] of Object.entries(READERS)) {
    it(`KS2 ${id} renders for a save of its own key (${r.key})`, async () => {
      mountAll()
      await waitFor(() => expect(seen.savedColors).toEqual(['#111111']))
      const n = renders[id]
      await save(r.key, r.value)
      expect(renders[id], `${id} did not render for ${r.key}`).toBeGreaterThan(n)
    })
  }

  it('KS2b the values arrive: the theme a widget is placed in, and a saved colour', async () => {
    mountAll()
    await waitFor(() => expect(seen.savedColors).toEqual(['#111111']))
    await save('chart_saved_colors', '["#222222"]')
    expect(seen.savedColors).toEqual(['#222222'])
    await save('watchlist_templates', '[{"id":"t1","name":"One"}]')
    expect(seen.watchlistTemplates.map((t) => t.name)).toEqual(['One'])
  })

  it('KS3 AlertBell renders for no preference save, the old sound keys included', async () => {
    mountAll()
    await waitFor(() => expect(seen.savedColors).toEqual(['#111111']))
    const n = bell
    await save('alert_sound', 'off')
    await save('alert_sound_type', 'bell')
    expect(bell).toBe(n)
  })
})
