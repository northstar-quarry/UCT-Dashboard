"""The Notebook's doors, as the walks press them: one place that knows which menu or window holds what.

Every name here is read from the product's own files at import, so a renamed control is a plain error that says which name
is gone, never a 30-second timeout in an evidence run. The functions take a Playwright page (or a locator inside one) and
import nothing of Playwright themselves, so a pytest rail can import this file in CI, where no browser is installed.

  the list's "…"          the menu "Options for the Notebook": Today's note, Export, My tools, Manage templates; on a phone
                          also "More ways to start a note" and "Trade journal tools"
  the ▾ beside "+ New"    the window "New note": the note types, the member's templates, then "Other ways to start"
                          (Voice note, Import notes, Draft a review with the three reviews under it)
  a card in a note        the one "…" of the card, "Options for this card", whose last row is "Remove"
  one of several          `choose`: the app's own list (a button named "Category: Trade plans" that opens a listbox)
"""
from __future__ import annotations

import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
J2 = REPO / "app" / "src" / "pages" / "journal-2-0"
NB = J2 / "components" / "notebook"


def grab(pattern: str, path: Path, group: int = 1) -> str:
    """The words `pattern` finds in one of the product's files, or an error that names both."""
    m = re.search(pattern, path.read_text(encoding="utf-8"))
    if not m:
        raise RuntimeError(f"the walk's anchor {pattern!r} is no longer in {path.name}")
    return m.group(group)


OPTIONS = grab(r'<MenuRows menu=\{moreMenu\} items=\{moreMenuItems\} label="([^"]+)"', J2 / "tabs" / "NotebookTab.jsx")
NEW_WAYS = grab(r"key: 'template', label: '([^']+)'", J2 / "tabs" / "NotebookTab.jsx")
NEW_NOTE_WINDOW = "New note"
CARD_MENU = grab(r"export const CARD_MENU = '([^']+)'", NB / "CardMenu.jsx")
INSERT_PANEL = grab(r"export const INSERT_PANEL = '([^']+)'", NB / "WidgetPalette.jsx")
DRAFT_REVIEW_ROW = grab(r'<PickerRow icon="edit" name="([^"]+)"', NB / "TemplatePicker.jsx")
VOICE_ROW = grab(r'<PickerRow icon="mic" name="([^"]+)"', NB / "TemplatePicker.jsx")
IMPORT_ROW = grab(r'<PickerRow icon="upload" name="([^"]+)"', NB / "TemplatePicker.jsx")
NOTE_ACTION = grab(r'export const NOTE_ACTION = "([^"]+)"', NB / "TodayHome.jsx")
NEW_PROPERTY = grab(r"\n\s+(New property)\n", NB / "PropertiesSection.jsx")
ALERT_SET = grab(r"className=\{styles\.armed\}>([^<]+)<", NB / "ChartPlanPanel.jsx")
MORE_NOTE_ACTIONS = grab(r"export const MORE_NOTE_ACTIONS = '([^']+)'", NB / "NoteMoreMenu.jsx")
TABLE_MENU = grab(r"export const TABLE_MENU_LABEL = '([^']+)'", NB / "TableToolbar.jsx")
CAPTURE_WINDOW = grab(r'<FormWindow title="([^"]+)" width=\{500\}', NB / "CaptureDialog.jsx")
FROM_THE_WEB = grab(r"\['source', '([^']+)'\]", NB / "CaptureDialog.jsx")
CAPTURE_ANYWHERE = grab(r"<h3 id=\{headingId\} className=\{styles\.heading\}>([^<]+)</h3>", NB / "CaptureDoors.jsx")
EMPTY_LIST = grab(r"<p>(No notes yet)</p>", J2 / "tabs" / "NotebookTab.jsx")
CHANGE_NOTES = grab(r"const CHANGE = \['change', '([^']+)'\]", NB / "NotebookAiPanel.jsx")


def shown(loc, timeout: int = 8000) -> bool:
    try:
        loc.first.wait_for(state="visible", timeout=timeout)
        return True
    except Exception:  # noqa: BLE001 -- "not there" is an answer; the step that asked records it
        return False


def page_of(scope):
    """The page a locator belongs to; a page is its own."""
    p = getattr(scope, "page", None)
    return p if p is not None else scope


def choice(scope, name: str):
    """The control of a "one of several" choice by its label: the app's own list button, else the browser's own select."""
    own = scope.locator(f'button[aria-haspopup="listbox"][aria-label^="{name}: "]').filter(visible=True)
    return own if own.count() else scope.get_by_role("combobox", name=name)


def chosen(scope, name: str) -> str:
    """The words of the chosen option."""
    c = choice(scope, name).first
    if c.evaluate("e => e.tagName") == "SELECT":
        return c.evaluate("e => (e.options[e.selectedIndex] || {}).textContent || ''").strip()
    return (c.get_attribute("aria-label") or "").split(": ", 1)[-1].strip()


def options(scope, name: str) -> list[str]:
    """The words of every option, with the list closed again afterwards."""
    c = choice(scope, name).first
    if c.evaluate("e => e.tagName") == "SELECT":
        return [t.strip() for t in c.locator("option").all_inner_texts()]
    c.click()
    lst = page_of(scope).get_by_role("listbox", name=name, exact=True)
    lst.first.wait_for(state="visible", timeout=10000)
    out = [re.sub(r"\s+", " ", t).strip() for t in lst.first.get_by_role("option").all_inner_texts()]
    page_of(scope).keyboard.press("Escape")
    return out


def choose(scope, name: str, label=None, *, value=None, index=None, timeout: int = 10000) -> None:
    """Pick an option by its words (a text or a pattern), by its place, or, on a browser's own select, by its value."""
    c = choice(scope, name).first
    c.wait_for(state="visible", timeout=timeout)
    if c.evaluate("e => e.tagName") == "SELECT":
        if value is not None:
            c.select_option(value)
        elif index is not None:
            c.select_option(index=index)
        else:
            c.select_option(label=label)
        return
    if label is None and index is None:
        raise ValueError(f"{name}: the app's own list is picked from by its words, not by the value {value!r}")
    c.click(timeout=timeout)
    lst = page_of(scope).get_by_role("listbox", name=name, exact=True).first
    lst.wait_for(state="visible", timeout=timeout)
    row = lst.get_by_role("option").nth(index) if index is not None else lst.get_by_role("option", name=label, exact=isinstance(label, str)).first
    row.click(timeout=timeout)


def options_menu(p):
    """Open the notes list's "…" and give its menu."""
    btn = p.get_by_role("button", name=OPTIONS, exact=True).filter(visible=True).first
    btn.wait_for(state="visible", timeout=30000)
    if btn.get_attribute("aria-expanded") != "true":
        btn.click(timeout=15000)
    menu = p.get_by_role("menu", name=OPTIONS)
    menu.first.wait_for(state="visible", timeout=10000)
    return menu.first


def options_row(p, name: str) -> None:
    """Press one row of the "…"."""
    options_menu(p).get_by_role("menuitem", name=name, exact=True).first.click(timeout=15000)


def new_note_window(p):
    """The window "New note", the way a member opens it: the ▾ beside "+ New", or on a phone the row of the "…"."""
    caret = p.get_by_role("button", name=NEW_WAYS, exact=True).filter(visible=True)
    if shown(caret, 15000):
        caret.first.click(timeout=15000)
    else:
        options_row(p, NEW_WAYS)
    win = p.get_by_role("dialog", name=NEW_NOTE_WINDOW, exact=True)
    win.first.wait_for(state="visible", timeout=30000)
    return win.first


def new_note_row(p, name: str, win=None):
    """One row of that window by its name ("Voice note", "Draft a review", ...)."""
    row = (win if win is not None else new_note_window(p)).get_by_role("button", name=name, exact=True).first
    row.wait_for(state="visible", timeout=20000)
    return row


def draft_review(p, label: str) -> None:
    """New note > Draft a review > one of the three reviews."""
    win = new_note_window(p)
    if not win.get_by_role("button", name=label, exact=True).count():
        new_note_row(p, DRAFT_REVIEW_ROW, win).click(timeout=15000)
    new_note_row(p, label, win).click(timeout=15000)


def note_menu(p):
    """The open note's own menu ("More note actions"): Lock, Archive, Save as template, Open a note beside, Export, ..."""
    panel = p.get_by_role("group", name=MORE_NOTE_ACTIONS, exact=True).filter(visible=True)
    if not panel.count():
        p.get_by_role("button", name=MORE_NOTE_ACTIONS, exact=True).filter(visible=True).first.click(timeout=15000)
    panel.first.wait_for(state="visible", timeout=10000)
    return panel.first


def change_notes(p):
    """The "Change notes" part of the Notebook's AI window: the list's "AI" button, then its tab."""
    tab = p.get_by_role("tab", name=CHANGE_NOTES, exact=True).filter(visible=True)
    if not tab.count():
        p.get_by_role("button", name="AI", exact=True).filter(visible=True).first.click(timeout=20000)
    tab.first.wait_for(state="visible", timeout=20000)
    tab.first.click(timeout=10000)
    return p.get_by_role("tabpanel", name=CHANGE_NOTES, exact=True).first


def library_filter(lib, name: str, option: str) -> None:
    """The Template library's Filter: open it, open one of its lists ("Type", "Trading style", "Category"), pick."""
    lib.get_by_role("button", name=re.compile(r"^Filter(,|$)")).first.click(timeout=15000)
    menu = lib.get_by_role("menu", name="Filter").first
    menu.wait_for(state="visible", timeout=10000)
    menu.get_by_role("menuitem", name=re.compile(rf"^{re.escape(name)}(:|$)")).first.click(timeout=10000)
    menu.get_by_role("menuitemradio", name=option, exact=True).first.click(timeout=10000)


def library_filter_options(lib, name: str) -> list[str]:
    """The words of one of the Filter's lists, with the menu closed again; [] when the menu has no such list."""
    lib.get_by_role("button", name=re.compile(r"^Filter(,|$)")).first.click(timeout=15000)
    menu = lib.get_by_role("menu", name="Filter").first
    menu.wait_for(state="visible", timeout=10000)
    row = menu.get_by_role("menuitem", name=re.compile(rf"^{re.escape(name)}(:|$)"))
    out: list[str] = []
    if row.count():
        row.first.click(timeout=10000)
        out = [re.sub(r"\s+", " ", t).strip() for t in menu.get_by_role("menuitemradio").all_inner_texts()]
        page_of(lib).keyboard.press("Escape")
    page_of(lib).keyboard.press("Escape")
    return out


def item_row(scope, name: str, row: str) -> None:
    """Press a row of the "…" of one item in a list ("Options for <its name>")."""
    label = f"Options for {name}"
    btn = scope.get_by_role("button", name=label, exact=True).first
    btn.wait_for(state="visible", timeout=20000)
    btn.scroll_into_view_if_needed(timeout=5000)
    btn.click(timeout=10000)
    page_of(scope).get_by_role("menu", name=label).get_by_role("menuitem", name=row, exact=True).first.click(timeout=10000)


def card_row(card, name) -> None:
    """Press a row of a card's own "…"."""
    card.hover()
    card.get_by_role("button", name=CARD_MENU, exact=True).first.click(timeout=15000)
    page_of(card).get_by_role("menu", name=CARD_MENU).get_by_role("menuitem", name=name, exact=isinstance(name, str)).first.click(timeout=15000)
