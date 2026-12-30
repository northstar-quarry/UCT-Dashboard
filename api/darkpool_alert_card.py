"""The intraday dark-pool ALERT card — portrait, one block per name.

⛔ THIS IS AN ALERT, NOT A REPORT, AND THAT IS THE WHOLE DESIGN.
`darkpool_eod.render_card` draws a report: ~40 rows, eight columns, dense enough
that the grid earns its keep. The intraday alert fires on ONE to FOUR names. Run
through the report layout it became a short wide strip, a 3-row table stretched
across 820px, which reads as a banner rather than a readout. Owner rejected that
shape across five passes.

So each name gets a BLOCK, stacked top to bottom: ticker and size big on one
line, then the read underneath. Same palette, same fonts, same compass as the
EOD card, so they stay one family.

⛔ NO CHROME, owner call 2026-12-24. In Discord the message already says
"UCT Intelligence · Dark Pool" above the attachment. A caption repeating
"Unusual dark blocks — intraday" and a card header repeating the brand said the
same thing THREE times before a single number. The card carries one compact
wordmark (it can be saved and shared out of Discord) and the caption carries
only what the picture cannot: the rebalance warning, the link, and the
searchable ticker line.

⛔ 600px WIDE ON PURPOSE. Discord renders an inline attachment at 550px, so this
is a ~0.92 downscale and the type is read at nearly its drawn size. The earlier
1150-wide card was downscaled to 0.48 and 15pt body landed at ~7pt.
"""
from __future__ import annotations

import io
import os

from api.darkpool_eod import (_ASSETS, _BAND, _BG, _DIM, _DIV, _GOLD, _GOLD_DIM,
                              _ROWALT, _SS, _TIER_EXC, _TIER_HVY, _TXT, _fmt_n)

#: The price/zone colour. Brightest thing on the card after the ticker, because
#: it is the level a member will actually draw on a chart.
_LEVEL = (240, 243, 246)

_W = 600
_PAD = 20
_HEAD_H = 38
_BLOCK_H = 54          # one name
_FOOT_H = 10


def _tier(pct: float) -> tuple:
    """(label, colour) for a %ADV. Mirrors the EOD card's tiers exactly."""
    p = float(pct or 0)
    if p >= 100:
        return "EXCEPTIONAL", _TIER_EXC
    if p >= 25:
        return "HEAVY", _TIER_HVY
    return "NOTABLE", _TXT


def render_alert_card(entries: list[dict], date_text: str = "",
                      note: str = "", split: tuple | None = None,
                      footer_note: str = "", kind: str = "BLOCKS") -> bytes:
    """entries = [{ticker, notional, pct_adv, where, prints, mech, star, lead}].

    `lead` overrides the %ADV line, which is how the RECORDS card says "12.0x its
    own prior" where the blocks card says "58% ADV".
    """
    from PIL import Image, ImageDraw, ImageFont

    def font(name, pt):
        return ImageFont.truetype(os.path.join(_ASSETS, name), int(pt * _SS))

    def s(v):
        return int(v * _SS)

    # ⚠️ Height follows the REAL row count. `max(1, …)` reserved a block for a
    # card with no rows, which is how an all-under-25%-ADV poll shipped a header,
    # a footer line and 54px of empty panel (12/29). The caller must not hand us
    # an empty list — the blank card is a bug upstream, not a layout to support —
    # but drawing nothing is better than framing nothing.
    n = len(entries)
    H = _HEAD_H + 4 + (15 if note else 0) \
        + n * _BLOCK_H + (20 if footer_note else 0) + _FOOT_H

    img = Image.new("RGB", (s(_W), s(H)), _BG)
    d = ImageDraw.Draw(img)
    # Owner 2026-12-24: the first cut read as HUGE. At 600px drawn and 550px
    # shown, type is read at ~92% of its drawn size, so these are near literal.
    f_mark = font("DejaVuSans-Bold.ttf", 10)
    f_date = font("DejaVuSans.ttf", 9)
    f_note = font("DejaVuSans-Bold.ttf", 9)
    f_tkr = font("DejaVuSans-Bold.ttf", 16)
    f_ntl = font("DejaVuSans-Bold.ttf", 15)
    f_lead = font("DejaVuSans-Bold.ttf", 10)
    # ⛔ THE LEVEL IS THE POINT OF THE ALERT, owner call 2026-12-24. Members read
    # these prices as support/resistance, so the price or zone gets its own
    # weight: bold, near-white, bigger than the rest of the line, and FIRST.
    # It was previously dim grey, third item in a run-on detail line.
    f_lvl = font("DejaVuSans-Bold.ttf", 13)
    f_sub = font("DejaVuSans.ttf", 10)
    f_foot = font("DejaVuSans.ttf", 9)

    def txt(x, y, t, fnt, fill, align="l"):
        t = str(t)
        w = d.textlength(t, font=fnt)
        d.text(((x * _SS - w) if align == "r" else s(x), s(y)), t, font=fnt, fill=fill)
        return w / _SS

    # ── header: ONE compact wordmark, no restatement of the Discord app name ──
    d.rectangle([0, 0, s(_W), s(_HEAD_H - 8)], fill=_BAND)
    x = _PAD
    try:
        logo = Image.open(os.path.join(_ASSETS, "compass-mark.png")).convert("RGBA")
        logo.putdata([(r, g, b, 0 if (r > 242 and g > 242 and b > 242) else a)
                      for (r, g, b, a) in logo.getdata()])
        logo = logo.resize((s(17), s(17)), Image.LANCZOS)
        img.paste(logo, (s(x), s(7)), logo)
        x += 23
    except Exception:  # noqa: BLE001
        pass
    x += txt(x, 10, "DARK POOL", f_mark, _GOLD) + 6
    txt(x, 10, kind, f_mark, _GOLD_DIM)
    if date_text:
        txt(_W - _PAD, 11, date_text, f_date, _DIM, "r")

    y = _HEAD_H - 2
    
    if note:
        txt(_PAD, y, note, f_note, _TIER_HVY)
        y += 17

    # ── one block per name ────────────────────────────────────────────────────
    for i, e in enumerate(entries):
        if i % 2 == 1:
            d.rectangle([0, s(y - 5), s(_W), s(y - 5) + s(_BLOCK_H)], fill=_ROWALT)
        # ⚠️ The star gutter is ALWAYS reserved, even for a name without one.
        # Indenting only the starred rows left the tickers ragged down the card.
        if e.get("star"):
            txt(_PAD, y + 1, "★", f_tkr, _GOLD)
        txt(_PAD + 19, y, e.get("ticker") or "", f_tkr, _GOLD)
        txt(_W - _PAD, y + 1, _fmt_n(e.get("notional")), f_ntl, _TXT, "r")

        label, colour = _tier(e.get("pct_adv"))
        lx = _PAD + 19
        lead = e.get("lead")
        where = e.get("where") or ""
        if where:
            lx += txt(lx, y + 19, where, f_lvl, _LEVEL) + 9
            # _DIV is a hairline colour; the separator vanished against the row.
            lx += txt(lx, y + 21, "·", f_sub, _DIM) + 8
        lx += txt(lx, y + 21, lead or f"{float(e.get('pct_adv') or 0):.0f}% ADV",
                  f_lead, colour) + 7
        rest = [b for b in (e.get("tier_label") or label,
                            e.get("prints"), e.get("mech")) if b]
        if rest:
            lx += txt(lx, y + 21, "·", f_sub, _DIM) + 7
            txt(lx, y + 21, "  ·  ".join(rest), f_sub, _DIM)
        y += _BLOCK_H
        if i < len(entries) - 1:
            d.rectangle([s(_PAD), s(y - 8), s(_W - _PAD), s(y - 8) + 1], fill=_DIV)

    if footer_note:
        y += 2                      # it was sitting on the last block's baseline
        txt(_PAD, y, footer_note, f_foot, _DIM)
        y += 16

    out = img.resize((_W, H), Image.LANCZOS)
    buf = io.BytesIO()
    out.save(buf, format="PNG")
    return buf.getvalue()
