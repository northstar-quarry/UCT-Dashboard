"""The `rth_rows` ladder is ONE list in two languages (2026-12-09, review of #4438): the client rounds a view's need up
onto app/src/data/barStore/barsUrl.js RTH_ROWS_LADDER (so pane widths never fragment the edge's copies) and the server
rounds any N up onto api/services/bars_rth_window.py RTH_ROWS_LADDER. Pinned equal here."""
import re
from pathlib import Path

from api.services import bars_rth_window as rw

JS = Path(__file__).resolve().parents[1] / "app" / "src" / "data" / "barStore" / "barsUrl.js"


def test_the_client_and_server_ladders_are_one_list():
    m = re.search(r"export const RTH_ROWS_LADDER = Object\.freeze\(\[([^\]]*)\]\)", JS.read_text(encoding="utf-8"))
    assert m, "barsUrl.js RTH_ROWS_LADDER not found"
    assert tuple(int(x) for x in m.group(1).split(",")) == rw.RTH_ROWS_LADDER


def test_every_client_rung_is_a_fixed_point_of_the_server_rounding():
    for v in rw.RTH_ROWS_LADDER:
        assert rw.ladder(v) == v
