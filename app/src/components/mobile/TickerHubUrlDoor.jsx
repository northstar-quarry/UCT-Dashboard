// X7 (2026-12-20): `?hub=NVDA` on ANY page opens the ticker hub (TickerHubSheet) over that page — the URL a
// notification, a widget or a shared link uses for "show me this stock" without leaving where the member is
// (catalyst, news and filing alerts; continuity spec §3.5). The param is a one-shot instruction: applied through
// the hub's own `openTicker`, then stripped (replace, so Back never re-opens it), like the chart's deep link.
// Same everywhere: the hub is a modal at desktop width and a bottom sheet on touch (Sheet.jsx).
import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useTickerHub } from './TickerHubContext'
// The param's spelling and its pure helpers live in lib/hubLink.js (no React: the top bar's bell uses them too).
import { HUB_PARAM, readHubParam, setHubAlertReader, stripHubParam } from '../../lib/hubLink'
// Lane SH: `&alert=above:150` (Siri's "Set a price alert") opens the hub's alert form filled in; never creates one.
import { handToOpenHub, hubAlertReader, readHubAlert, stripHubAlert } from '../../lib/hubAlert'

// Installed as this module loads (the app shell's lazy ContinuityHost, every page): from then on an open hub registers
// itself with the reader (lib/hubAlert.js), so a request for the ticker it already shows can be handed to it.
setHubAlertReader(hubAlertReader(null))

export default function TickerHubUrlDoor() {
  const { openTicker } = useTickerHub()
  const location = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    if (!new URLSearchParams(location.search).has(HUB_PARAM)) return
    const sym = readHubParam(location.search)
    const alert = sym ? readHubAlert(location.search) : null
    const take = hubAlertReader(alert && { sym, ...alert })
    setHubAlertReader(take)
    if (sym) openTicker(sym)
    // the hub already open on this ticker re-renders nothing, so its own effect would never see the request (Lane FU)
    if (alert) handToOpenHub(take, sym)
    navigate({ pathname: location.pathname, search: stripHubAlert(stripHubParam(location.search)), hash: location.hash },
      { replace: true, state: location.state })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key])
  return null
}
