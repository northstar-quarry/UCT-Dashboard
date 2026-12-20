// X7 (2026-12-20): `?hub=NVDA` on ANY page opens the ticker hub (TickerHubSheet) over that page — the URL a
// notification, a widget or a shared link uses for "show me this stock" without leaving where the member is
// (catalyst, news and filing alerts; continuity spec §3.5). The param is a one-shot instruction: applied through
// the hub's own `openTicker`, then stripped (replace, so Back never re-opens it), like the chart's deep link.
// Same everywhere: the hub is a modal at desktop width and a bottom sheet on touch (Sheet.jsx).
import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useTickerHub } from './TickerHubContext'

export const HUB_PARAM = 'hub'
const TICKER_RE = /^[A-Z0-9^][A-Z0-9.\-^/=]{0,14}$/

/** The ticker a query string asks the hub for, or null. Pure. */
export function readHubParam(search) {
  const s = (new URLSearchParams(String(search || '')).get(HUB_PARAM) || '').trim().toUpperCase()
  return TICKER_RE.test(s) ? s : null
}

/** The same query string without the instruction. Pure. */
export function stripHubParam(search) {
  const p = new URLSearchParams(String(search || ''))
  p.delete(HUB_PARAM)
  const q = p.toString()
  return q ? `?${q}` : ''
}

export default function TickerHubUrlDoor() {
  const { openTicker } = useTickerHub()
  const location = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    if (!new URLSearchParams(location.search).has(HUB_PARAM)) return
    const sym = readHubParam(location.search)
    if (sym) openTicker(sym)
    navigate({ pathname: location.pathname, search: stripHubParam(location.search), hash: location.hash },
      { replace: true, state: location.state })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key])
  return null
}
