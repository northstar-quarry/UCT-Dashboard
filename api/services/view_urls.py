"""The server's ONE spelling of the site's view URLs (X1 / X7, 2026-12-20).

A notification, an email, a push payload and a bell row all open *a URL*, and the page that
answers it reads the same parameters back. The client's authority is
`app/src/lib/chartDeepLink.js` (`CHART_LINK_PARAMS`, `CHART_ALERT_PARAM`); this module is the
server's copy of the same names, and `tests/test_view_urls.py` derives the client's names from that
file and fails the day the two stop agreeing.

⭐ Owner decision D3 (2026-12-20): a price-alert notification lands on the CHART, with the alert's
line highlighted and the alert editable there: ``/charts?sym=NVDA&alert=<id>``. Before this, every
price alert opened ``/research/NVDA`` and a member who tapped "NVDA crossed $140" had to find the
chart and the alert again by hand.

⛔ ``research_url`` IS THE ALERT'S CLICK-THROUGH KEY, WHATEVER IT POINTS AT. The bell
(`AlertBell.jsx`), Today, the Notebook's notices, the outbound webhooks and every push door read
that one key, and bell rows already stored with ``/research/SYM`` keep working (the route stays).
Renaming the key would mean five readers and a fallback for every stored row; the name is history,
the value is the view.
"""
from __future__ import annotations

from urllib.parse import urlencode

#: The site every universal link names (the AASA in api/routers/well_known.py claims it for the app).
SITE_ORIGIN = "https://uctintelligence.com"

CHARTS_PATH = "/charts"
#: Same names as `CHART_LINK_PARAMS` + `CHART_ALERT_PARAM` in app/src/lib/chartDeepLink.js.
CHART_PARAMS = {"sym": "sym", "tf": "tf"}
CHART_ALERT_PARAM = "alert"
#: The spelling the continuity spec (§3.5) and the native quick actions use; the chart reads it too.
CHART_SYMBOL_ALIAS = "symbol"

#: Bars-API timeframe codes the chart understands (ChartWidget's TF bar + the long ones).
_TF_OK = frozenset({"1", "2", "3", "5", "10", "15", "30", "45", "60", "120", "180", "240",
                    "D", "W", "M", "3M", "6M", "12M"})


def _clean_sym(sym) -> str:
    s = str(sym or "").strip().upper()
    # A ticker, never a path: letters, digits, '.', '-', '^', '/', '=' (BRK.B, BRK-B, ^VIX, BTC/USD, ES=F).
    if not s or len(s) > 24 or s == "MARKET":
        return ""
    if not all(c.isalnum() or c in ".-^/=:" for c in s) or not (s[0].isalnum() or s[0] == "^") or ".." in s:
        return ""
    return s


def chart_url(sym, tf=None, alert_id=None) -> str | None:
    """``/charts?sym=NVDA[&tf=D][&alert=<id>]``, or None when there is no real symbol.

    ``tf`` is kept only when it is a timeframe the chart knows (an unknown one would be ignored by
    the chart anyway; dropping it keeps the member's own timeframe, which is what a price alert,
    which has no timeframe of its own, should do)."""
    s = _clean_sym(sym)
    if not s:
        return None
    q = {CHART_PARAMS["sym"]: s}
    t = str(tf or "").strip()
    if t in _TF_OK:
        q[CHART_PARAMS["tf"]] = t
    a = str(alert_id or "").strip()
    if a and len(a) <= 64 and all(c.isalnum() or c in "-_" for c in a):
        q[CHART_ALERT_PARAM] = a
    return f"{CHARTS_PATH}?{urlencode(q)}"


#: The ticker hub over a page (`?hub=SYM`, `app/src/components/mobile/TickerHubUrlDoor.jsx` HUB_PARAM). A notification
#: has no "current page", so its link names Today (the phone app's home); the bell, Today and the browser
#: notification re-aim it at the page the member is on (`hubLinkHere`, same file), so a tap never leaves it.
HUB_PARAM = "hub"
HUB_HOME = "/today"

#: Lane Y4 (2026-12-20, from Lane Y1): the alerts about a STOCK'S NEWS open the ticker hub (price, chart, news,
#: filings in one sheet) over the member's page instead of sending them to /research/SYM. Price and indicator
#: alerts keep the chart (D3); every other source keeps /research/SYM.
HUB_SOURCES = frozenset({"catalyst_alert", "catalyst_mustknow", "catalyst_digest", "news_match", "document_arrival"})


def hub_url(sym) -> str | None:
    """``/today?hub=NVDA`` (the ticker hub, over Today or the page the member is on), or None when there is no
    real symbol."""
    s = _clean_sym(sym)
    return f"{HUB_HOME}?{urlencode({HUB_PARAM: s})}" if s else None


def research_url(sym) -> str | None:
    """``/research/NVDA`` (the research page), or None when there is no real symbol."""
    s = _clean_sym(sym)
    return f"/research/{s}" if s else None


def absolute(path) -> str | None:
    """The https link for an in-app path (emails, Discord): on a phone with the app installed the
    universal link opens the app, anywhere else the site. None for anything but a same-origin path."""
    if not isinstance(path, str) or not path.startswith("/") or path.startswith("//") or "\\" in path:
        return None
    return SITE_ORIGIN + path
