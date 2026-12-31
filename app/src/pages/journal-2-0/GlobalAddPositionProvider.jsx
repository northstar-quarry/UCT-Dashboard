/**
 * GlobalAddPositionProvider — mount once at the app root.
 *
 * Listens for the `uct:chart-contextmenu` CustomEvent that every
 * StockChart across the dashboard dispatches on right-click (when no
 * explicit onBarContextMenu handler is supplied).
 *
 * Shows that chart's menu (lib/chartMenuGroups.js). "Log open position…" opens
 * the Journal's AddPositionModal with the clicked bar's symbol, close price and
 * date filled in: the same form, and the same POST to /api/j2/positions, as the
 * Journal's own "Log trade".
 *
 * Skipped silently when the user isn't authenticated.
 */

import { useCallback, useEffect, useState } from 'react'
import { settleNoteWrite } from './lib/offline/settleNoteWrite'
import { invalidateNoteViews } from './lib/offline/invalidateNoteViews'
import useGoTo from './components/notebook/useGoTo'
import { notePath } from '../../hooks/useNoteBacklinks'
import useSWR, { useSWRConfig } from 'swr'
import { useAuth } from '../../context/AuthContext'
import { useFlagged } from '../../hooks/useFlagged'
import useTickerTags from '../../hooks/useTickerTags'
import useTagColors from '../../hooks/useTagColors'
import useJ2Settings from './hooks/useJ2Settings'
import { invalidateJournal } from './lib/invalidateJournal'
import { todayET } from './lib/calendar'
import { chartGroups } from './lib/chartMenuGroups'
import { accountForNew } from './lib/tradingMode'
import useJ2SelectedAccount from './hooks/useJ2SelectedAccount'
import AddPositionModal from './components/AddPositionModal'
import { WindowGuard } from './components/Guard'
import ChartContextMenu from '../../components/chart/ChartContextMenu'
import Toast from './components/Toast'
import { openQuickAlert } from '../../alerts2/popBus'

async function postPosition(payload) {
  const res = await fetch('/api/j2/positions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    let msg = `${res.status}`
    try {
      const data = await res.json()
      if (data?.detail) msg = data.detail
    } catch { /* non-JSON body */ }
    throw new Error(msg)
  }
  return res.json()
}

export default function GlobalAddPositionProvider() {
  const { user, loading } = useAuth()
  // Mounted at the app root for EVERY visitor, signed in or not — the public
  // /share/n/:token and /p/:slug pages and the marketing/login/signup pages
  // included. `useJ2Settings`/`useJ2SelectedAccount` (⇒ `/api/j2/settings`,
  // `/api/j2/accounts`) and `useTagColors` (⇒ `/api/auth/preferences`) are all
  // authed-only — a signed-out visitor got three 401s before `authReady`
  // existed. A primitive boolean, never a fresh object/array, so it cannot
  // feed the navigation-freeze class (CLAUDE.md, 2026-09-10): same identity
  // whenever `loading`/`user` haven't changed.
  const authReady = !loading && !!user
  const { settings } = useJ2Settings(authReady)
  const { accountId, accounts } = useJ2SelectedAccount(authReady)
  const { mutate } = useSWRConfig()
  const goTo = useGoTo()
  const { toggle: toggleFlag, isFlagged } = useFlagged()
  const { getTag, setTag, removeTag } = useTickerTags()
  const { tagColors } = useTagColors(authReady)
  const { data: lists, mutate: mutateLists } = useSWR(
    // ⚡ include_items=0: this provider is mounted APP-WIDE, so this fetch is on the
    // shell path of every page — and it only ever reads `wl.id` + `wl.name` to build
    // the "＋ Add to watchlist" submenu below. With items it shipped 553 KB / 4,406
    // rows per page load on the owner's account (2.5-7.6 s measured on prod
    // 2026-08-29); without them it is a few KB. If anything here ever needs a list's
    // SYMBOLS, fetch that list on demand rather than dropping this flag.
    user ? '/api/watchlists?include_items=0' : null,
    (url) => fetch(url, { credentials: 'include' }).then((r) => (r.ok ? r.json() : [])),
    { refreshInterval: 60000, revalidateOnFocus: false },
  )

  const handleAddToList = useCallback(async (listId, sym, name) => {
    try {
      const res = await fetch(`/api/watchlists/${listId}/items`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sym, notes: '' }),
      })
      if (!res.ok) throw new Error(`${res.status}`)       // a refusal is an answer too: it said "Added" for one
      mutateLists()
      setToast({ message: `Added ${sym} to ${name}.`, tone: 'success' })
    } catch (e) {
      console.error('Failed to add to watchlist:', e)
      setToast({ message: "Couldn't add it to that list. Nothing was changed. Try again.", tone: 'error' })
    }
  }, [mutateLists])

  const [menu, setMenu] = useState(null)       // { clientX, clientY, sym, bar, barDay }
  const [prefill, setPrefill] = useState(null) // { symbol, entryPrice, entryDate }
  const [toast, setToast] = useState(null)

  // Listen for chart right-click events dispatched by StockChart.
  useEffect(() => {
    if (loading) return
    const onEvt = (e) => {
      // Skip when not logged in — no Journal 2.0 account to write into.
      if (!user) return
      const d = e.detail || {}
      if (!d.sym || !d.bar) return
      setMenu({
        clientX: d.clientX,
        clientY: d.clientY,
        sym: d.sym,
        bar: d.bar,
        barDay: d.barDay,
        getScreenshotBlob: d.getScreenshotBlob,
        sections: Array.isArray(d.sections) ? d.sections : [],
        clickPrice: Number.isFinite(d.clickPrice) ? d.clickPrice : null,
        currentPrice: Number.isFinite(d.currentPrice) ? d.currentPrice : null,
        // The chart element the menu opened on: Escape and a pick give focus back
        // to its region (ChartContextMenu `returnFocusTo`).
        opener: d.opener && typeof d.opener.closest === 'function' ? d.opener : null,
      })
    }
    // ...and the chart says when its ticker moved: the menu's price, bar and drawing rows were the last one's
    const onClose = (e) => { const { opener } = e.detail || {}; setMenu((m) => (m && m.opener === opener ? null : m)) }
    window.addEventListener('uct:chart-contextmenu', onEvt)
    window.addEventListener('uct:chart-contextmenu-close', onClose)
    return () => {
      window.removeEventListener('uct:chart-contextmenu', onEvt)
      window.removeEventListener('uct:chart-contextmenu-close', onClose)
    }
  }, [loading, user])

  const handleAddFromBar = useCallback(() => {
    if (!menu) return
    setPrefill({
      symbol: menu.sym,
      entryPrice: menu.bar.c,
      entryDate: menu.barDay,   // (the trading day of that close, by the chart: chart/candleDay.js)
      // Pass bar OHLC so AddPositionModal can compute chart-aware stops
      // (bar_low_high mode uses the clicked bar's low/high directly).
      barLow: menu.bar.l,
      barHigh: menu.bar.h,
    })
  }, [menu])

  const handleSaveToNotebook = useCallback(async () => {
    if (!menu) return
    const ticker = menu.sym
    const today = todayET()     // the trading day: by UTC an evening's note was dated tomorrow

    // Capture the chart screenshot up front (synchronous-ish; needs canvas
    // pixels before we navigate away). If anything fails, fall through
    // without a hero — note still gets created.
    let heroBlob = null
    if (typeof menu.getScreenshotBlob === 'function') {
      try {
        heroBlob = await menu.getScreenshotBlob()
      } catch (e) {
        console.warn('chart screenshot failed', e)
      }
    }

    try {
      const res = await fetch('/api/j2/notes', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: ticker ? `${ticker} — ${today}` : `Note — ${today}`,
          ticker: ticker || null,
        }),
      })
      if (!res.ok) throw new Error(`${res.status}`)
      const body = await res.json()
      const noteId = body.note.id

      // Upload hero in parallel-ish with the navigate. If it fails, the
      // note still exists — user can upload a hero manually.
      if (heroBlob) {
        try {
          const fd = new FormData()
          fd.append('file', heroBlob, `${ticker || 'chart'}-${today}.png`)
          const heroRes = await fetch(`/api/j2/notes/${noteId}/hero`, {
            method: 'POST', credentials: 'include', body: fd,
          })
          // ⛔ Same door as HeroImagePicker, reached from position creation.
          // ⛔ GATED ON `ok` LIKE EVERY OTHER DOOR. A failed upload advanced
          // nothing, so there is no revision to land — `settleNoteWrite` would
          // correctly record nothing either way, but a door that reads
          // differently from its thirteen siblings is the one a later reader
          // copies wrongly.
          if (heroRes.ok) await settleNoteWrite(noteId, heroRes)
        } catch (e) {
          console.warn('hero upload failed', e)
        }
      }

      invalidateNoteViews({ tags: true })
      goTo(notePath(noteId))      // an in-app step: it loaded the whole app again
    } catch (e) {
      console.error('Failed to create note:', e)
      setToast({ message: "Couldn't create the note. Nothing was saved. Try again.", tone: 'error' })
    }
  }, [menu, goTo])

  const handleCreate = useCallback(async (payload) => {
    const acctId = payload.accountId || accountId || accountForNew('share', accounts)?.id || null
    const created = await postPosition({ ...payload, accountId: acctId })
    await invalidateJournal(mutate)
    const acctName = accounts.find((a) => a.id === acctId)?.name
    setToast({
      message: `Added ${payload.symbol} ${payload.side.toLowerCase()} to ${acctName || 'account'}`,
      tone: 'success',
    })
    // Wave 3 (Thesis-Trade Link): AddPositionModal's post-create linking step
    // needs the real persisted position id, which only exists after this
    // resolves — see AddPositionModal.jsx's handleSave.
    return created
  }, [mutate, accountId, accounts])

  // Nothing to render when logged out or auth still resolving.
  if (loading || !user) return null

  // Compose the menu: what was pressed (the price, the chart or one of its panes, from StockChart) → the symbol
  // (owned here) → the view (reset, legend, drawings, settings).
  let regionSections = chartGroups((menu?.sections || []).filter((s) => s.id !== 'view'))
  const viewSections = (menu?.sections || []).filter((s) => s.id === 'view').map((s) => ({ title: 'View', ...s }))

  // "Set alert at $X" lives here (needs auth + createAlert). Merge it into the
  // price-actions section that StockChart emits alongside "Draw line at $X".
  if (menu?.clickPrice != null) {
    const p = menu.clickPrice
    const fmt = p >= 1 ? p.toFixed(2) : p.toFixed(4)
    // Alerts v2: "Add alert at $X…" opens the quick alert popup (level from the click, a template for the rest).
    const alertItem = {
      id: 'set-alert',
      label: `Add alert at $${/* privacy: alert price level */ fmt}…`,
      onSelect: () => openQuickAlert({ sym: menu.sym, price: p, currentPrice: menu.currentPrice, x: menu.clientX, y: menu.clientY, digits: p >= 1 ? 2 : 4 }),
    }
    const idx = regionSections.findIndex((s) => s.id === 'priceactions')
    if (idx >= 0) {
      regionSections = regionSections.map((s, i) => i === idx ? { ...s, items: [...s.items, alertItem] } : s)
    } else {
      regionSections = [{ id: 'priceactions', title: `At $${/* privacy: alert price level */ fmt}`, items: [alertItem] }, ...regionSections]
    }
  }

  // The symbol: put it in the Journal, flag it, tag it, add it to a watchlist.
  const sym = (menu?.sym || '').toUpperCase()
  const currentTag = sym ? getTag(sym) : null
  const tickerSection = {
    id: 'ticker',
    title: sym,
    items: [
      { id: 'add', label: 'Log open position…', onSelect: handleAddFromBar },
      { id: 'note', label: 'Save to Notebook', onSelect: handleSaveToNotebook },
      { id: 'flag', label: 'Flag', kind: 'toggle', checked: isFlagged(sym), onSelect: () => toggleFlag(sym) },
      {
        id: 'tag', label: 'Tag', kind: 'submenu', value: (tagColors || []).find((tc) => tc.key === currentTag)?.label,
        submenu: [
          ...(tagColors || []).map((tc) => ({
            id: 'tag-' + tc.key, label: tc.label, swatch: tc.hex, kind: 'choice', checked: currentTag === tc.key,
            onSelect: () => (currentTag === tc.key ? removeTag(sym) : setTag(sym, tc.key)),
          })),
          currentTag ? { id: 'tag-clear', label: 'Clear tag', onSelect: () => removeTag(sym) } : null,
        ].filter(Boolean),
      },
      {
        id: 'addlist', label: 'Add to watchlist', kind: 'submenu',
        submenu: Array.isArray(lists) && lists.length
          ? lists.map((wl) => ({ id: 'wl-' + wl.id, label: wl.name, onSelect: () => handleAddToList(wl.id, sym, wl.name) }))
          : [{ id: 'wl-none', label: 'No watchlists yet', disabled: true, onSelect: () => {} }],
      },
    ],
  }

  const menuSections = [
    ...regionSections,
    tickerSection,
    ...viewSections,
  ]

  // It stands at the app's root, outside every page's guard: without its own, a fault in the form or the menu blanked the whole app.
  return (
    <>
      <WindowGuard open={menu || prefill} onClose={() => { setMenu(null); setPrefill(null) }}>
      <ChartContextMenu
        open={!!menu}
        x={menu?.clientX || 0}
        y={menu?.clientY || 0}
        sections={menuSections}
        onClose={() => setMenu(null)}
        ariaLabel={sym ? `Chart actions for ${sym}` : 'Chart actions'}
        returnFocusTo={menu?.opener || null}
      />

      {prefill && settings && (
        <AddPositionModal
          settings={settings}
          prefill={prefill}
          onSave={handleCreate}
          onClose={() => setPrefill(null)}
          accountName={(accounts.find((a) => a.id === accountId) || accountForNew('share', accounts))?.name}
        />
      )}
      </WindowGuard>

      <Toast
        message={toast?.message}
        tone={toast?.tone}
        onDismiss={() => setToast(null)}
      />
    </>
  )
}
