"""CoinGecko's credit is VISIBLE wherever its price is drawn (app/src/components/attribution/CoinGeckoCredit.jsx).

CoinGecko prices the coins our main vendor lacks (api/services/coingecko.py). Its paid plan has one condition: the
words "Data provided by CoinGecko" shown beside the price, linked to coingecko.com. The server names each price's source
(a `/api/live-prices` row and a `/api/crypto/quote` answer carry `source: "CoinGecko"`), and a page decides from that
field. Until 2026-12-30 a watchlist row said the credit only in its hover `title`, which a finger never sees: the
phone and tablet apps drew CoinGecko prices with no credit on screen. This rail keeps that from coming back.

TWO CHECKS, both on the page's source (comments taken out first):

  1. THE CENSUS. A source file under app/src whose code ASKS for live quotes of symbols it is given
     (useRealtimePrices, useLivePrices, useQuietRealtimePrices, useRowQuotes, readLiveQuote(s), useCryptoQuote)
     must name the credit (the component, or one of lib/cryptoPairs' credit helpers), or be listed below:

       EXEMPT       it cannot draw a coin's price without the credit, and why;
       STILL_OPEN   it DOES draw a coin's price with no credit on screen. On the record so the gap cannot grow; take
                    the entry out in the change that adds the credit;
       NOT_CHECKED  it reads quotes for symbols a member or a feed chooses, and nobody has yet checked whether a
                    coin's price can reach the screen there (the 2026-12-30 pass covered the surfaces a phone shows
                    first). Not a permission: check the file, then move it to its real place.

     An entry whose file is gone, no longer reads quotes, or (STILL_OPEN, NOT_CHECKED) now names the credit fails
     too, so no list rots.

  2. ON THE PAGE, NOT ON HOVER. Each list or card a phone shows (ON_THE_PAGE) must draw the credit as an element
     (`<CoinGeckoCredit ...>`). A `title=` alone does not pass: that is exactly the defect this rail was written for.

WHAT THIS CANNOT SEE: a file that is HANDED quotes by another (a row component given `price` as a prop) asks for
nothing itself. The ones known are named in ON_THE_PAGE; the rendered behaviour is held by the page tests
(CoinGeckoCredit.test.jsx `listCreditSource`, Watchlists.rowLabel.test.jsx, Today.coinCredit.test.jsx,
StockPage.test.jsx, CommandPalette.search.test.jsx, the Terminal panels' own tests). Stdlib only.
"""
from __future__ import annotations

import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
APP_SRC = REPO / "app" / "src"
CREDIT_MODULE = "app/src/components/attribution/CoinGeckoCredit.jsx"
PAIRS_MODULE = "app/src/lib/cryptoPairs.js"

#: a CALL of a live-quote reader (its own definition, `function useLivePrices(`, is not a call)
READS = re.compile(
    r"(?<!function )\b(?:useRealtimePrices|useLivePrices|useQuietRealtimePrices|useRowQuotes|readLiveQuotes?"
    r"|useCryptoQuote)\(")
#: the credit, by any of its names: the component and the list rule, or lib/cryptoPairs' credit words
CREDIT = re.compile(
    r"\b(?:CoinGeckoCredit|listCreditSource|COINGECKO_CREDIT|pairSourceName|pairSourceLine|pairSourceTitle"
    r"|pairNoteText)\b")
#: the credit drawn as an element (a lazy kit hands the same component as `kit.CoinGeckoCredit`)
ELEMENT = re.compile(r"<(?:kit\.)?CoinGeckoCredit\b")

_PLUMBING = "a hook or a store read: it hands the quotes to its caller and draws nothing itself"
_PAIR_AWARE = ("a Terminal panel on ONE security: pages/terminal/panels.jsx (pairAware) hands a coin to "
               "CurrencyPairPanel in its place, which says whose price it is, so this panel never prices a coin")
_STOCKS = "its symbols come from a feed of listed stocks and funds, where no symbol is a coin pair (letters, then USD)"

#: path -> why it reads quotes yet cannot draw a coin's price without the credit. Keep each reason true.
EXEMPT: dict[str, str] = {
    **{path: _PLUMBING for path in (
        "app/src/hooks/useRealtimePrices.js", "app/src/hooks/useQuietRealtimePrices.js", "app/src/lib/liveQuote.js",
        "app/src/pages/charts/mobile/useRowQuotes.js")},
    "app/src/components/mobile/TickerHubSheet.jsx":
        "its price's credit is drawn in the line right under it, from the same row, by the stock page's SessionLine "
        "(components/mobile/StockPage.jsx, named in ON_THE_PAGE)",
    "app/src/components/terminal/SecurityHeadline.jsx":
        "this is the stock line: a coin the server admits is handed to PairHeadline.jsx, which names a CoinGecko "
        "price in CoinGecko's own words",
    **{path: "the Lock Screen watch is for a plain stock or fund: lib/lockScreenWatch.js canWatchSymbol refuses a coin "
             "pair (and so does the server, app_live_activity.watchable), so no coin's price reaches the Lock Screen"
       for path in ("app/src/components/mobile/LockScreenWatchHost.jsx",
                    "app/src/pages/charts/mobile/LockScreenWatchRow.jsx")},
    **{path: _PAIR_AWARE for path in (
        "app/src/pages/terminal/panels/CheckPanel.jsx", "app/src/pages/terminal/panels/LevelsPanel.jsx",
        "app/src/pages/terminal/panels/MyHistoryPanel.jsx", "app/src/pages/terminal/panels/PlanPanel.jsx",
        "app/src/pages/terminal/panels/SizePanel.jsx", "app/src/pages/terminal/panels/StockPagePanel.jsx",
        "app/src/pages/terminal/panels/PeerPanel.jsx")},
    **{path: _STOCKS + ": " + feed for path, feed in (
        ("app/src/components/tiles/CatalystFlow.jsx", "the earnings reporters"),
        ("app/src/components/tiles/CatalystTable.jsx", "the stock catalysts board"),
        ("app/src/components/tiles/LeadershipTile.jsx", "the UCT 20 leaders"),
        ("app/src/components/tiles/ThemeTracker.jsx", "the theme holdings"),
        ("app/src/components/research/EarningsResearchModal.jsx", "a company's earnings report"),
        ("app/src/pages/ThemeTrackerPage.jsx", "the theme holdings"),
        ("app/src/pages/UCT20.jsx", "the UCT 20 leaders"),
        ("app/src/pages/Confluence.jsx", "the dark-pool board"),
        ("app/src/pages/calendar/FeedView.jsx", "the earnings calendar"),
        ("app/src/pages/charts/widgets/ScannerResults.jsx", "a stock scan's results"),
        ("app/src/pages/screener/focus/useFocusScreen.jsx", "the Screener's stock universe"),
        ("app/src/pages/screener/shell/ScannerShell.jsx", "the Screener's stock universe"),
        ("app/src/pages/screener/workspace/phone/StockSheet.jsx", "the Screener's stock universe"),
        ("app/src/pages/terminal/panels/FrontPanel.jsx", "the index funds, movers, catalysts and volume leaders"),
        ("app/src/pages/terminal/panels/MoversPanel.jsx", "the movers, catalysts and volume leaders"),
    )},
}

_FROZEN = ("left on 2026-12-30 because pages/charts/ was frozen for the chart-speed sprint (to 2027-01-04): add the "
           "credit after it")

#: path -> the surface that STILL draws a coin's price with no credit on screen, and why it was left. Not a permission.
STILL_OPEN: dict[str, str] = {
    "app/src/pages/charts/mobile/MobileSymbolSheet.jsx":
        "the phone chart's search: a result row shows a coin's price and day change; " + _FROZEN,
    "app/src/pages/charts/mobile/MobileAlertSheet.jsx":
        "the phone alert sheet's 'Last price' line; " + _FROZEN,
    "app/src/pages/charts/widgets/AlertsWidget.jsx":
        "the Alerts widget's row shows the last price and how far it is from the level; " + _FROZEN,
    "app/src/components/TickerPopup.jsx":
        "the mouse-only chart popup's price line (on a touch screen a tap opens the hub sheet instead, which carries "
        "the credit): a visible credit there is still owed",
}

_UNCHECKED = "not checked in the 2026-12-30 pass: "

#: path -> what it prices, for the next pass. Not a permission either.
NOT_CHECKED: dict[str, str] = {
    **{path: _UNCHECKED + "a Journal position can be any symbol a member trades" for path in (
        "app/src/components/tiles/JournalSnapshotTile.jsx",
        "app/src/pages/journal-2-0/components/TraderDetail.jsx",
        "app/src/pages/journal-2-0/components/analytics/EquityChart.jsx",
        "app/src/pages/journal-2-0/components/position/PositionDetailPage.jsx",
        "app/src/pages/journal-2-0/hooks/useOpenBook.js",
        "app/src/pages/journal-2-0/surfaces/today/TodayMarketLead.jsx",
        "app/src/pages/terminal/panels/WhatIfPanel.jsx")},
    **{path: _UNCHECKED + "a chart surface inside the frozen pages/charts/ and components/chart/ folders" for path in (
        "app/src/components/chart/pane/useHeaderStatItems.js", "app/src/pages/charts/grid/MultiChartGrid.jsx",
        "app/src/pages/charts/widgets/ChartDayGain.jsx", "app/src/pages/charts/widgets/TradeExchangeNewsWidget.jsx")},
    **{path: _UNCHECKED + "the hub hands its symbol's quote to its sections; where they draw it was not read"
       for path in ("app/src/hub/HubContext.jsx", "app/src/hub/sections/chartSection.js")},
    **{path: _UNCHECKED + "the research page of a symbol a member opens by its address" for path in (
        "app/src/pages/research/hooks/useResearchOverview.js", "app/src/pages/research/tabs/AnalystRatingsTab.jsx")},
    "app/src/pages/desk/ArticleReader.jsx": _UNCHECKED + "the tickers an article names",
}

#: Each list or card a phone shows a coin's price on: the credit is an ELEMENT there, never only a hover title.
ON_THE_PAGE = (
    "app/src/pages/Watchlists.jsx",                          # every watchlist, on its page and in its widgets
    "app/src/pages/today/Today.jsx",                         # Today's watchlist card
    "app/src/components/mobile/StockPage.jsx",               # the ticker hub's stock page (the line under its price)
    "app/src/components/CommandPalette.jsx",                 # search results (handed their quotes by the kit)
    "app/src/pages/terminal/panels/WatchlistPanel.jsx",      # Terminal: MON
    "app/src/pages/terminal/panels/AlertsPanel.jsx",         # Terminal: ALRT
    "app/src/pages/terminal/panels/MarketsBoardPanel.jsx",   # Terminal: MKTS
    "app/src/pages/terminal/panels/CryptoBoardPanel.jsx",    # Terminal: COINS
    "app/src/components/tiles/FuturesStrip.jsx",             # the dashboard strip's Bitcoin tile
    "app/src/pages/charts/widgets/IndexesWidget.jsx",        # the Indexes widget
)

_SUFFIXES = {".js", ".jsx", ".ts", ".tsx"}
_NOT_SOURCE = {"__tests__", "__fixtures__", "fixtures", "test", "testing"}


def code_only(text: str) -> str:
    """`text` with its comments taken out: // to the end of the line, /* ... */ and JSX's {/* ... */}.

    A string is kept whole, so the // of an address and the /* of a glob pattern are not read as comments (a regex
    that did so would drop real code after them, and a dropped reader is the one mistake this rail must not make).
    A quoted string ends at its line's end at the latest; a template may run on. (The stripper of
    tests/test_x_posts_surfaces.py, which holds it to its own cases.)"""
    out: list[str] = []
    i, n = 0, len(text)
    quote = ""
    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if quote:
            out.append(ch)
            if ch == "\\" and nxt and nxt != "\n":
                out.append(nxt)
                i += 2
                continue
            if ch == quote or (ch == "\n" and quote != "`"):
                quote = ""
            i += 1
        elif ch in "'\"`":
            quote = ch
            out.append(ch)
            i += 1
        elif ch == "/" and nxt == "/":
            end = text.find("\n", i)
            i = n if end == -1 else end
        elif ch == "/" and nxt == "*":
            end = text.find("*/", i + 2)
            i = n if end == -1 else end + 2
        else:
            out.append(ch)
            i += 1
    return "".join(out)


def reads_quotes(text: str) -> bool:
    return bool(READS.search(code_only(text)))


def names_the_credit(text: str) -> bool:
    return bool(CREDIT.search(code_only(text)))


def draws_the_credit(text: str) -> bool:
    return bool(ELEMENT.search(code_only(text)))


def source_files(root: Path = APP_SRC) -> dict[str, str]:
    out = {}
    for p in root.rglob("*"):
        if p.suffix not in _SUFFIXES or ".test." in p.name or _NOT_SOURCE & set(p.relative_to(root).parts):
            continue
        out[p.relative_to(REPO).as_posix()] = p.read_text(encoding="utf-8", errors="replace")
    return out


def _listed(exempt, still_open, not_checked) -> set[str]:
    return set(exempt) | set(still_open) | set(not_checked)


def offenders(files: dict[str, str], exempt=EXEMPT, still_open=STILL_OPEN, not_checked=NOT_CHECKED) -> list[str]:
    """Each file that asks for live quotes without naming the credit, as `path: why`."""
    listed = _listed(exempt, still_open, not_checked)
    return sorted(
        f"{path}: reads live quotes without CoinGecko's credit (components/attribution/CoinGeckoCredit.jsx)"
        for path, text in files.items()
        if path not in listed and reads_quotes(text) and not names_the_credit(text))


def hover_only(files: dict[str, str], surfaces=ON_THE_PAGE) -> list[str]:
    """Each named surface that no longer draws the credit as an element, as `path: why`."""
    errors = []
    for path in surfaces:
        if path not in files:
            errors.append(f"{path}: named in ON_THE_PAGE but not in app/src any more")
        elif not draws_the_credit(files[path]):
            errors.append(f"{path}: no <CoinGeckoCredit> element: a hover title is not a credit a finger can see")
    return errors


def stale_entries(files: dict[str, str], exempt=EXEMPT, still_open=STILL_OPEN, not_checked=NOT_CHECKED) -> list[str]:
    errors = []
    lists = (("EXEMPT", exempt), ("STILL_OPEN", still_open), ("NOT_CHECKED", not_checked))
    for name, listed in lists:
        for path in sorted(listed):
            if path not in files:
                errors.append(f"{path}: in {name} but not in app/src any more: drop the entry")
            elif not reads_quotes(files[path]):
                errors.append(f"{path}: in {name} but it reads no live quotes any more: drop the entry")
            elif name != "EXEMPT" and names_the_credit(files[path]):
                errors.append(f"{path}: in {name} but it names the credit now: drop the entry")
    for i, (a, first) in enumerate(lists):
        for b, second in lists[i + 1:]:
            for path in sorted(set(first) & set(second)):
                errors.append(f"{path}: in both {a} and {b}")
    return errors


_FILES: dict[str, str] | None = None


def _files() -> dict[str, str]:
    global _FILES
    if _FILES is None:
        _FILES = source_files()
    return _FILES


# --- the rails ---

def test_every_file_that_reads_live_quotes_names_the_credit_or_is_listed():
    assert offenders(_files()) == []


def test_the_touch_lists_draw_the_credit_on_the_page_not_on_hover():
    assert hover_only(_files()) == []


def test_no_listed_file_outlives_its_reason():
    assert stale_entries(_files()) == []
    for listed in (EXEMPT, STILL_OPEN, NOT_CHECKED):
        assert all(len(why.strip()) >= 20 for why in listed.values()), "say why, in words"


def test_the_scan_is_not_vacuous():
    files = _files()
    assert len(files) > 1000, "the scan did not walk app/src"
    readers = {p for p, t in files.items() if reads_quotes(t)}
    credited = {p for p in readers if names_the_credit(files[p])}
    assert len(readers) >= 50, sorted(readers)
    assert len(credited) >= 10, sorted(credited)
    # each reader is found in the real tree, in a file known to call it
    for path, call in (("app/src/pages/Watchlists.jsx", "useRealtimePrices("),
                       ("app/src/components/mobile/TickerHubSheet.jsx", "useLivePrices("),
                       ("app/src/components/search/paletteSearchKit.js", "useRowQuotes("),
                       ("app/src/lib/liveQuote.js", "readLiveQuote("),
                       ("app/src/components/terminal/PairHeadline.jsx", "useCryptoQuote(")):
        assert call in code_only(files[path]) and reads_quotes(files[path]), path
    # the hooks' own files DEFINE a reader: a definition is not a read
    assert not reads_quotes("export default function useLivePrices(tickers = []) {\n  return store\n}")
    assert reads_quotes("const { prices } = useLivePrices(tickers)")


def test_the_words_and_the_link_are_one_text_on_the_page_and_on_the_server():
    """The plan's own words, and where they link: the same on the server, in the component and in lib/cryptoPairs."""
    server = (REPO / "api" / "services" / "coingecko.py").read_text(encoding="utf-8")
    words = re.search(r'^ATTRIBUTION = "([^"]+)"', server, re.M)
    link = re.search(r'^ATTRIBUTION_URL = "([^"]+)"', server, re.M)
    assert words and words[1] == "Data provided by CoinGecko"
    assert link and link[1] == "https://www.coingecko.com"
    for path in (CREDIT_MODULE, PAIRS_MODULE):
        code = code_only(_files()[path])
        assert f"export const COINGECKO_CREDIT = '{words[1]}'" in code, path
        assert f"export const COINGECKO_URL = '{link[1]}'" in code, path
    component = code_only(_files()[CREDIT_MODULE])
    assert "href={COINGECKO_URL}" in component and "{COINGECKO_CREDIT}" in component
    assert "export const isCoinGeckoSource = (source) => source === COINGECKO_SOURCE" in component


# --- the rail against planted defects ---

def test_rail_refuses_a_new_reader_without_the_credit():
    for planted in ("const { prices } = useRealtimePrices(syms)",
                    "const { prices } = useLivePrices([sym])",
                    "const quoteOf = useRowQuotes(tickers)",
                    "const q = readLiveQuote(sym)",
                    "const all = readLiveQuotes(sorted)",
                    "const { quote } = useCryptoQuote(sym, !!pair)",
                    "const { prices } = useQuietRealtimePrices(syms, { renderKey })"):
        assert offenders({"app/src/pages/New.jsx": planted}) == [
            "app/src/pages/New.jsx: reads live quotes without CoinGecko's credit "
            "(components/attribution/CoinGeckoCredit.jsx)"], planted


def test_rail_accepts_a_reader_that_names_the_credit():
    reader = "\nconst { prices } = useRealtimePrices(syms)\n"
    for credit in ("import CoinGeckoCredit from '../components/attribution/CoinGeckoCredit'",
                   "import { COINGECKO_CREDIT } from '../lib/cryptoPairs'",
                   "const words = pairSourceName(view.source)",
                   "const src = listCreditSource(syms, prices)"):
        assert offenders({"app/src/pages/New.jsx": credit + reader}) == [], credit


def test_rail_does_not_take_a_comment_for_the_credit_or_for_a_read():
    reader = "const { prices } = useRealtimePrices(syms)\n"
    # a credit that is only talked about is not a credit
    assert offenders({"app/src/pages/New.jsx": "// <CoinGeckoCredit source={s} />\n" + reader}) != []
    assert offenders({"app/src/pages/New.jsx": "/* COINGECKO_CREDIT goes here */\n" + reader}) != []
    assert offenders({"app/src/pages/New.jsx": "<div>{/* <CoinGeckoCredit /> */}</div>\n" + reader}) != []
    # and a file that only TALKS about reading quotes is not a reader
    for prose in ("// every component that called useLivePrices(tickers) spun its own poll",
                  "/* the same list a useRealtimePrices(symbols) caller gets */",
                  "<div>{/* was: useRowQuotes(rows) */}</div>"):
        assert not reads_quotes(prose), prose
    # the // of an address and the /* of a glob are inside strings: the code after them is still read
    assert reads_quotes("const a = 'https://www.coingecko.com'; const q = readLiveQuote(sym)")
    assert reads_quotes("const g = import.meta.glob('../pages/**/*.jsx')\nuseLivePrices(s) /* note */")
    assert code_only("a // b\nc /* d\n e */ f") == "a \nc  f"


def test_rail_refuses_a_hover_title_in_place_of_the_credit():
    """The defect this rail was written for: the row said the credit in its `title`, and nothing was on the page."""
    hover = ("import { COINGECKO_CREDIT } from '../lib/cryptoPairs'\n"
             "const { prices } = useRealtimePrices(syms)\n"
             "const row = <div title={q?.source === 'CoinGecko' ? COINGECKO_CREDIT : undefined}>{q.price}</div>\n")
    assert offenders({"app/src/pages/Watchlists.jsx": hover}) == []      # the census alone does not see it...
    assert hover_only({"app/src/pages/Watchlists.jsx": hover}, surfaces=("app/src/pages/Watchlists.jsx",)) == [
        "app/src/pages/Watchlists.jsx: no <CoinGeckoCredit> element: a hover title is not a credit a finger can see"]
    on_page = hover + "const foot = <CoinGeckoCredit source={listCreditSource(syms, prices)} />\n"
    assert hover_only({"app/src/pages/Watchlists.jsx": on_page}, surfaces=("app/src/pages/Watchlists.jsx",)) == []
    kit = "const foot = kit && <kit.CoinGeckoCredit source={kit.listCreditSource(tickers, quoteOf)} />\n"
    assert hover_only({"app/src/components/CommandPalette.jsx": kit},
                      surfaces=("app/src/components/CommandPalette.jsx",)) == []
    assert hover_only({}, surfaces=("app/src/pages/Gone.jsx",)) == [
        "app/src/pages/Gone.jsx: named in ON_THE_PAGE but not in app/src any more"]


def test_rail_sees_a_real_file_that_loses_its_credit():
    """The control on the real tree: take the credit out of files that have it and each is named."""
    files = _files()
    for path in ("app/src/pages/Watchlists.jsx", "app/src/pages/today/Today.jsx",
                 "app/src/pages/terminal/panels/WatchlistPanel.jsx", "app/src/components/terminal/PairHeadline.jsx"):
        text = files[path]
        assert reads_quotes(text) and names_the_credit(text), path
        broken = CREDIT.sub("somethingElse", text)
        assert broken != text
        named = offenders({**files, path: broken})
        assert len(named) == 1 and named[0].startswith(path + ": reads live quotes "), named
    for path in ON_THE_PAGE:
        text = files[path]
        assert draws_the_credit(text), path
        named = hover_only({**files, path: ELEMENT.sub("<span", text)})
        assert len(named) == 1 and named[0].startswith(path + ": no <CoinGeckoCredit> element"), named


def test_rail_flags_stale_entries():
    files = {"app/src/a.js": "useLivePrices(s)", "app/src/b.js": "nothing here",
             "app/src/c.js": "import CoinGeckoCredit from './CoinGeckoCredit'\nuseLivePrices(s)"}
    assert stale_entries(files, exempt={"app/src/b.js": "r", "app/src/gone.js": "r"}, still_open={}, not_checked={}) == [
        "app/src/b.js: in EXEMPT but it reads no live quotes any more: drop the entry",
        "app/src/gone.js: in EXEMPT but not in app/src any more: drop the entry"]
    assert stale_entries(files, exempt={}, still_open={"app/src/c.js": "r"}, not_checked={}) == [
        "app/src/c.js: in STILL_OPEN but it names the credit now: drop the entry"]
    assert stale_entries(files, exempt={}, still_open={}, not_checked={"app/src/c.js": "r"}) == [
        "app/src/c.js: in NOT_CHECKED but it names the credit now: drop the entry"]
    assert stale_entries(files, exempt={"app/src/a.js": "r"}, still_open={"app/src/a.js": "r"}, not_checked={}) == [
        "app/src/a.js: in both EXEMPT and STILL_OPEN"]
    assert stale_entries(files, exempt={"app/src/c.js": "r"}, still_open={}, not_checked={}) == []
    assert stale_entries(files, exempt={"app/src/a.js": "r"}, still_open={}, not_checked={}) == []
