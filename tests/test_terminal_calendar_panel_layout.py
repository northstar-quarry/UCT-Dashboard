"""The calendar inside a Terminal board panel stays usable on a phone (a REAL browser lays it out).

Live 2026-12-21, /terminal/calendar at 390x844: the board fixes the calendar panel at 436 px, the calendar's header
controls stack to ~400 px on a phone, and its `.body` (a shrinkable overflow:auto flex child) was squeezed into the
37 px left, under a 32 px sticky day header: no row and no "⋯" could be tapped. 412x915 left 108 px.

This rail lays out the REAL stylesheets (app/src/pages/calendar/Calendar.module.css and the shell's `.panelBody` rule
from TerminalShell.module.css, class names unhashed) in Chromium, in a panel the measured size, with a header the
measured height, and asserts a row can be hit at its centre and that a phone screen's worth of rows can be on screen.
It also holds the desktop and tablet behaviour: the header stays pinned and the body is its own scroller.

jsdom cannot answer any of this (it lays nothing out), so the rail needs Playwright's Chromium. Without it the rail
SKIPS, unless UCT_REQUIRE_BROWSER_RAILS=1, which makes a missing browser a failure.
"""
import os
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
CAL_CSS = ROOT / "app/src/pages/calendar/Calendar.module.css"
SHELL_CSS = ROOT / "app/src/pages/terminal/TerminalShell.module.css"
TOKENS_CSS = ROOT / "app/src/styles/tokens.css"
DOOR_CSS = ROOT / "app/src/components/mobile/MoreDoor.module.css"

try:
    from playwright.sync_api import sync_playwright
except ImportError:  # pragma: no cover - depends on the machine
    sync_playwright = None


def _shell_panel_rules():
    css = SHELL_CSS.read_text(encoding="utf-8")
    rules = [m.group(0) for m in re.finditer(r"\.panelBody(?:Flush)?\s*\{[^}]*\}", css)]
    assert any(r.startswith(".panelBody ") or r.startswith(".panelBody{") for r in rules), "shell .panelBody rule not found"
    return "\n".join(rules)


ROWS = "".join(
    f'<div class="dtRow" style="display:flex;align-items:center;justify-content:space-between;height:40px">'
    f'<span class="dtSym" data-row="{i}">SYM{i}</span>'
    f'<button class="door" data-door="{i}" style="width:44px;height:44px;margin-block:-2px">⋯</button></div>'
    for i in range(14)
)


def _html(width, panel_h, header_h, in_panel=True):
    page_cls = "page pageInPanel" if in_panel else "page"
    return f"""<!doctype html><html><head><style>
html,body{{margin:0}}
{TOKENS_CSS.read_text(encoding="utf-8")}
{CAL_CSS.read_text(encoding="utf-8")}
{_shell_panel_rules()}
</style></head><body>
<div class="panelBody panelBodyFlush" data-testid="panel" style="width:{width}px;height:{panel_h}px;box-sizing:border-box">
  <div class="{page_cls}" data-testid="page">
    <div data-testid="header" style="height:{header_h}px;flex:none">header controls</div>
    <div class="body" data-testid="body">
      <div class="feed"><div class="daygrp">
        <div class="dayhd" style="height:32px;box-sizing:border-box">MON DEC 21</div>
        <div class="dayTable">{ROWS}</div>
      </div>
      <div class="daygrp">
        <div class="dayhd" style="height:32px;box-sizing:border-box">TUE DEC 22</div>
        <div class="dayTable">{ROWS}</div>
      </div></div>
    </div>
  </div>
</div></body></html>"""


PROBE_JS = r"""(i) => {
  const panel = document.querySelector('[data-testid=panel]'), body = document.querySelector('[data-testid=body]')
  const sym = document.querySelector(`[data-row="${i}"]`), door = document.querySelector(`[data-door="${i}"]`)
  door.scrollIntoView({ block: 'center' })
  const hit = (el) => { const r = el.getBoundingClientRect(); const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return t === el || el.contains(t) }
  // the most row area a member can have on screen at once: the panel or the body scrollport, whichever scrolls the rows
  const bodyScrolls = body.scrollHeight > body.clientHeight + 1 && getComputedStyle(body).overflowY !== 'visible'
  return {
    bodyH: Math.round(body.getBoundingClientRect().height), bodyContentH: body.scrollHeight,
    rowViewport: bodyScrolls ? body.clientHeight : panel.clientHeight,
    bodyScrolls, panelScrolls: panel.scrollHeight > panel.clientHeight + 1,
    symHit: hit(sym), doorHit: hit(door),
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


def _layout(browser, width, panel_h, header_h, row, in_panel=True, viewport_w=None):
    pg = browser.new_page(viewport={"width": viewport_w or width, "height": 900})
    pg.set_content(_html(width, panel_h, header_h, in_panel))
    out = pg.evaluate(PROBE_JS, row)
    pg.close()
    return out


# (viewport width, the board's panel height there, the calendar header's stacked height there): measured live
PHONES = [(390, 436, 399), (412, 507, 399)]


@pytest.mark.parametrize("width,panel_h,header_h", PHONES)
@pytest.mark.parametrize("row", [0, 6, 13])
def test_a_phone_panel_row_and_its_door_can_be_hit(browser, width, panel_h, header_h, row):
    m = _layout(browser, width, panel_h, header_h, row)
    assert m["symHit"], f"{width}px: row {row}'s symbol is covered or squeezed out ({m})"
    assert m["doorHit"], f"{width}px: row {row}'s ⋯ is covered or squeezed out ({m})"


@pytest.mark.parametrize("width,panel_h,header_h", PHONES)
def test_a_phone_panel_shows_a_screen_of_rows_and_scrolls_once(browser, width, panel_h, header_h):
    m = _layout(browser, width, panel_h, header_h, 0)
    # the old layout gave the rows 37 px (390) / 108 px (412); the panel itself is the floor now
    assert m["rowViewport"] >= panel_h - 1, m
    assert not m["bodyScrolls"] and m["panelScrolls"], f"one scroller (the panel), not a body squeezed inside it: {m}"
    assert m["bodyH"] >= m["bodyContentH"] - 1, f"the body's box holds all its rows (none spill past a height cap): {m}"


LAST_ROW_JS = r"""() => {
  const panel = document.querySelector('[data-testid=panel]'), rows = document.querySelectorAll('.dtRow')
  panel.scrollTop = panel.scrollHeight
  return { lastBottom: rows[rows.length - 1].getBoundingClientRect().bottom, panelBottom: panel.getBoundingClientRect().bottom }
}"""


@pytest.mark.parametrize("width,panel_h,header_h", PHONES)
def test_a_phone_panel_scrolls_its_last_row_clear_of_a_fixed_edge_control(browser, width, panel_h, header_h):
    # live 2026-12-21: a one-row Wire left EBF's "..." under the joystick hub's fixed 44 px edge tab, and the panel could
    # not scroll it out. Scrolled to the end, the last row must clear the panel's bottom by two tap targets (88 px):
    # then it can sit above OR below any 44 px fixed control.
    pg = browser.new_page(viewport={"width": width, "height": 900})
    pg.set_content(_html(width, panel_h, header_h))
    m = pg.evaluate(LAST_ROW_JS)
    pg.close()
    assert m["panelBottom"] - m["lastBottom"] >= 88, m


def test_a_wide_panel_keeps_the_pinned_header_and_the_body_scroller(browser):
    # desktop 1440x900, measured live: panel 690 x 374, header 219, body 155 and its own scroller
    m = _layout(browser, 690, 374, 219, 0)
    assert m["bodyScrolls"] and not m["panelScrolls"], m
    assert m["bodyH"] == 374 - 219, m


def test_a_tablet_panel_keeps_the_pinned_header_and_the_body_scroller(browser):
    # iPad app 1032 wide, measured live: a 486 x 612 panel (narrower than a phone tier's 640) with a 218 px header,
    # body 394 and its own scroller. The rule keys on the VIEWPORT tier that stacks the header, not the panel width.
    m = _layout(browser, 486, 612, 218, 0, viewport_w=1032)
    assert m["bodyScrolls"] and not m["panelScrolls"], m
    assert m["bodyH"] == 612 - 218, m


def test_the_rail_fails_the_old_layout(browser):
    # control: the same phone panel WITHOUT `pageInPanel` is the live bug (a 37 px body under the sticky day header)
    m = _layout(browser, 390, 436, 399, 6, in_panel=False)
    assert m["bodyH"] <= 40 and not m["symHit"], m


# ── The day table's rows at phone width, under a finger (2026-12-21) ───────────────────────────────────────────────
# Live at 390 (after the panel fix above): the company cell is ~150-170 px and logo + ticker + time take ~155 of it, so
# the "⋯" door and the "date moved" chip ran over the Cap and EPS cells (the door drawn on top of the EPS number). The
# rows below are the CalendarDayTable markup, laid out with the real tokens, Calendar and MoreDoor stylesheets in a
# touch context (coarse pointer, no hover: where MoreDoor draws the door).

ROW_CASES = [  # (sym, release time, date-moved chip?, cap, eps): long values, so the cell is as full as it gets live
    ("GOOGL", "~4:15 PM", True, "$38.98B", "$1.29"),
    ("DRVN", "~7:15 AM", True, "", "$0.28"),
    ("EBF", "", False, "$2.40B", "$0.40"),
]


def _row(i, sym, time, chip, cap, eps):
    time_el = f'<span class="dtTime">{time}</span>' if time else ""
    chip_el = ('<span class="dateMoved" data-chip><span class="dateMovedLead">date </span>moved Dec 17 → Dec 22</span>'
               if chip else "")
    return (f'<div class="dtRow" data-row="{i}"><span class="dtCompany" data-co>'
            f'<span style="width:20px;height:20px;flex:none;background:#444"></span>'
            f'<span class="dtSym" data-sym>{sym}</span>{time_el}<span class="dtName">Some Company Holdings Inc.</span>'
            f'{chip_el}<button class="door dtDoor" data-door>⋯</button></span>'
            f'<span class="dtNum" data-num>{cap}</span><span class="dtNum" data-num>{eps}</span>'
            f'<span class="dtNum dtRev">$1.1B</span><span class="dtNum dtMoveCell">±5%</span><span class="dtBeats">…</span></div>')


def _rows_html(width):
    head = "".join(f'<button class="dtTh">{h}</button>' for h in ("Company", "Cap", "EPS est", "Rev", "Move", "Beats"))
    rows = "".join(_row(i, *c) for i, c in enumerate(ROW_CASES))
    return f"""<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html,body{{margin:0}}
{TOKENS_CSS.read_text(encoding="utf-8")}
{CAL_CSS.read_text(encoding="utf-8")}
{DOOR_CSS.read_text(encoding="utf-8")}
</style></head><body>
<div style="width:{width - 38}px;margin:0 19px"><div class="dayTable"><div class="dtHead" data-head>{head}</div>{rows}</div></div>
</body></html>"""


ROWS_PROBE_JS = r"""() => {
  const R = (e) => e.getBoundingClientRect()
  const meets = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5
  const hit = (el) => { const r = R(el); const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return t === el || el.contains(t) }
  const headCells = [...document.querySelectorAll('[data-head] > .dtTh')].filter(e => getComputedStyle(e).display !== 'none')
  return [...document.querySelectorAll('.dtRow')].map((row) => {
    const co = row.querySelector('[data-co]'), door = row.querySelector('[data-door]'), chip = row.querySelector('[data-chip]')
    const nums = [...row.querySelectorAll('[data-num]')]
    const covers = []
    for (const n of nums) {
      if (meets(R(door), R(n))) covers.push('door over ' + n.textContent)
      if (chip && meets(R(chip), R(n))) covers.push('chip over ' + n.textContent)
    }
    return {
      row: +row.dataset.row, doorShown: getComputedStyle(door).display !== 'none', covers,
      chipInCell: !chip || R(chip).right <= R(co).right + 0.5,
      symHit: hit(row.querySelector('[data-sym]')), doorHit: hit(door),
      headAligned: nums.every((n, k) => Math.abs(R(n).left - R(headCells[k + 1]).left) < 1),
      doorInRow: R(door).right <= R(row).right + 0.5,
      // its own gutter: right of every number, on the row's own line (not wrapped inside the company cell)
      doorInGutter: nums.every(n => R(door).left >= R(n).right - 0.5) && R(door).left >= R(co).right - 0.5,
      // the chip is never clipped: its whole "moved <from> → <to>" is on screen
      chipWhole: !chip || chip.scrollWidth <= chip.clientWidth + 1,
      // two lines at most (ticker line + chip line, ~45 px live): the company name gives way, it never takes a line
      rowH: Math.round(R(row).height),
    }
  })
}"""


def _rows(browser, width):
    ctx = browser.new_context(viewport={"width": width, "height": 800}, has_touch=True, is_mobile=True)
    pg = ctx.new_page()
    pg.set_content(_rows_html(width))
    out = pg.evaluate(ROWS_PROBE_JS)
    ctx.close()
    return out


@pytest.mark.parametrize("width", [390, 412])
def test_a_phone_day_table_row_keeps_its_door_and_chip_off_the_numbers(browser, width):
    for m in _rows(browser, width):
        assert m["doorShown"], f"{width}px: the ⋯ is not drawn under a finger ({m})"
        assert not m["covers"], f"{width}px row {m['row']}: {m['covers']} ({m})"
        assert m["chipInCell"] and m["doorInRow"] and m["doorInGutter"], m
        assert m["rowH"] <= 52, f"{width}px row {m['row']}: {m['rowH']} px, more than two lines ({m})"
        assert m["chipWhole"], f"{width}px row {m['row']}: the date-moved chip is clipped ({m})"
        assert m["symHit"] and m["doorHit"], m
        assert m["headAligned"], f"{width}px: the Cap/EPS cells left their headers ({m})"
