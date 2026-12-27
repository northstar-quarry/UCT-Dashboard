"""Every desktop right-click menu has a touch door (Lane Y5 / continuity analysis X9).

iOS never fires `contextmenu`, so a menu reached only by right-click does not exist on an
iPhone or iPad. Every `onContextMenu=` / `addEventListener('contextmenu', ...)` in app/src
(tests and test tooling excluded) must have, within WINDOW lines of it:

* a long-press: `useLongPress` / `useLongPressBinder` props (`lp`, `lpFor(...)`, `...Bind`,
  `longPress...`), or
* a `touch-menu: <where the touch path is>` annotation when the touch door is somewhere else
  (a visible ⋯ / Columns button, a tap that already opens the menu, a quick bar), or the
  listener only CLOSES something (a backdrop) or only records events.

A new right-click menu with neither fails here by file and line.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "app" / "src"
WINDOW = 8
SITE = re.compile(r"onContextMenu\s*[=:]|addEventListener\(\s*['\"]contextmenu['\"]")
TOUCH = re.compile(r"long.?press|touch-menu:|\blpFor\(|\{\.\.\.lp\b|\.\.\.lp\b|rowMenuBind|chartLongPress|\blp\.", re.I)
SKIP_PARTS = ("testing",)


def _sources():
    for p in sorted(ROOT.rglob("*")):
        if p.suffix not in (".js", ".jsx") or ".test." in p.name or "__tests__" in p.parts:
            continue
        if any(part in SKIP_PARTS for part in p.relative_to(ROOT).parts):
            continue
        yield p


def _sites():
    out = []
    for p in _sources():
        lines = p.read_text(encoding="utf-8").splitlines()
        for i, line in enumerate(lines):
            if not SITE.search(line):
                continue
            # the hook's own definition is the touch path
            if p.name == "useLongPress.js":
                continue
            window = "\n".join(lines[max(0, i - WINDOW): i + WINDOW + 1])
            out.append((p.relative_to(ROOT).as_posix(), i + 1, bool(TOUCH.search(window))))
    return out


def test_every_right_click_menu_has_a_touch_door():
    missing = [f"{f}:{n}" for f, n, ok in _sites() if not ok]
    assert not missing, (
        "right-click menu with no long-press and no `touch-menu:` note (iOS never fires contextmenu): "
        + ", ".join(missing)
    )


def test_the_rail_sees_the_sites_it_guards():
    # A scan that finds nothing passes vacuously: it must see the known menus.
    files = {f for f, _, _ in _sites()}
    for known in ("components/StockChart.jsx", "pages/Watchlists.jsx", "pages/ModelBook.jsx",
                  "components/TickerActions.jsx", "components/chart/legend/LegendRow.jsx"):
        assert known in files, known
    assert len(_sites()) >= 16


# The menus Lane Y5 moved onto the shared long-press (right-click AND a 500 ms hold through ONE binding):
# a later edit that puts a bare onContextMenu back loses the touch door without tripping the rail above.
CONVERTED = {
    "pages/charts/WidgetHeader.jsx": "tabPressFor(",
    "pages/charts/LayoutDock.jsx": "pinPressFor(",
    "pages/journal-2-0/board/WorkspaceBar.jsx": "{...boardTabPress(",
    "pages/charts/widgets/VolumeScanWidget.jsx": "rowPress",
    "pages/desk/ArticleReader.jsx": "{...chipPress}",
}


def test_converted_menus_keep_their_long_press():
    for rel, token in CONVERTED.items():
        src = (ROOT / rel).read_text(encoding="utf-8")
        assert token in src, f"{rel} lost its long-press binding ({token})"


def test_the_rail_fails_a_bare_right_click(tmp_path, monkeypatch):
    bad = tmp_path / "Bad.jsx"
    bad.write_text("export default function B(){\n return <div onContextMenu={open}>x</div>\n}\n", encoding="utf-8")
    monkeypatch.setattr(sys.modules[__name__], "ROOT", tmp_path)
    assert [ok for _, _, ok in _sites()] == [False]
    good = tmp_path / "Bad.jsx"
    good.write_text("// touch-menu: the row's ⋯ button\nexport default function B(){\n return <div onContextMenu={open}>x</div>\n}\n", encoding="utf-8")
    assert [ok for _, _, ok in _sites()] == [True]


# ── Lane Y7: every long-press menu also has a VISIBLE door on touch ──────────────────────────────────────────────
#
# A hold is invisible (Apple HIG: an action behind a hidden gesture needs a visible way in). Every file that
# registers a long-press menu must render `<MoreDoor` (components/mobile/MoreDoor.jsx: a "⋯" drawn only on a coarse
# pointer / no-hover device that opens THE SAME menu), or be listed in MORE_DOOR_EXEMPT with the reason its touch
# door is somewhere visible already. A reason that starts with "OPEN:" is a known gap, reported, not a door.
LONG_PRESS_REG = re.compile(
    r"\buseLongPress(?:Binder)?\(|\blongPressProps\(|\bLONG_PRESS_MS\b|\blongPressRef\b"
)
MORE_DOOR = re.compile(r"<MoreDoor\b")

MORE_DOOR_EXEMPT = {
    # the ticker-actions menu's own definition: its door is the ⋯ in TickerHubSheet (a tap on any TickerPopup ticker
    # opens the hub on touch) and in the TickerPopup modal header
    "components/TickerActions.jsx": "definition of the ticker menu; doors in mobile/TickerHubSheet.jsx and TickerPopup.jsx",
    "pages/screener/shell/ResultCards.jsx": "the symbol is a PanelTicker (TickerPopup): a tap opens the ticker hub, whose ⋯ opens this menu",
    "pages/screener/shell/VirtualResults.jsx": "the symbol is a PanelTicker (TickerPopup): a tap opens the ticker hub, whose ⋯ opens this menu",
    "pages/desk/ArticleReader.jsx": "a tap on a body chip opens TickerPopup's modal, whose header ⋯ opens this same ticker menu",
    "components/chart/legend/IndicatorChip.jsx": "the chip itself is the door: a tap opens the same menu (role=button, aria-haspopup=menu); on the phone shell a tap opens the study's editor",
    "components/chart/ChartDrawingOverlay.jsx": "a tapped drawing shows DrawingQuickBar on a coarse pointer; its Style button opens the same DrawingContextMenu",
    "pages/journal-2-0/board/WorkspaceBar.jsx": "Boards (in the bar, and on a phone in its visible ⋯ menu) opens BoardsPanel with the same verbs for the open board (rename, duplicate, move, delete)",
    "pages/screener/workspace/BoardTabs.jsx": "the visible Layouts button beside the tabs has the same verbs for the open board (rename, duplicate, delete)",
    "pages/journal-2-0/components/accounts/AccountSelector.jsx": "the hold only offers Delete account; Journal > Accounts shows a visible Delete button per account",
    "components/voice/FloatingOrb.jsx": "OPEN: owner ruling 2026-12-19 (one floating control on touch); the first-run coachmark names the hold. A visible door needs an owner call",
    "pages/LiveFlow.jsx": "OPEN: Options Flow / Live Flow files are Ravi's (partner-owned); the chart hold has no visible door yet",
    "pages/LiveFlowMassive.jsx": "OPEN: Options Flow / Live Flow files are Ravi's (partner-owned); the chart hold has no visible door yet",
    "pages/OptionsFlow.jsx": "OPEN: Options Flow redesign files are Ravi's (partner-owned); the chart hold has no visible door yet",
    "pages/journal-2-0/components/notebook/widgetBuilder/sections/MeasureSection.jsx": "not a menu: the hold only reveals the measure's own description, which is also its accessible description",
    "components/chart/ChartMarginHandles.jsx": "the hold on an arrow opens its colour picker; the visible door is the chart menu's \"Margin arrow color…\" item (StockChart, reached by the chart's ⋯), which opens the same picker through registerDoor",
}


def _long_press_files(root=None):
    root = root or ROOT
    out = []
    for p in sorted(root.rglob("*")):
        if p.suffix not in (".js", ".jsx") or ".test." in p.name or "__tests__" in p.parts:
            continue
        rel = p.relative_to(root)
        if any(part in SKIP_PARTS for part in rel.parts) or p.name == "useLongPress.js":
            continue
        src = p.read_text(encoding="utf-8")
        if LONG_PRESS_REG.search(src):
            out.append((rel.as_posix(), bool(MORE_DOOR.search(src))))
    return out


def test_every_long_press_menu_has_a_visible_door_or_a_written_exemption():
    missing = [f for f, door in _long_press_files() if not door and f not in MORE_DOOR_EXEMPT]
    assert not missing, (
        "a long-press menu with no visible ⋯ door on touch (render <MoreDoor> with the same handler, or add the file "
        "to MORE_DOOR_EXEMPT with where its visible door is): " + ", ".join(missing)
    )


def test_more_door_exemptions_are_not_stale():
    files = dict(_long_press_files())
    stale = [f for f in MORE_DOOR_EXEMPT if f not in files]
    assert not stale, f"exempt but no longer registers a long-press: {stale}"
    doubled = [f for f in MORE_DOOR_EXEMPT if files.get(f)]
    assert not doubled, f"has a <MoreDoor> now; drop its exemption: {doubled}"
    for f, why in MORE_DOOR_EXEMPT.items():
        assert len(why) > 20, f"{f}: an exemption needs its reason"


# The surfaces this lane gave a door, and the handler each must share with its hold (one menu, never a second copy).
DOORS = {
    "pages/charts/WidgetHeader.jsx": "openTabMenu(e, activeTabEntry)",
    "pages/charts/LayoutDock.jsx": "openPinMenu(e, activeSlot)",
    "pages/charts/widgets/VolumeScanWidget.jsx": "onContext(ev, e.sym)",
    "pages/Watchlists.jsx": "onOpen={onRowMenu}",
    "components/StockChart.jsx": "chartMenuDoorRef.current?.(",
    "components/mobile/TickerHubSheet.jsx": "tickerActions.openMenu(e, sym)",
    "components/TickerPopup.jsx": "tickerActions.openMenu(e, activeSym)",
    "pages/calendar/CalendarDayTable.jsx": "openMenu(ev, e.sym)",
    "pages/calendar/EarningsCard.jsx": "openMenu(ev, entry.sym)",
    "pages/calendar/EarningsTile.jsx": "openMenu(ev, e.sym)",
    "pages/calendar/WireView.jsx": "ta.openMenu(ev, r.sym)",
    "pages/ThemeTrackerPage.jsx": "tickerActions.openMenu(ev, h.sym)",
}


def test_each_door_opens_the_same_menu_as_its_hold():
    for rel, token in DOORS.items():
        src = (ROOT / rel).read_text(encoding="utf-8")
        assert MORE_DOOR.search(src), f"{rel} lost its ⋯ door"
        assert token in src, f"{rel}: its door no longer calls the hold's own handler ({token})"
    lp = (ROOT / "pages/charts/LayoutDock.jsx").read_text(encoding="utf-8")
    assert "pinPressFor((e) => { if (!isProvisional) openPinMenu(e, slot) })" in lp
    sc = (ROOT / "components/StockChart.jsx").read_text(encoding="utf-8")
    # ({ door: true }: the door says it is the door, so "Report this bar" can name the bar a finger last held)
    assert "openMenuAt(Math.max(rect.left + 1, x), Math.max(rect.top + 1, y), null, { door: true })" in sc
    # the chart door sits LEFT of the price scale (over the plot's top margin), never over the price labels: it reads
    # the chart's own axis width like the scale toggle, and stays hidden until it has it (live 2026-12-21: at the
    # wrapper's right edge it covered the top price label)
    assert "applyPriceAxisW(chartDoorRef.current)" in sc and "buttonRef={chartDoorRefCb}" in sc
    css = (ROOT / "components/StockChart.module.css").read_text(encoding="utf-8")
    assert "right: calc(var(--price-axis-w, 56px) + 2px);" in css
    assert ".wrapper > .chartMoreDoor:not([data-axis-w]) { visibility: hidden; }" in css
    # the calendar doors get the SAME useTickerActions() whose longPressProps the hold spreads: the table and the week
    # tiles take openMenu from the parent that owns `ta`, beside its longPressProps
    dt = (ROOT / "pages/calendar/CalendarDayTable.jsx").read_text(encoding="utf-8")
    assert "longPressProps={ta.longPressProps} openMenu={ta.openMenu}" in dt
    wk = (ROOT / "pages/calendar/WeekView.jsx").read_text(encoding="utf-8")
    assert wk.count("longPressProps={ta.longPressProps} openMenu={ta.openMenu}") == 3
    assert "longPressProps={longPressProps} openMenu={openMenu}" in wk
    # the margin-arrow picker: the chart menu item calls the door ChartMarginHandles registers, and that door calls
    # the very menuRef the arrow's hold calls (one picker, ChartMarginArrows)
    assert "if (marginArrowsDoorRef.current) items.push({ id: 'pr-arrow-color', label: 'Margin arrow color…', onSelect: () => marginArrowsDoorRef.current?.('top') })" in sc
    assert "registerDoor={registerMarginArrowsDoor}" in sc
    mh = (ROOT / "components/chart/ChartMarginHandles.jsx").read_text(encoding="utf-8")
    assert "menuRef.current?.(which, r.left, r.bottom + 4, el.ownerDocument)" in mh
    assert "menuRef.current?.(which, x, y, target.ownerDocument)" in mh


def test_the_door_is_touch_only_44px_and_named():
    jsx = (ROOT / "components/mobile/MoreDoor.jsx").read_text(encoding="utf-8")
    css = (ROOT / "components/mobile/MoreDoor.module.css").read_text(encoding="utf-8")
    assert "aria-label={`More actions for ${label}`}" in jsx
    base = css.split("@media")[0]
    assert re.search(r"\.door\s*\{[^}]*display:\s*none", base), "the door must be hidden by default (mouse desktop)"
    assert "min-width: var(--tap-min)" in base and "min-height: var(--tap-min)" in base
    assert re.search(r"@media \(pointer: coarse\), \(hover: none\)\s*\{\s*\.door\s*\{\s*display:\s*inline-flex", css)
    # design tokens only: no colour literal in the door's own sheet
    assert not re.search(r"#[0-9a-fA-F]{3,8}\b|rgba?\(", css)


def test_the_door_rail_fails_a_hold_without_a_door(tmp_path, monkeypatch):
    bad = tmp_path / "Hold.jsx"
    bad.write_text("const lp = useLongPress(open)\nexport default () => <div {...lp}>x</div>\n", encoding="utf-8")
    assert _long_press_files(tmp_path) == [("Hold.jsx", False)]
    bad.write_text("const lp = useLongPress(open)\nexport default () => <div {...lp}>x<MoreDoor label='x' onOpen={open} /></div>\n",
                   encoding="utf-8")
    assert _long_press_files(tmp_path) == [("Hold.jsx", True)]
