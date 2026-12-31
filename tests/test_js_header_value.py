"""(2026-12-30) `header: true` puts a program's number in the chart's header bar (`headerFromProgram.test.js` holds the save);
the writer is told of it, and that it is for a member who asks for the header."""
import re

from api.services import script_js_conversation as sjc


def test_the_writer_is_told_of_the_header_and_when_to_use_it():
    assert re.search(r"`header: true`[^\n]*HEADER BAR[^\n]*Only when the member asks[^\n]*once saved", sjc.contract())
