"""Wave 7 lane H, fix round 1 -- review M-10: the editor refuses an image the
server would refuse BEFORE uploading it (tiptap.js `uploadInlineImage`), so a
phone does not ship a multi-megabyte HEIC only to learn "Only PNG/JPG/GIF/WebP
images allowed".

⛔ That makes the allowed types and the size limit ONE FACT IN TWO FILES. This
rail PARSES the client's constants out of tiptap.js (it does not restate
them -- a copy here would be a third authority) and pins them to the server's:
the types to `notes._ALLOWED_IMAGE_MIMES`, the size to the cap the `/images`
door enforces, and the refusal sentences to what the server says. Client
stricter than the server => a member refused an image the server takes;
looser => the upload the pre-check exists to save.

⛔ THE SIZE IS THE `/images` DOOR'S CAP, NOT THE STORED IMAGE'S. The pre-check
guards `POST /notes/{id}/images`, which reads up to the media policy's SOURCE
cap (`media_policy.MEDIA_SOURCE_MAX_BYTES`, 25 MB) and downsizes a larger
image itself. This rail pinned the client to `notes._MAX_IMAGE_BYTES` (5 MB,
what a STORED inline image may weigh) after the door had moved, so the editor
refused a pasted 5-25 MB image the server would have taken: "client stricter
than the server", held in place by the rail meant to prevent it. The door's
own declaration is read below, so a door that moves to another constant fails
HERE, by name.
"""
from __future__ import annotations

import ast
import pathlib
import re

from api.services.journal_two import media_policy, notes

ROOT = pathlib.Path(__file__).resolve().parents[1]
TIPTAP = ROOT / "app/src/pages/journal-2-0/lib/tiptap.js"
ROUTER = ROOT / "api/routers/journal_two.py"
NOTES = pathlib.Path(notes.__file__)


def _js_const(name: str) -> str:
    src = TIPTAP.read_text(encoding="utf-8")
    m = re.search(rf"export const {name} = (.+)$", src, re.MULTILINE)
    assert m, f"tiptap.js no longer declares {name}"
    return m.group(1).strip()


def test_the_client_accepts_EXACTLY_the_types_the_server_accepts():
    raw = _js_const("INLINE_IMAGE_MIMES")
    client = set(ast.literal_eval(raw))
    assert client, "non-vacuity: parsed an empty list"
    assert client == set(notes._ALLOWED_IMAGE_MIMES)


def test_the_images_door_enforces_the_cap_this_rail_reads():
    """The door's own declaration, read from the router's source (importing the router is
    the whole app). `tests/test_notebook_upload_cap.py` holds the door's behaviour to the
    same constant; this holds the NAME, so the client is re-pointed when the door is."""
    router = ROUTER.read_text(encoding="utf-8")
    assert re.search(
        r'_NOTE_MEDIA_UPLOAD = body_cap\.capped_upload\(\s*"file",\s*lambda: media_policy\.MEDIA_SOURCE_MAX_BYTES,',
        router), "the /images upload cap is no longer media_policy.MEDIA_SOURCE_MAX_BYTES"
    door = re.search(r'@router\.post\("/notes/\{note_id\}/images"\)\s*async def \w+\((.*?)\) ->', router, re.DOTALL)
    assert door, "the /images door is no longer declared in routers/journal_two.py"
    assert "Depends(_NOTE_MEDIA_UPLOAD)" in door.group(1), door.group(1)


def test_the_client_size_limit_IS_the_images_doors():
    raw = _js_const("INLINE_IMAGE_MAX_BYTES")
    assert re.fullmatch(r"[\d\s*]+", raw), raw          # a product of integers, nothing else
    assert eval(raw, {"__builtins__": {}}) == media_policy.MEDIA_SOURCE_MAX_BYTES   # noqa: S307 -- digits and *


def test_the_client_refuses_a_type_in_the_servers_words():
    js = TIPTAP.read_text(encoding="utf-8")
    server = NOTES.read_text(encoding="utf-8")
    sentence = "Only PNG/JPG/GIF/WebP images allowed"
    assert f'"{sentence}"' in server, f"the server no longer says {sentence!r}"
    assert f"'{sentence}'" in js, f"the client pre-check no longer says {sentence!r}"


def test_the_client_size_sentence_states_the_doors_limit():
    """The size refusal is the client's own sentence about an IMAGE (the door's,
    `notes.FILE_TOO_BIG_SENTENCE`, is about files and scanned pages). What a member
    must be able to trust is the NUMBER: the same megabytes in both, and the cap's."""
    megabytes, remainder = divmod(media_policy.MEDIA_SOURCE_MAX_BYTES, 1024 * 1024)
    assert remainder == 0, "the cap is no longer a whole number of MB: reword both sentences"
    js = TIPTAP.read_text(encoding="utf-8")
    said = re.findall(r"'Image must be < (\d+) MB'", js)
    assert said, "the client pre-check no longer says 'Image must be < N MB'"
    assert [int(n) for n in said] == [megabytes], said
    assert f"the {megabytes} MB limit" in notes.FILE_TOO_BIG_SENTENCE
