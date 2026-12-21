"""The calendar page header on a phone is three intentional rows (a REAL browser lays it out).

Live 2026-12-21 (App Store capture, /calendar in the iOS app at 440 px; the same at 390 and 412): "Hub" wrapped alone onto
a row under the view switcher, and the week navigator broke into "‹" alone / the day strip / "›" alone with the week
picker beside it, the FRI tab clipped by the strip. Cause: the phone `.navRow { flex-wrap: nowrap }` sat in a <=640
block declared BEFORE the base `.navRow { flex-wrap: wrap }`, so it lost the cascade; and switcher + Filters + Hub
needed more than the row.

The fix (Calendar.module.css "Phone header" block + CalendarHeader `phoneActions`): row 1 the view switcher, row 2 the
week picker + Filters + Hub, row 3 ‹ [five day tabs] ›. This rail lays out the REAL stylesheet (class names unhashed)
with markup shaped like CalendarHeader's at 390/412/440 and at desktop 1440, and asserts the rows by geometry. The
WIRING (which element is rendered in which row) is railed by CalendarHeader.phoneHeader.test.jsx.

jsdom cannot lay anything out, so the rail needs Playwright's Chromium. Without it the rail SKIPS, unless
UCT_REQUIRE_BROWSER_RAILS=1, which makes a missing browser a failure.
"""
import os
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
CAL_CSS = ROOT / "app/src/pages/calendar/Calendar.module.css"
TOKENS_CSS = ROOT / "app/src/styles/tokens.css"

try:
    from playwright.sync_api import sync_playwright
except ImportError:  # pragma: no cover - depends on the machine
    sync_playwright = None

PHONE_WIDTHS = (390, 412, 440)
DAYS = (("MON", "21", "12"), ("TUE", "22", "9"), ("WED", "23", "0"), ("THU", "24", "1"), ("FRI", "25", "0"))


def _tabs():
    return "".join(
        f'<button class="dayTab{" dayTabToday" if i == 0 else ""}" data-tab="{i}">'
        f'<span class="dayTabLbl"><span class="dayTabWd">{wd}</span> <span class="dayTabNum">{num}</span></span>'
        f'<span class="dayTabCount">{n}</span></button>'
        for i, (wd, num, n) in enumerate(DAYS)
    )


PICKER = '<span class="wkBtnWrap" data-t="picker"><button class="wkBtn">{label} <span class="chevInline">v</span></button></span>'
FILTERS = '<button class="filterBtn" data-t="filters">* Filters</button>'
HUB = '<a class="hubLink" data-t="hub" href="#">* Hub</a>'
VIEW = '<span class="view" data-t="view"><span class="viewOn">Wire</span><span>Board</span><span>Table</span><span>Month</span></span>'


def _html(phone, month=False):
    """Markup in CalendarHeader's shape: the phone branch or the desktop branch."""
    if phone:
        picker = "" if month else PICKER.format(label="Dec 21–25, 2026")
        month_nav = ('<span class="monthNavHeader" data-t="monthnav"><button class="monthNavBtn">‹</button>'
                     '<span class="monthNavLbl">December 2026</span><button class="monthNavBtn">›</button></span>') if month else ""
        hrow = f'<span class="ttl">UCT Terminal</span>{VIEW}{month_nav}<span class="phoneActions" data-t="actions">{picker}{FILTERS}{HUB}</span>'
        nav_tail = ""
    else:
        hrow = f'<span class="ttl">UCT Terminal</span>{VIEW}<span class="quickInline">chips</span>{FILTERS}{HUB}'
        nav_tail = ('<span class="sep"></span><span class="capPills"><button class="capPill">All</button>'
                    '<button class="capPill">$1B+</button></span>' + PICKER.format(label="Week of Dec 21–25, 2026"))
    nav = "" if month else (
        f'<div class="navRow" data-t="nav"><button class="monthNavBtn" data-t="prev">‹</button>'
        f'<span class="dayTabs" data-t="strip">{_tabs()}</span><button class="monthNavBtn" data-t="next">›</button>{nav_tail}</div>'
    )
    return f"""<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>
html,body{{margin:0}}
{TOKENS_CSS.read_text(encoding="utf-8")}
{CAL_CSS.read_text(encoding="utf-8")}
</style></head><body><div class="header"><div class="hrow" data-t="hrow">{hrow}</div>{nav}</div></body></html>"""


PROBE_JS = r"""() => {
  const q = s => document.querySelector(`[data-t="${s}"]`)
  const box = e => { if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, cy: r.top + r.height / 2 } }
  // lines = children whose vertical spans do not overlap (items of different heights on one line overlap)
  const rows = e => {
    if (!e) return null
    const spans = [...e.children].map(c => c.getBoundingClientRect()).filter(r => r.width > 0).sort((x, y) => x.top - y.top)
    let n = 0, bottom = -Infinity
    for (const r of spans) { if (r.top >= bottom - 1) { n++; bottom = r.bottom } else bottom = Math.max(bottom, r.bottom) }
    return n
  }
  const strip = q('strip')
  const tabs = strip ? [...strip.children].map(t => {
    const r = t.getBoundingClientRect(), s = strip.getBoundingClientRect()
    const wd = t.querySelector('.dayTabWd').getBoundingClientRect(), num = t.querySelector('.dayTabNum').getBoundingClientRect()
    return { inside: r.left >= s.left - 0.5 && r.right <= s.right + 0.5, h: r.height, stacked: wd.bottom <= num.top + 1 }
  }) : []
  return {
    vw: innerWidth, pageOverflow: document.documentElement.scrollWidth > innerWidth + 1,
    hrowRows: rows(q('hrow')), navRows: rows(q('nav')),
    view: box(q('view')), actions: box(q('actions')), monthnav: box(q('monthnav')),
    picker: box(q('picker')), filters: box(q('filters')), hub: box(q('hub')),
    prev: box(q('prev')), next: box(q('next')), strip: box(strip),
    stripScroll: strip ? [strip.clientWidth, strip.scrollWidth] : null, tabs,
  }
}"""


@pytest.fixture(scope="module")
def browser():
    if sync_playwright is None:
        if os.environ.get("UCT_REQUIRE_BROWSER_RAILS") == "1":
            pytest.fail("playwright is not installed and UCT_REQUIRE_BROWSER_RAILS=1")
        pytest.skip("playwright not installed (set UCT_REQUIRE_BROWSER_RAILS=1 to make this a failure)")
    with sync_playwright() as p:
        try:
            b = p.chromium.launch()
        except Exception as exc:  # browser binary missing
            if os.environ.get("UCT_REQUIRE_BROWSER_RAILS") == "1":
                pytest.fail(f"chromium could not launch: {exc}")
            pytest.skip(f"chromium could not launch: {exc}")
        yield b
        b.close()


def _layout(browser, width, phone, month=False):
    ctx = browser.new_context(viewport={"width": width, "height": 900}, has_touch=phone, is_mobile=phone)
    pg = ctx.new_page()
    pg.set_content(_html(phone, month))
    out = pg.evaluate(PROBE_JS)
    ctx.close()
    return out


def _same_row(a, b):
    return abs(a["cy"] - b["cy"]) <= 2


@pytest.mark.parametrize("width", PHONE_WIDTHS)
def test_phone_navigator_is_one_row_with_every_day_whole(browser, width):
    m = _layout(browser, width, phone=True)
    assert m["vw"] == width
    assert m["navRows"] == 1, m
    assert _same_row(m["prev"], m["strip"]) and _same_row(m["strip"], m["next"]), m
    assert m["prev"]["r"] <= m["strip"]["l"] and m["strip"]["r"] <= m["next"]["l"], m
    assert m["next"]["r"] <= width, m
    # five tabs, none clipped by the strip, none pushed into a scroll the member must discover
    assert len(m["tabs"]) == 5 and all(t["inside"] for t in m["tabs"]), m["tabs"]
    assert m["stripScroll"][1] <= m["stripScroll"][0] + 1, m["stripScroll"]
    # a compact cell: weekday over date, still a finger target
    assert all(t["stacked"] for t in m["tabs"]), m["tabs"]
    assert all(t["h"] >= 44 for t in m["tabs"]), m["tabs"]
    assert not m["pageOverflow"]


@pytest.mark.parametrize("width", PHONE_WIDTHS)
def test_phone_actions_row_holds_picker_filters_and_hub(browser, width):
    m = _layout(browser, width, phone=True)
    assert m["hrowRows"] == 2, m  # the switcher, then the actions row: nothing wraps onto a third
    assert m["view"]["r"] - m["view"]["l"] >= width - 40 - 1, m["view"]  # the switcher spans the row
    assert m["actions"]["t"] >= m["view"]["b"], m
    for k in ("picker", "filters", "hub"):
        assert _same_row(m[k], m["filters"]), (k, m)
    assert m["picker"]["r"] <= m["filters"]["l"] <= m["hub"]["l"], m
    # the picker anchors the row's left edge, Filters + Hub its right (the row's 20 px padding)
    assert abs(m["picker"]["l"] - 20) <= 1, m["picker"]
    assert abs(m["hub"]["r"] - (width - 20)) <= 1, m["hub"]
    assert m["filters"]["l"] - m["picker"]["r"] >= 24, (m["picker"], m["filters"])
    assert not m["pageOverflow"]


@pytest.mark.parametrize("width", PHONE_WIDTHS)
def test_phone_month_keeps_filters_and_hub_together(browser, width):
    m = _layout(browser, width, phone=True, month=True)
    assert _same_row(m["filters"], m["hub"]), m
    assert abs(m["hub"]["r"] - (width - 20)) <= 1, m["hub"]
    assert not m["pageOverflow"]


def test_desktop_navigator_unchanged(browser):
    m = _layout(browser, 1440, phone=False)
    assert m["navRows"] == 1, m
    assert _same_row(m["prev"], m["strip"]) and _same_row(m["strip"], m["next"]) and _same_row(m["next"], m["picker"]), m
    # the picker keeps its far-right seat; tabs stay one-line labels, not stacked cells
    assert m["picker"]["r"] >= 1440 - 18 - 1, m["picker"]
    assert not any(t["stacked"] for t in m["tabs"]), m["tabs"]
    assert _same_row(m["filters"], m["hub"]) and m["hrowRows"] == 1, m
