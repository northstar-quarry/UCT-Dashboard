"""The browser's turn ceiling IS the door's.

After a Stop the Create Indicator dock tells a member by when the stopped request will have ended on the door
(`studio/stoppedTurn.js`): one whole-turn ceiling after the press. It reads that ceiling from
`authoringSession.TURN_CEILING_MS`, which cannot be read from the server, so it is held equal here to the door's own
`definition_conversation.TURN_CEILING_S`, read from the browser's code with its comments stripped."""
from __future__ import annotations

import re
from pathlib import Path

from api.services import definition_conversation as dconv

SESSION = (Path(__file__).resolve().parents[1] / "app" / "src" / "components" / "chart" / "builder" / "authoring"
           / "authoringSession.js")


def _strip(text: str) -> str:
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"(^|[^:])//.*$", r"\1", text, flags=re.M)


def _ceiling_ms(code: str) -> int:
    m = re.search(r"export const TURN_CEILING_MS\s*=\s*([0-9_]+)\s*$", code, flags=re.M)
    assert m, "TURN_CEILING_MS is not where this test reads it"
    return int(m.group(1).replace("_", ""))


def test_the_browsers_turn_ceiling_is_the_doors():
    assert _ceiling_ms(_strip(SESSION.read_text(encoding="utf-8"))) == int(dconv.TURN_CEILING_S * 1000)


def test_CONTROL_the_reader_can_tell_a_different_ceiling():
    assert _ceiling_ms("export const TURN_CEILING_MS = 60_000\n") == 60_000 != int(dconv.TURN_CEILING_S * 1000)
    # a number that is only in a comment is not the ceiling
    assert re.search(r"TURN_CEILING_MS\s*=", _strip("// export const TURN_CEILING_MS = 9\n")) is None
