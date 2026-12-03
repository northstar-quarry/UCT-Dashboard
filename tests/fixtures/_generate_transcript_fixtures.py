"""Deterministic generator for the call-transcript fixtures -- SYNTHETIC text only.

Run from the repo root:  python tests/fixtures/_generate_transcript_fixtures.py

It writes, byte-for-byte:
  * tests/fixtures/fmp_transcript_excerpts.json          -- two hand-written transcript excerpts
  * tests/fixtures/call_recap_bullet_anchor_response.json -- a recorded-SHAPE model response against excerpt 1
  * app/src/components/calendar/__fixtures__/callRecapAnchored.json
        -- call_recap_grounded.finish_from_message's real output for that response (the UI test renders it, and
           tests/test_call_recap_bullet_anchors.py fails if the two drift)

Every word below is invented for tests ("Example Holdings", fictional speakers). Nothing is copied from any earnings
call or from any data vendor. The excerpts keep the STRUCTURAL properties the segmenter rails were written against:
  * excerpt 1 (key ``DIS_2026Q3_qa_excerpt``, kept for test stability): three line-anchored turns, the second opened by a
    credentialed name with a COMMA ("..., C.F.A."), the third by a name with a curly apostrophe; no
    "question-and-answer" phrasing; the third turn is long enough for the fixed character offsets the anchor tests use;
  * excerpt 2 (key ``AAPL_2026Q3_hand_off_excerpt``): one executive speaks three times and a turn ending in "Thanks."
    sits directly above that executive's name line, the case where the old boundary glued the trailing word onto the
    next speaker's name.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

MODERATOR = "Avery Quinn Example, C.F.A."
EXEC_APOS = "Jordan D’Synthwell"
EXEC_REPEAT = "Morgan Lee"
EXEC_CFO = "Riley Park"

OPERATOR_1 = (
    "This is a synthetic test transcript written for the UCT segmentation fixtures. The results release for Example "
    "Holdings and its quarterly filing were posted on the fictional investor page this morning. Please note that "
    "nothing in this excerpt is a real statement by any company. I will now hand the call to the moderator."
)
MODERATOR_1 = (
    "Good morning, everyone. Thanks for dialing in to this Example Holdings synthetic results call. With me is our "
    "fictional chief executive, who will cover the widget business, the gadget segment and the outlook for the "
    "imaginary coming year. Our remarks may include placeholder statements that are not forecasts of anything. "
    "With that, over to our chief executive."
)
EXEC_1 = (
    "Thank you, and good morning. Example Holdings is a made-up company, so let me walk through the made-up quarter. "
    "The widget unit delivered what we'd call its seventh straight-line period of steady placeholder growth, and our team kept every "
    "fixture line short and easy to check. In the gadget segment, subscriber counts for the pretend service rose "
    "again, which we credit to the sample bundle. We reiterated the full-year placeholder outlook we gave last time. "
    "I’d also note that the doodad division opened two fictional parks this period, and that the team's synthetic "
    "pipeline remains on schedule for the imaginary holiday season."
)

EXCERPT_1 = f"Operator: {OPERATOR_1}\n{MODERATOR}: {MODERATOR_1}\n{EXEC_APOS}: {EXEC_1}"

EXCERPT_2 = "\n\n".join([
    f"Operator: Good afternoon and welcome to the Sample Devices synthetic quarterly call. All of this text is "
    f"invented for tests. I will now turn the call over to {EXEC_REPEAT}.",
    f"{EXEC_REPEAT}: Thank you. This fictional quarter was a placeholder record for our pretend phone line, and the "
    f"imaginary services business grew again. I want to thank the sample team for their invented hard work. "
    f"Now I'll hand it to {EXEC_CFO}.",
    f"{EXEC_CFO}: Thanks, {EXEC_REPEAT.split()[0]}. Synthetic revenue rose versus the prior made-up period and "
    f"placeholder gross margin landed inside the illustrative range. Operating expenses were in line with the "
    f"fictional plan. Back to you. Thanks.",
    f"{EXEC_REPEAT}: Before we open the line, a word on the made-up product roadmap. We expect several invented "
    f"launches across the pretend lineup and we remain focused on the imaginary customer.",
    "Operator: We will take our first synthetic question from Casey Analyst of Example Research.",
    "Casey Analyst: Thanks for taking the question. Could you talk about the pretend demand trend?",
    f"{EXEC_REPEAT}: Sure. Demand for the sample products was healthy across every fictional region we track. "
    f"Thanks.",
])

EXCERPTS = {
    "_synthetic": "SYNTHETIC: hand-written by tests/fixtures/_generate_transcript_fixtures.py; not from any call.",
    "DIS_2026Q3_qa_excerpt": EXCERPT_1,
    "AAPL_2026Q3_hand_off_excerpt": EXCERPT_2,
}

# Fixed offsets tests/test_call_recap_bullet_anchors.py slices turn 2 at; the evidence below reuses them.
B0 = (186, 300)
B1 = (306, 375)
B2 = (41, 184)


def _segments():
    sys.path.insert(0, str(ROOT))
    import api.services.fmp_transcripts as ft
    return ft._segment(EXCERPT_1)


def _model_payload(segs):
    c = segs[2]["content"]
    for a, b in (B0, B1, B2):
        assert not c[a].isspace() and not c[b - 1].isspace(), (a, b)
    head, tail = c[B2[0]:B2[0] + 60], c[B2[1] - 50:B2[1]]
    assert "'" in tail, "bullet 2 must carry a smart apostrophe through the gate"
    ev2 = f"{head} … {tail.replace(chr(39), '’')}"
    return {
        "headline": "Example Holdings posts a synthetic quarter and keeps its placeholder outlook",
        "sentiment": "positive",
        "sentiment_detail": {
            "score": 1,
            "label": "constructive",
            "rationale": "Synthetic rationale for a test fixture.",
            "drivers": ["placeholder driver one", "placeholder driver two"],
        },
        "bullets": [
            {"text": "Widget unit posted another period of steady placeholder growth (synthetic).",
             "evidence": c[B0[0]:B0[1]]},
            {"text": "Pretend-service subscriber counts rose again on the sample bundle.",
             "evidence": c[B1[0]:B1[1]]},
            {"text": "Management reiterated the placeholder full-year outlook.",
             "evidence": ev2},
            {"text": "Widget margins are guided sharply higher next year.",
             "evidence": "We now expect widget margins to expand by 40% next fiscal year."},
            {"text": "Both segments grew compared with last year.",
             "evidence": "The widget and gadget businesses both did better than a year ago."},
            {"text": "The team says it is on track.",
             "evidence": "growth was ok"},
        ],
        "quotes": [{"topic": "outlook", "quote": c[B2[0]:B2[0] + 90]}],
        "forward_looking": [],
        "guidance": "maintained",
        "guidance_detail": "Synthetic outlook reiterated.",
        "qa_highlights": [],
        "speakers": [{"name": EXEC_APOS, "role": "CEO"}],
    }


class _Block:
    type = "text"

    def __init__(self, text):
        self.text = text


class _Usage:
    def __init__(self, i, o):
        self.input_tokens, self.output_tokens = i, o


class _Message:
    def __init__(self, text, stop_reason, usage):
        self.stop_reason = stop_reason
        self.content = [_Block(text)]
        self.usage = _Usage(*usage)


def _dump(doc, indent):
    return json.dumps(doc, indent=indent, ensure_ascii=False) + "\n"


def build():
    segs = _segments()
    payload = _model_payload(segs)
    response = {
        "_note": ("SYNTHETIC recorded-SHAPE model response for the grounded call recap (TERM-044), written by "
                  "tests/fixtures/_generate_transcript_fixtures.py against the synthetic excerpt "
                  "DIS_2026Q3_qa_excerpt (key name kept for test stability). Bullets 0-2 carry passages from the "
                  "excerpt (2 via an ellipsis and a smart apostrophe); 3 is hallucinated, 4 is a paraphrase, 5 is too "
                  "short to be a passage. No network: the tests feed this through finish_from_message."),
        "_synthetic": True,
        "transcript_fixture": "DIS_2026Q3_qa_excerpt",
        "stop_reason": "end_turn",
        "usage": {"input_tokens": 1000, "output_tokens": 100},
        "text": json.dumps(payload, ensure_ascii=False),
    }
    import api.services.call_recap_grounded as g
    msg = _Message(response["text"], response["stop_reason"],
                   (response["usage"]["input_tokens"], response["usage"]["output_tokens"]))
    out = g.finish_from_message("DIS", {"segments": segs, "quarter": "2026Q3"}, msg)
    out.pop("_usage", None)
    ui = {
        "_note": ("SYNTHETIC: the grounded recap exactly as call_recap_grounded.finish_from_message produces it from "
                  "tests/fixtures/call_recap_bullet_anchor_response.json against the synthetic transcript excerpt. "
                  "Regenerate with tests/fixtures/_generate_transcript_fixtures.py; never hand-edit."),
        "recap": json.loads(json.dumps(out)),
    }
    return {
        ROOT / "tests" / "fixtures" / "fmp_transcript_excerpts.json": _dump(EXCERPTS, 1),
        ROOT / "tests" / "fixtures" / "call_recap_bullet_anchor_response.json": _dump(response, 2),
        ROOT / "app" / "src" / "components" / "calendar" / "__fixtures__" / "callRecapAnchored.json": _dump(ui, 2),
    }


if __name__ == "__main__":
    # The excerpts must exist on disk before the recap is derived from them, so write them first.
    first = ROOT / "tests" / "fixtures" / "fmp_transcript_excerpts.json"
    first.write_text(_dump(EXCERPTS, 1), encoding="utf-8", newline="\n")
    for path, text in build().items():
        path.write_text(text, encoding="utf-8", newline="\n")
        print(f"wrote {path.relative_to(ROOT)}")
