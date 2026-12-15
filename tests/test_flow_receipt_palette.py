"""The receipt's stylesheet against the house palette -- and why this is its own file.

⛔⛔ IT IS SPLIT OUT BECAUSE READING `app/src` CHANGES WHICH CI LANE A TEST FILE
RUNS IN, AND THAT IS NOT A DETAIL. `tools/ci_app_src_rails.py` walks every
pytest file's AST, and any file that resolves a path under `app/src` is enrolled
in the `app-src-pytest` job of `.github/workflows/whole-app-engine-rails.yml` --
so that a pull request touching `app/src` actually MEETS the rail that checks
the two languages agree. That enrolment is automatic and correct.

⚰️ These two rails first shipped inside `tests/test_flow_alert_receipt.py`
(2026-12-12). One rail reading `tokens.css` enrolled all 82 tests in that file,
and the lane went red on a rail that has nothing to do with colour:
`test_the_page_is_registered_AHEAD_of_the_spa_catch_all` asserts
`/{full_path:path}` is mounted, and the `app-src-pytest` job builds no
front-end, so the SPA catch-all is not there to find. Nothing was wrong with
either test. The file had simply been conscripted into a lane it was not
written for.

⭐ SO THE UNIT OF ENROLMENT IS THE FILE, AND THAT IS THE THING TO DESIGN
AROUND. A rail that reads `app/src` belongs beside other rails that can run
anywhere -- offline, with the production dependency set, with no built
front-end and no `real_app` fixture. This file imports the router module and
reads a stylesheet. Nothing else. Keep it that way: adding a test here that
needs a TestClient, a built SPA or the network puts the lane back in the state
the tombstone above describes.
"""
from __future__ import annotations

import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from api.routers import flow_alert_receipt as far  # noqa: E402


# ── 14. The house palette ──────────────────────────────────────────────────

def test_the_receipt_wears_the_house_palette(): 
    """⛔⛔ ONE COLOUR, TWO FILES, PINNED AGAINST EACH OTHER.

    This page is server-rendered standalone HTML and cannot reference a CSS
    custom property, so `_CSS` carries literal hex where the app writes
    `var(--signature-panel)`. That makes it a SECOND AUTHORITY over a value --
    the defect this repo records over and over (the writer-index `FOUR`, the
    COT router's "4 routes", the nav table) -- so the rail PARSES tokens.css
    rather than restating the hex here. A third copy in this file would be the
    very thing it is meant to prevent.
    """
    import pathlib
    tokens = (pathlib.Path(__file__).resolve().parent.parent
              / "app" / "src" / "styles" / "tokens.css")
    assert tokens.is_file(), f"the house palette is missing: {tokens}"
    text = tokens.read_text(encoding="utf-8")

    def token(name):
        m = re.search(rf"--{re.escape(name)}\s*:\s*(#[0-9a-fA-F]{{6}})\s*;", text)
        assert m, f"--{name} is no longer declared in tokens.css"
        return m.group(1).lower()

    # The pairs the page copies. Each must appear in `_CSS` EXACTLY as declared.
    for name in ("signature-well", "signature-panel", "signature-line",
                 "signature-row", "signature-card", "signature-outline",
                 "signature-bright", "signature-rest", "signature-dim",
                 "signature-faint", "signature-text",
                 "ut-gold", "ut-green-bright", "ut-red-bright"):
        assert token(name) in far._CSS.lower(), (
            f"--{name} = {token(name)} is in tokens.css but not in the receipt's "
            f"stylesheet -- the page has drifted off the house palette")


def test_the_SIDE_INK_palette_is_EXEMPT_and_must_not_be_re_pointed():
    """⛔ The deliberate exception to the rail above, stated as a rail so it
    cannot be 'tidied' into consistency.

    The five side inks are tuned for colour-vision deficiency AGAINST EACH
    OTHER (see `_SIDE_INK`'s own note). The house green and red are a different
    decision for a different job, and the CALL/PUT chip wears those instead --
    so the chip's ink must NOT be a side ink, or a red pill on a sold put would
    be making the chart's claim about direction.
    """
    # ⚰️ This read the hex straight out of `.cp-c{background:…;color:#…}` until
    # 2026-12-12, when the headline premium started wearing the same two inks
    # and they moved into `:root` so neither rule could hold its own copy. The
    # rail follows the declaration rather than pinning the old rule's shape.
    chip_inks = {m.group(1).lower() for m in
                 re.finditer(r"--(?:call|put):\s*(#[0-9a-fA-F]{6})", far._CSS)}
    assert len(chip_inks) == 2, f"expected two instrument inks, got {chip_inks}"
    assert not (chip_inks & {v.lower() for v in far._SIDE_INK.values()}), (
        "the CALL/PUT chip is wearing a SIDE ink")
    # And the side palette is still what the chart paints a lean with.
    assert far._SIDE_INK["AA"].lower() in far._CSS.lower()
    assert far._SIDE_INK["BB"].lower() in far._CSS.lower()


def test_the_CHIP_and_the_HEADLINE_PREMIUM_cannot_hold_different_inks():
    """⛔⛔ ONE CUE READ TWICE. The masthead chip and the premium beneath it both
    carry the instrument's colour (owner's call, 2026-12-12). If a later edit
    gave either its own literal, a page could show a green CALL pill over a red
    headline and neither would mean anything.

    ⭐ The rail is structural, not a hex comparison: it asserts BOTH rules
    resolve through the SAME custom property, which is what makes a divergence
    impossible rather than merely currently-absent.
    """
    css = far._CSS
    # ⚠️ The premium moved out of a `.hero` headline and into a `.ribbon` cell
    # on 2026-12-14. Only the SELECTOR changed; the rule this pins is the same
    # one, and the selector is exactly what a rename has to be told about.
    for prop, chip_rule, premium_rule in (
            ("--call", ".cp-c{", ".ribbon .big.call{"),
            ("--put",  ".cp-p{", ".ribbon .big.put{")):
        assert f"{prop}:" in css, f"{prop} is not declared"
        for rule in (chip_rule, premium_rule):
            i = css.index(rule)
            body = css[i:css.index("}", i)]
            assert f"var({prop})" in body, (
                f"{rule}…}} does not resolve its colour through var({prop}): {body!r}")
    # ⛔ And the headline must not borrow the CHIP's rule, which carries a fill:
    # a $3.37M premium inside a green box is not what was asked for.
    premium = css[css.index(".ribbon .big.call{"):]
    premium = premium[:premium.index("}")]
    assert "background" not in premium, "the headline premium grew a chip's fill"
