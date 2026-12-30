"""The `rth_rows` ladder is one list in two languages: the page rounds a view's need up onto app/src/data/barStore/drawnRows.js
RTH_ROWS_LADDER (so pane widths never split the edge's copies), and the server rounds any N up onto
api/services/bars_rth_window.py RTH_ROWS_LADDER. A rung only one of them knew would be answered with another rung's rows."""
import re
from pathlib import Path

from api.services import bars_rth_window as rw

JS = Path(__file__).resolve().parents[1] / "app" / "src" / "data" / "barStore" / "drawnRows.js"


def test_the_two_ladders_are_one_list_and_every_rung_is_served_as_itself():
    m = re.search(r"export const RTH_ROWS_LADDER = Object\.freeze\(\[([^\]]*)\]\)", JS.read_text(encoding="utf-8"))
    assert m, "drawnRows.js RTH_ROWS_LADDER not found"
    ladder = tuple(int(x) for x in m.group(1).split(","))
    assert ladder == rw.RTH_ROWS_LADDER
    assert [rw.ladder(v) for v in ladder] == list(ladder)
