"""Gap audit C7: a Terminal board showing more than four panels, with an arrangement and resized splits,
saves through every server door unchanged.

The client stores such a board as ``count: 4`` plus ``shown: 6`` (older clients open its first four
panels), and adds ``arr`` / ``sizes`` only when the member used them
(``app/src/pages/terminal/boardModel.js`` ``storedShape`` / ``layoutGeometry``). The server keeps the
terminal keys opaque, so nothing here may start refusing those fields: the preferences allow-list, the
board-size bound (Charts only) and the versioned document (TERM-021) all have to let the value through.
"""
import json

from api.routers import auth
from api.services import board_bound, workspace_doc_store


def _panel(i, code, channel="A"):
    return {"id": f"p{i}", "code": code, "channel": channel, "sym": None, "args": [], "group": channel}


def _channels():
    colors = {"A": "#c9a84c", "B": "#60a5fa", "C": "#4ade80", "D": "#c084fc"}
    return [{"id": k, "name": f"Group {k}", "color": v, "sym": None, "history": []} for k, v in colors.items()]


SIX = {
    "v": 2, "count": 4, "focus": 0, "density": "comfortable", "activeChannel": "A",
    "channels": _channels(),
    "panels": [_panel(i + 1, c) for i, c in enumerate(["CAL", "DES", "GP", "CN", "FA", "MOST", "GP", "DES"])],
    "closed": [], "arr": {"6": "6b"}, "sizes": {"6b": {"r": [50, 25, 25]}, "4a": {"c": [60, 40]}}, "shown": 6,
}


def test_the_terminal_layout_key_stays_opaque_and_takes_the_new_fields():
    auth._validate_preference("terminal_layout", json.dumps(SIX))     # raises on a refusal
    assert auth._PREFERENCE_KEYS["terminal_layout"] == auth._PREF_OPAQUE
    assert auth._PREFERENCE_KEYS["terminal_boards"] == auth._PREF_OPAQUE


def test_a_saved_board_and_a_tab_copy_carrying_six_panels_pass_too():
    library = {"v": 1, "boards": [{"id": "b1", "name": "Six", "slug": "six", "layout": SIX,
                                   "updatedAt": 1, "openedAt": 1}], "presets": {}, "favorites": [], "keepCalendar": False}
    auth._validate_preference("terminal_boards", json.dumps(library))
    tabs = {"v": 1, "active": "t1", "pending": None, "pendingFrom": None,
            "tabs": [{"id": "t1", "kind": "own", "ref": None, "name": "My board", "sym": None, "copy": SIX}]}
    auth._validate_preference("terminal_board_tabs", json.dumps(tabs))


def test_the_board_size_bound_is_the_charts_boards_only():
    assert board_bound.check("terminal_layout", json.dumps(SIX), lambda: None) is None


def test_the_versioned_terminal_document_takes_it_and_reads_it_back_verbatim():
    value = json.dumps(SIX)
    doc = workspace_doc_store.doc_from_prefs({"terminal_layout": value}, workspace_doc_store.BOARD_TERMINAL)
    assert workspace_doc_store.validate_doc(doc, workspace_doc_store.BOARD_TERMINAL) is doc
    assert workspace_doc_store.parse_problem("terminal_layout", value) is None
    assert workspace_doc_store.prefs_from_doc(doc)["terminal_layout"] == value
