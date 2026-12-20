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
    "pages/journal-2-0/board/JournalWorkspace.jsx": "boardTabPressFor(",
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
