"""X7 (2026-12-20): every meaningful view has a URL, and this rail fails the day one loses it.

Push notifications, emails, the bell, widgets, Spotlight, App Intents, Handoff and "pick up where you
left off" all open *a URL* (continuity analysis §3.5). A view whose URL quietly stops working is a
notification that lands on the wrong screen, and nothing else would notice. For every row of the
contract below this checks, statically:

1. the PATH is a route in App.jsx's route table (a route that is gone 404s into NotFound);
2. the PARAMS are read where the view is drawn (the reader named on the row still reads them);
3. the URL stays inside what the phone apps claim (the iPhone AASA and Android 15+ Dynamic App Links,
   both in `api/routers/well_known.py`; the Android manifest claims the whole host), while purchase and
   marketing paths stay OUT of the app;
4. the server's spelling of the chart link (`api/services/view_urls.py`) equals the client's
   (`app/src/lib/chartDeepLink.js`), and what the alert producers send resolves to a contract row.

What a URL opens once loaded (the alert card, the hub sheet, the scrolled section) is tested beside
each door in vitest: `chartDeepLink.test.js`, `ChartsWorkspace.routeLayer.test.jsx` (RL6),
`AlertSpotlightCard.test.jsx`, `TickerHubUrlDoor.test.jsx`, `wireLink.test.js`, `AlertsCenter.test.jsx`.
"""
from __future__ import annotations

import fnmatch
import re
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

import pytest

from api.routers import well_known
from api.services import view_urls
from api.services import watchlist_alert_service as wls

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "app" / "src"


def _read(rel: str) -> str:
    return (SRC / rel).read_text(encoding="utf-8")


def _strip_js_comments(code: str) -> str:
    code = re.sub(r"/\*.*?\*/", "", code, flags=re.S)
    return "\n".join(re.sub(r"(^|[^:'\"])//.*$", r"\1", ln) for ln in code.split("\n"))


# ── the contract ────────────────────────────────────────────────────────────────────────────────
# (view, example URL, [(file under app/src, regex that must match its CODE: the reader)])
VIEWS = [
    ("chart at symbol + timeframe", "/charts?sym=NVDA&tf=D",
     [("lib/chartDeepLink.js", r"\.get\(CHART_LINK_PARAMS\.sym\)"),
      ("pages/charts/ChartsWorkspace.jsx", r"readChartsLink\(")]),
    ("chart, contract spelling", "/charts?symbol=NVDA&tf=D",
     [("lib/chartDeepLink.js", r"\.get\(CHART_SYMBOL_ALIAS\)")]),
    ("chart with an alert highlighted (X1, D3)", "/charts?sym=NVDA&alert=a1b2c3d4e5f6",
     [("lib/chartDeepLink.js", r"\.get\(CHART_ALERT_PARAM\)"),
      ("pages/charts/ChartsWorkspace.jsx", r"if \(link\.alert\) setAlertSpotlight\("),
      ("pages/charts/ChartsWorkspace.jsx", r"<AlertSpotlightCard\b"),
      ("components/StockChart.jsx", r"mountSpotlightLine\("),
      # Lane Y4: a level off the visible range is fitted into view (alertSpotlight.realScale.test.js measures it)
      ("components/StockChart.jsx", r"includeLevelInAutoscale\(orig \? orig\(\) : null, spotLevelRef\.current\)"),
      ("components/StockChart.jsx", r"spotLevelRef\.current = _spot \? _spot\.price : null"),
      ("components/StockChart.jsx", r"spotlightOffScreen\(series, _spot\.price\)")]),
    ("chart with a tracing sheet", "/charts?sym=NVDA&sheet=t-1",
     [("lib/chartDeepLink.js", r"\.get\(CHART_SHEET_PARAM\)"),
      ("pages/charts/ChartsWorkspace.jsx", r"if \(link\.sheet\).*setActiveTracing\(link\.sheet\)")]),
    ("ticker hub over any page", "/today?hub=NVDA",
     [("lib/hubLink.js", r"export const HUB_PARAM = 'hub'"),
      ("components/mobile/TickerHubUrlDoor.jsx", r"from '\.\./\.\./lib/hubLink'"),
      ("components/mobile/TickerHubUrlDoor.jsx", r"openTicker\(sym\)"),
      ("components/Layout.jsx", r"<ContinuityHost\s*/>"),
      ("components/Layout.jsx", r"lazy\(\(\) => import\('\./ContinuityHost'\)\)"),
      ("components/ContinuityHost.jsx", r"<TickerHubUrlDoor\s*/>")]),
    ("Morning Wire at a section", "/morning-wire#top-picks",
     [("pages/MorningWire.jsx", r"findWireSection\(rundownRef\.current"),
      ("components/wire/segmentHeadings.js", r"sectionId\(el\.textContent\)")]),
    ("a past Wire issue at a section", "/morning-wire?date=2026-12-18#top-picks",
     [("lib/wireLink.js", r"export const WIRE_DATE_PARAM = 'date'"),
      ("components/wire/WireArchive.jsx", r"readWireDate\(window\.location\.search\)")]),
    ("research page", "/research/NVDA", []),
    ("notebook note", "/journal/notebook?note=n_123",
     [("pages/journal-2-0/tabs/NotebookTab.jsx", r"searchParams\.get\('note'\)")]),
    ("community thread", "/community/abc123", []),
    ("screener screen", "/screener?s=eyJmIjp7fX0",
     [("pages/screener/shell/specUrl.js", r"export const SPEC_PARAM = 's'"),
      ("pages/screener/focus/useFocusScreen.jsx", r"SPEC_PARAM")]),
    ("Options Flow on a ticker", "/options-flow?ticker=NVDA",
     [("App.jsx", r"<OptionsFlow initialTicker=\{ticker\}"),
      ("pages/OptionsFlow.jsx", r"setSelectedTicker\(tickerDb\.find\(t => t\.s === initialTicker\)")]),
    ("GEX on a ticker", "/options-flow?view=gex&ticker=NVDA",
     [("App.jsx", r"initialGexTicker=\{ticker\}")]),
    ("alert center", "/alerts",
     [("pages/alertsCenterPath.js", r"export const ALERTS_PATH = '/alerts'"),
      ("App.jsx", r"<Route path=\"/alerts\" element=\{<AlertsCenter />\}")]),
]


# ── the route table ─────────────────────────────────────────────────────────────────────────────

def _route_tags(code: str):
    """Yield ("open"|"self"|"close", attrs) for every <Route> tag; attributes may hold JSX (`element={<X />}`), so the
    tag's end is found by brace depth, not by the first `>`."""
    i = 0
    while True:
        o, c = code.find("<Route", i), code.find("</Route>", i)
        if o < 0 and c < 0:
            return
        if c >= 0 and (o < 0 or c < o):
            yield "close", ""
            i = c + len("</Route>")
            continue
        j, depth = o + len("<Route"), 0
        if code[j:j + 1].isalnum():          # <RouteFoo>, another component
            i = j
            continue
        while j < len(code):
            ch = code[j]
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
            elif ch == ">" and depth == 0:
                break
            j += 1
        attrs = code[o + len("<Route"):j]
        yield ("self" if attrs.rstrip().endswith("/") else "open"), attrs
        i = j + 1


def _route_patterns() -> list[str]:
    """Every path App.jsx registers, nested children joined to their parent, constants resolved."""
    code = _strip_js_comments(_read("App.jsx"))
    consts: dict[str, str] = {}
    out: list[str] = []
    stack: list[str] = []
    for kind, attrs in _route_tags(code):
        if kind == "close":
            if stack:
                stack.pop()
            continue
        top = re.sub(r"\{(?:[^{}]|\{[^{}]*\})*\}", lambda m: m.group(0) if re.fullmatch(r"\{[A-Z_]+\}", m.group(0)) else "{}", attrs)
        pm = re.search(r"\bpath=(?:\"([^\"]+)\"|'([^']+)'|\{([A-Z_]+)\})", top)
        path = (pm.group(1) or pm.group(2) or consts.get(pm.group(3) or "", "")) if pm else ""
        if path and not path.startswith("/") and path != "*":
            parent = next((p for p in reversed(stack) if p), "")
            path = f"{parent.rstrip('/')}/{path}"
        if path:
            out.append(path)
        if kind == "open":
            stack.append(path)
    return out


def _route_matches(pattern: str, path: str) -> bool:
    rx = "^" + re.sub(r":[A-Za-z_]+", "[^/]+", re.escape(pattern).replace(r"\:", ":")).replace(r"\*", ".*") + "/?$"
    return re.match(rx, path) is not None


def test_the_alerts_path_is_spelled_once():
    """The bell links to ALERTS_PATH; App.jsx registers the literal (the surface manifest reads literals)."""
    const = re.search(r"ALERTS_PATH = '([^']+)'", _read("pages/alertsCenterPath.js")).group(1)
    assert const in _route_patterns()


def test_the_route_table_is_read():
    routes = _route_patterns()
    assert len(routes) > 40, "NON-VACUITY: the route parse found almost nothing"
    assert "/charts" in routes and "/journal/notebook" in routes and "/alerts" in routes


@pytest.mark.parametrize("view,url,readers", VIEWS, ids=[v[0] for v in VIEWS])
def test_every_view_url_resolves_to_a_route(view, url, readers):
    path = urlsplit(url).path
    routes = _route_patterns()
    assert any(_route_matches(p, path) for p in routes), f"{view}: no route answers {path}"


@pytest.mark.parametrize("view,url,readers", VIEWS, ids=[v[0] for v in VIEWS])
def test_every_view_param_is_still_read(view, url, readers):
    for rel, rx in readers:
        assert re.search(rx, _strip_js_comments(_read(rel))), (
            f"{view} ({url}): {rel} no longer matches {rx!r}. The URL would open the page but not the view. "
            "Move the reader, or this row, in the same change.")


def test_the_reader_check_can_fail():
    """Control: a reader that is not there is reported."""
    assert not re.search(r"\.get\(CHART_NO_SUCH_PARAM\)", _strip_js_comments(_read("lib/chartDeepLink.js")))
    assert not any(_route_matches(p, "/no-such-view") for p in _route_patterns() if p != "*")


# ── universal links: inside what the app claims, purchase stays out ─────────────────────────────

def _aasa_excluded(path: str) -> bool:
    return any(fnmatch.fnmatchcase(path, pat) for pat in well_known.IOS_EXCLUDED_PATHS)


def _android_opens_in_app(path: str) -> bool:
    """Android 15+ Dynamic App Links: the first matching component decides; no match = browser."""
    for c in well_known.android_link_components():
        if fnmatch.fnmatchcase(path, c["/"]):
            return not c.get("exclude", False)
    return False


@pytest.mark.parametrize("view,url,readers", VIEWS, ids=[v[0] for v in VIEWS])
def test_every_view_url_opens_in_the_app(view, url, readers):
    path = urlsplit(url).path
    assert not _aasa_excluded(path), f"{view}: {url} is excluded from the iPhone app's universal links"
    assert _android_opens_in_app(path), f"{view}: {url} is excluded from the Android app's App Links"


@pytest.mark.parametrize("path", ["/pricing", "/pricing/annual", "/checkout", "/checkout/x", "/subscribe"])
def test_purchase_paths_stay_in_the_browser(path):
    assert _aasa_excluded(path), f"{path} would open inside the iPhone app (App Review 3.1.1)"
    assert not _android_opens_in_app(path), f"{path} would open inside the Android app (Android 15+)"


def test_the_aasa_claims_everything_else(monkeypatch):
    """Apple evaluates `components` in order: the excludes, then `/*` to the app. A view URL is in the app iff no
    exclude matches it, so the catch-all must stay LAST (an exclude after it would never be reached)."""
    monkeypatch.setenv("APPLE_TEAM_ID", "ABCDE12345")
    doc = well_known.apple_app_site_association()
    comps = doc["applinks"]["details"][0]["components"]
    assert comps[-1] == {"/": "/*"}
    assert [c["/"] for c in comps[:-1]] == list(well_known.IOS_EXCLUDED_PATHS)


# ── the server's spelling equals the client's ───────────────────────────────────────────────────

def _js_const(name: str) -> str:
    m = re.search(rf"export const {name} = '([^']+)'", _read("lib/chartDeepLink.js"))
    assert m, f"{name} is gone from chartDeepLink.js"
    return m.group(1)


def test_server_and_client_spell_the_chart_link_the_same():
    params = re.search(r"CHART_LINK_PARAMS\s*=\s*\{([^}]*)\}", _read("lib/chartDeepLink.js")).group(1)
    client = dict(re.findall(r"(\w+):\s*'([^']+)'", params))
    assert client == view_urls.CHART_PARAMS
    assert _js_const("CHART_ALERT_PARAM") == view_urls.CHART_ALERT_PARAM
    assert _js_const("CHART_SYMBOL_ALIAS") == view_urls.CHART_SYMBOL_ALIAS
    assert _js_const("CHARTS_PATH") == view_urls.CHARTS_PATH


def _known_chart_params() -> set[str]:
    return {*view_urls.CHART_PARAMS.values(), view_urls.CHART_ALERT_PARAM, view_urls.CHART_SYMBOL_ALIAS,
            _js_const("CHART_SHEET_PARAM")}


@pytest.mark.parametrize("url", [
    view_urls.chart_url("NVDA"),
    view_urls.chart_url("nvda", tf="15"),
    view_urls.chart_url("BRK.B", tf="D", alert_id="a1b2c3d4e5f6"),
    wls._price_alert_url({"id": "a1b2c3d4e5f6", "sym": "AKAM"}),
])
def test_what_the_producers_send_is_a_contract_url(url):
    parts = urlsplit(url)
    assert parts.path == view_urls.CHARTS_PATH
    names = {k for k, _ in parse_qsl(parts.query)}
    assert names <= _known_chart_params(), f"{url} carries a param the chart does not read: {names - _known_chart_params()}"
    assert view_urls.absolute(url).startswith(view_urls.SITE_ORIGIN + "/charts?")
