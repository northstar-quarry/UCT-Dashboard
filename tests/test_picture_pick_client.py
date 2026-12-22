"""The browser's picture rules ARE the server's (member-experience audit 2026-12-21, item 12).

The Create Indicator dock tells a member why a file is not attached before a turn is spent on it: the wrong kind of
file, or a picture over the size the door reads (`picturePick.pictureProblem`). It cannot read those two rules from the
server, so each is held equal here to what the server enforces (`indicator_from_image.MEDIA_TYPES`,
`MAX_IMAGE_BYTES`), read from the browser's own code with its comments stripped."""
from __future__ import annotations

import re
from pathlib import Path

from api.services import indicator_from_image as vision

PICK = (Path(__file__).resolve().parents[1] / "app" / "src" / "components" / "chart" / "builder" / "authoring"
        / "picturePick.js")


def _strip(text: str) -> str:
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"(^|[^:])//.*$", r"\1", text, flags=re.M)


def _code() -> str:
    return _strip(PICK.read_text(encoding="utf-8"))


def _types(code: str) -> set:
    m = re.search(r"export const PICTURE_TYPES\s*=\s*Object\.freeze\(\[([^\]]*)\]\)", code)
    assert m, "PICTURE_TYPES is not where this test reads it"
    return set(re.findall(r"'([^']+)'", m.group(1)))


def _max_bytes(code: str) -> int:
    m = re.search(r"export const PICTURE_MAX_BYTES\s*=\s*([0-9_ *]+)", code)
    assert m, "PICTURE_MAX_BYTES is not where this test reads it"
    total = 1
    for part in m.group(1).split("*"):
        total *= int(part.strip().replace("_", ""))
    return total


def test_the_browsers_picture_types_are_the_servers():
    assert _types(_code()) == set(vision.MEDIA_TYPES)


def test_the_browsers_picture_size_is_the_servers():
    assert _max_bytes(_code()) == vision.MAX_IMAGE_BYTES


def test_CONTROL_the_readers_can_tell_a_different_rule():
    other = "export const PICTURE_TYPES = Object.freeze(['image/png', 'image/bmp'])\nexport const PICTURE_MAX_BYTES = 4 * 1024 * 1024\n"
    assert _types(other) != set(vision.MEDIA_TYPES)
    assert _max_bytes(other) == 4 * 1024 * 1024 != vision.MAX_IMAGE_BYTES
    # a number that is only in a comment is not a rule
    assert re.search(r"PICTURE_MAX_BYTES\s*=", _strip("// export const PICTURE_MAX_BYTES = 9\n")) is None
