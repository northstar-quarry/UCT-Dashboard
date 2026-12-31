"""Chart Settings -> Create from picture: the pixel half on a drawn chart whose answers are known, and the door.

No model or network is ever called: every client here is a stub. The spend ledger is real (SQLite in tmp_path).
"""
from __future__ import annotations

import importlib
import io
import json
import types

import pytest
from PIL import Image, ImageDraw

from api.services import chart_from_picture as svc
from api.services import chart_picture_pixels as pixels

UP, DOWN, INSIDE, AVERAGE, GRID = "#008000", "#800000", "#000000", "#ff00ff", "#d0d8e0"
W, H, PANE, LOW = 900, 600, [0, 40, 820, 460], [0, 470, 820, 590]


def draw(*, gradient=True, grid=False, special="inside", mark="#a0b0a0"):
    """A chart: candles 8 px apart, every fourth one inside the one before it."""
    im = Image.new("RGB", (W, H), "#f0f4ff")
    d = ImageDraw.Draw(im)
    if gradient:
        for y in range(H):
            t = max(0, min(1, (y - 40) / 550))
            d.line([(0, y), (W, y)], fill=(int(200 + 54 * t), 255, int(250 - 60 * t)))
    if grid:
        for y in range(90, 460, 60):
            d.line([(0, y), (820, y)], fill=GRID)
        for x in range(50, 820, 100):
            d.line([(x, 40), (x, 460)], fill=GRID)
    for i, x in enumerate((300, 340, 380, 420)):                 # "TTTT": four letters, capitals 42 px high
        d.rectangle([x, 60, x + 28, 66], fill=mark)
        d.rectangle([x + 11, 60, x + 17, 101], fill=mark)
    for i in range(90):
        x, mid = 20 + i * 8, 260 + (i % 7) * 6 - (i % 5) * 9
        is_inside = i % 4 == 3
        if is_inside:
            hi, lo = prev[0] + 6, prev[1] - 6                    # noqa: F821 - i starts at 0, never inside
        else:
            hi, lo = mid - 30 - (i % 3) * 14, mid + 30 + (i % 4) * 9
        color = UP if i % 2 else DOWN
        if special == "inside" and is_inside:
            color = INSIDE
        if special == "every ninth" and i % 9 == 1:
            color = INSIDE
        d.line([(x + 2, hi), (x + 2, lo)], fill=color)
        d.rectangle([x, hi + 6, x + 4, lo - 6], outline=color, fill=color if i % 3 else None)
        d.rectangle([x, 590 - 20 - i % 30, x + 4, 590], fill=color)
        prev = (hi, lo)
    d.line([(20, 440), (740, 420)], fill=AVERAGE, width=2)
    return im


def answer(**over):
    out = {
        "is_chart": True, "platform": "tc2000", "symbol": "TTTT", "timeframe": {"count": 1, "unit": "days"},
        "timeframe_buttons": ["5m", "D"],
        "candles": {"type": "hollow", "color_rule": "close_vs_previous_close", "up": "#038203", "down": "#7e0101",
                    "up_border": UP, "down_border": DOWN, "up_wick": UP, "down_wick": DOWN, "special": "#020202",
                    "special_meaning": "unsure"},
        "price_pane": list(PANE), "lower_panes": [{"box": list(LOW), "holds": ["volume"]}],
        "grid": {"horizontal": False, "vertical": False, "color": ""},
        "indicators": [{"id": "movingAverage", "label": "EAvg 20", "numbers": [20], "average_type": "ema", "of": "price",
                        "colors": ["#fc02fc"], "line_width": 1, "line_style": "solid", "pane": "price", "certain": True}],
        "volume": {"visible": True, "up": UP, "down": DOWN, "on_price_pane": False, "thin_bars": True},
        "watermark": {"visible": True, "color": "#a0b0a0", "weight": "light", "align": "center",
                      "ticker_line_has_timeframe": False, "has_logo": False,
                      "lines": [{"field": "ticker", "text": "TTTT", "box": [298, 57, 450, 106]}]},
        "header": {"title": "company", "shows_change": True, "stats": ["mcap"]},
        "markers": {"earnings": False, "dividends": False, "splits": False},
        "previous_day_levels": False, "extended_hours_shading": False, "not_matched": [],
    }
    out.update(over)
    return out


def png(im) -> bytes:
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


# ── the pixels ──

def test_colors_are_the_pictures_own_to_the_hex():
    pic = pixels.Picture(draw())
    found = {c["hex"] for c in pic.palette()}
    assert {UP, DOWN, INSIDE, AVERAGE} <= found
    read = answer()
    pic.measure(read)
    assert read["candles"]["up"] == UP and read["candles"]["down"] == DOWN and read["candles"]["special"] == INSIDE
    assert read["indicators"][0]["colors"] == [AVERAGE]


def test_a_gradient_background_and_a_solid_one():
    got = pixels.Picture(draw()).measure(answer())["background"]
    assert got["mode"] == "gradient"
    for name, want in (("top", (200, 255, 250)), ("bottom", (254, 255, 190))):
        assert max(abs(a - b) for a, b in zip(pixels.from_hex(got[name]), want)) <= 6, (name, got)
    assert pixels.Picture(draw(gradient=False)).measure(answer())["background"] == {"mode": "solid", "color": "#f0f4ff"}


def test_grid_lines_are_found_with_their_color_and_no_grid_is_no_grid():
    on = pixels.Picture(draw(gradient=False, grid=True)).measure(answer())["grid"]
    assert on == {"horizontal": True, "vertical": True, "color": GRID, "style": "solid"}
    off = pixels.Picture(draw()).measure(answer())["grid"]
    assert off["horizontal"] is False and off["vertical"] is False


def compressed(orange="#de6f2c", teal="#87e3f2", dash="#2c2c2c", long=4):
    """The owner's second picture (2026-12-31) in small: a dark chart saved as a JPEG, a faint dashed grid, wide gray boxes
    drawn over it, one-pixel averages, and each average's own tag on the price scale."""
    im = Image.new("RGB", (1200, 700), "#212121")
    d = ImageDraw.Draw(im)
    for y in range(50, 560, 45):
        for x in range(0, 1100, 9):
            d.line([(x, y), (x + long, y)], fill=dash)
    for x in range(60, 1100, 130):
        for y in range(10, 560, 9):
            d.line([(x, y), (x, y + long)], fill=dash)
    for y0, y1 in ((60, 72), (100, 111), (200, 262)):
        d.rectangle([300, y0, 900, y1], fill="#787878", outline="#ffffff")
    d.line([(0, 300), (1100, 300)], fill="#ffffff")
    for i in range(60):
        x, up = 15 + i * 17, i % 2
        d.rectangle([x, 330 + i % 9 * 5, x + 9, 380 + i % 7 * 9], outline="#1b8a3c" if up else "#ff5057", fill=None if up else "#ff5057")
    d.line([(0, 470), (500, 450), (1080, 430)], fill=orange, width=1)
    d.line([(0, 520), (500, 500), (1080, 455)], fill=teal, width=2)
    for y, c in ((420, orange), (444, teal), (468, "#ff5057"), (620, "#1fc255")):
        d.rectangle([1112, y, 1190, y + 21], fill=c)
        d.text((1122, y + 5), "674.99", fill="#101010")
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=70)
    return Image.open(io.BytesIO(buf.getvalue())).convert("RGB")


def _near(a, b, by):
    return max(abs(int(x) - int(y)) for x, y in zip(pixels.from_hex(a), pixels.from_hex(b))) <= by


def test_a_thin_line_in_a_compressed_picture_gets_the_color_its_price_tag_prints():
    pic = pixels.Picture(compressed())
    assert all(any(_near(t["hex"], c, 12) for t in pic.tags()) for c in ("#de6f2c", "#87e3f2", "#ff5057"))
    lines = [{"pane": "price", "colors": ["#8a6646"]}, {"pane": "price", "colors": ["#a3c0cb"]}, {"pane": "price", "colors": ["#336633"]}]
    read = {"price_pane": [0, 0, 1100, 565], "axes": {"average_price_tags": True}, "indicators": lines,
            "candles": {"up": "#1b8a3c", "down": "#ff5057"}}
    pic.measure(read)
    assert _near(lines[0]["colors"][0], "#de6f2c", 12) and _near(lines[1]["colors"][0], "#87e3f2", 12), lines
    assert not _near(lines[2]["colors"][0], "#1fc255", 30)          # the volume pane's tag is no average's
    # the tag is found in the picture, whether or not the reader said there are any
    read["axes"]["average_price_tags"], lines[0]["colors"] = False, ["#8a6646"]
    pic.measure(read)
    assert _near(lines[0]["colors"][0], "#de6f2c", 12)


def test_a_faint_dashed_grid_is_found_behind_drawn_boxes_and_the_boxes_are_not_the_grid():
    got = pixels.Picture(compressed()).measure({"price_pane": [0, 0, 1100, 565], "candles": {}})["grid"]
    assert got["horizontal"] and got["vertical"] and got["style"] == "dashed", got
    assert _near(got["color"], "#2c2c2c", 5), got
    whole = pixels.Picture(compressed(long=9)).measure({"price_pane": [0, 0, 1100, 565], "candles": {}})["grid"]
    assert whole["style"] == "solid" and _near(whole["color"], "#2c2c2c", 5), whole
    none = pixels.Picture(compressed(dash="#212121")).measure({"price_pane": [0, 0, 1100, 565], "candles": {}})["grid"]
    assert not none["horizontal"] and not none["vertical"], none


def test_black_candles_that_are_the_inside_candles_are_recognised_and_others_are_not():
    yes = pixels.Picture(draw()).measure(answer())["special_candles"]
    assert yes["is_inside_bar"] is True and yes["special"] >= 15 and yes["special_inside"] == yes["special"]
    no = pixels.Picture(draw(special="every ninth")).measure(answer())["special_candles"]
    assert no["special"] >= 3 and no["is_inside_bar"] is False


def test_the_watermark_size_comes_from_the_letters_not_from_the_box():
    line = pixels.Picture(draw()).measure(answer())["watermark"]["lines"][0]
    assert (line["top"], line["bottom"]) == (60, 102)
    assert line["font_px"] == pytest.approx(42 / 0.70, abs=0.6)


def test_boxes_follow_the_size_the_model_saw():
    big = draw().resize((W * 2, H * 2), Image.NEAREST)
    line = pixels.Picture(big).measure(answer(), 2.0)["watermark"]["lines"][0]
    assert line["font_px"] == pytest.approx(2 * 42 / 0.70, abs=1.5)


# ── the door ──

class Client:
    def __init__(self, body=None, stop="end_turn", usage=(3000, 900), error=None):
        self.body, self.stop, self.usage, self.error = body, stop, usage, error
        self.sent, self.messages = [], self

    def create(self, **kw):
        self.sent.append(kw)
        if self.error:
            raise self.error
        u = self.usage and types.SimpleNamespace(input_tokens=self.usage[0], output_tokens=self.usage[1])
        return types.SimpleNamespace(stop_reason=self.stop, usage=u or None,
                                     content=[types.SimpleNamespace(type="text", text=json.dumps(self.body or answer()))])


@pytest.fixture
def ledger(monkeypatch, tmp_path):
    monkeypatch.setenv("CATALYST_DB_PATH", str(tmp_path / "catalysts.db"))
    for k in ("CATALYST_COST_HARD_CAP", "INTERACTIVE_AI_RESERVE_USD"):
        monkeypatch.delenv(k, raising=False)
    from api.services.catalyst import cost_guard, store
    importlib.reload(store)
    store._init_db()
    importlib.reload(cost_guard)
    monkeypatch.setattr(svc, "cost_guard", cost_guard)
    svc._cache.clear()
    yield store
    svc._cache.clear()
    monkeypatch.delenv("CATALYST_DB_PATH", raising=False)
    importlib.reload(store)
    importlib.reload(cost_guard)


def read(client, data=None, **kw):
    return svc.read_chart(image_bytes=data or png(draw()), media_type="image/png", user_id="u1", client=client, **kw)


def test_one_picture_is_two_halves_once_and_the_same_picture_again_is_free(ledger):
    c = Client()
    first = read(c)
    assert first["ok"] and first["cached"] is False and 0 < first["cost_usd"] < 0.05
    assert first["measured"]["special_candles"]["is_inside_bar"] is True
    again = read(c)
    assert again["ok"] and again["cached"] is True and again["cost_usd"] == 0 and len(c.sent) == len(svc.PARTS) == 2
    assert again["read"] == first["read"]


def test_the_request_is_one_current_models_accept(ledger):
    c = Client()
    read(c, model="claude-haiku-5-5")
    sent = c.sent[0]
    assert "tool_choice" not in sent and "temperature" not in sent
    assert sent["output_config"]["format"]["type"] == "json_schema" and sent["thinking"] == {"type": "disabled"}
    d = Client()
    read(d)
    assert "thinking" not in d.sent[0] and d.sent[0]["model"] == svc.MODEL
    assert UP in d.sent[0]["messages"][0]["content"][1]["text"]        # it is handed the measured colors


def _objects(node):
    if isinstance(node, dict):
        if node.get("type") == "object":
            yield node
        for v in node.values():
            yield from _objects(v)


def test_every_object_in_the_schema_is_closed_and_fully_required():
    objs = [o for part in svc.PARTS for o in _objects(svc.schema(part))]
    assert sorted(k for part in svc.PARTS for k in svc.PARTS[part]) == sorted(svc._fields())      # nobody's field is left out
    assert len(objs) > 8
    for o in objs:
        assert o["additionalProperties"] is False and o["required"] == list(o["properties"])


def test_the_fixed_prompt_fits_the_reserved_worst_case():
    palette = "x" * (45 * pixels.PALETTE_MAX + 8 * 28 + 20 * 40)
    size = max(len((svc.system_prompt() + json.dumps(svc.schema(part)) + palette).encode()) for part in svc.PARTS)
    assert size / 2 + 1000 <= svc.PROMPT_TOKENS_WORST, size


@pytest.mark.parametrize("stop", ["refusal", "max_tokens", "schema_enforcement_failed"])
def test_an_unfinished_answer_is_a_sentence_and_is_charged_and_not_remembered(ledger, stop):
    c = Client(stop=stop)
    out = read(c)
    assert out["ok"] is False and out["cost_usd"] > 0
    assert read(Client())["ok"] is True


def test_a_picture_with_no_chart_says_so(ledger):
    out = read(Client(answer(is_chart=False)))
    assert out["ok"] is False and "No price chart" in out["reason"]


def test_a_timeout_keeps_its_worst_case_on_the_ledger_and_the_members_day_is_bounded(ledger):
    gates = [read(Client(error=TimeoutError("slow")), png(draw(mark=f"#a0b0{i:02x}")))["gate"] for i in range(20)]
    assert gates[0] == "chart-picture:busy" and gates[-1] == "chart-picture:member-share"
    assert gates.count("chart-picture:busy") <= svc.MEMBER_USD / svc.worst_case_usd(svc.MODEL) + 1


def test_one_half_failing_is_a_sentence_and_the_other_half_is_still_paid_for(ledger, monkeypatch):
    from api.services.uct_agent import budget
    monkeypatch.setattr(budget, "_is_provider_error_response", lambda e: isinstance(e, ConnectionRefusedError))

    class Half(Client):
        def create(self, **kw):
            if "averages and indicators only" in kw["messages"][0]["content"][1]["text"]:
                raise self.error
            return Client.create(types.SimpleNamespace(sent=[], error=None, usage=self.usage, stop=self.stop, body=None), **kw)
    worst = svc.worst_case_usd(svc.MODEL)
    out = read(Half(error=ConnectionRefusedError("overloaded")))
    assert out["ok"] is False and 0 < out["cost_usd"] < worst / 2
    assert read(Half(error=TimeoutError("slow")))["cost_usd"] == pytest.approx(worst, abs=1e-5)
    assert read(Client(error=ConnectionRefusedError("down")))["cost_usd"] == 0


@pytest.mark.parametrize("data,kind,gate", [
    (b"", "image/png", "no-image"), (b"nope", "image/png", "unreadable"), (b"x", "image/gif", "image-type"),
    (png(Image.new("RGB", (60, 60))), "image/png", "too-small"),
])
def test_a_file_that_is_not_a_picture_costs_nothing(ledger, data, kind, gate):
    c = Client()
    out = svc.read_chart(image_bytes=data, media_type=kind, user_id="u1", client=c)
    assert out["gate"] == f"chart-picture:{gate}" and c.sent == []


def _app(monkeypatch, role):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.routers import chart_picture as door
    seen = {}

    def fake(**kw):
        seen.update(kw)
        return {"ok": True, "read": {}, "measured": {}, "model": "m", "cost_usd": 0.01, "ms": 5}
    monkeypatch.setattr(door.svc, "read_chart", fake)
    app = FastAPI()
    app.include_router(door.router)
    app.dependency_overrides[door.require_paid] = lambda: {"id": "u1", "role": role}
    return TestClient(app), seen


def test_only_an_admin_picks_the_model_or_sees_the_cost(monkeypatch):
    for role, model, shown in (("member", None, False), ("admin", "claude-haiku-5-5", True)):
        client, seen = _app(monkeypatch, role)
        r = client.post("/api/chart-picture/read", files={"file": ("a.png", b"abc", "image/png")},
                        data={"model": "claude-haiku-5-5"})
        assert r.status_code == 200 and seen["model"] == model
        assert ("cost_usd" in r.json()) is shown


# ── an indicator UCT has no built-in for ──

WANTED = json.dumps([{"label": "Trend Cloud 20", "where": "drawn over the candles", "colors": "#26a69a"}, {"nope": 1}])


def custom(client, wanted=WANTED):
    return svc.build_custom(image_bytes=png(draw()), media_type="image/png", user_id="u1", wanted=wanted, client=client)


def test_a_missing_indicator_is_asked_for_once_and_paid_from_the_same_day(ledger):
    body = {"indicators": [{"number": 1, "name": "Trend Cloud", "script": "//@version=5"}, {"number": 9, "name": "x", "script": "y"}]}
    c = Client(body)
    out = custom(c)
    assert out["ok"] and [r["name"] for r in out["indicators"]] == ["Trend Cloud"] and 0 < out["cost_usd"] < 0.05
    assert len(c.sent) == 1 and "Trend Cloud 20" in c.sent[0]["messages"][0]["content"][1]["text"]
    assert "tool_choice" not in c.sent[0] and "thinking" not in c.sent[0]
    # a script the chart refused goes back with the reason
    custom(c, json.dumps([{"label": "Trend Cloud", "script": "plot(nope(", "why": "nope is not a function"}]))
    assert "nope is not a function" in c.sent[1]["messages"][0]["content"][1]["text"]


@pytest.mark.parametrize("wanted", [None, "", "{}", "[]", "not json", '[{"label": "  "}]'])
def test_nothing_missing_costs_nothing(ledger, wanted):
    c = Client({"indicators": []})
    assert custom(c, wanted)["ok"] is False and c.sent == []


def test_a_broken_script_answer_is_a_sentence(ledger):
    assert custom(Client({"indicators": []}, stop="max_tokens"))["reason"]


def test_a_picture_framed_in_a_wider_one_still_gives_its_price_tags_up():
    from PIL import Image
    im = compressed()
    wide = Image.new("RGB", (int(im.width * 1.3), im.height + 120), (14, 14, 14))
    wide.paste(im, (int(im.width * 0.1), 60))
    pic, dx = pixels.Picture(wide), int(im.width * 0.1)
    lines = [{"pane": "price", "pane_number": 0, "colors": ["#ff9800"]}]
    pic.measure({"price_pane": [dx, 60, 1100 + dx, 625], "indicators": lines, "candles": {"up": "#1b8a3c", "down": "#ff5057"}})
    assert _near(lines[0]["colors"][0], "#de6f2c", 14), lines


@pytest.mark.parametrize("width", [1, 2, 3, 4])
def test_a_lines_thickness_is_measured_with_its_soft_edges(width):
    from PIL import Image, ImageDraw
    big = Image.new("RGB", (4000, 2400), "#101010")
    ImageDraw.Draw(big).line([(x, 1200 + x // 10) for x in range(0, 4000, 32)], fill="#ff9800", width=4 * width + 1)
    pic = pixels.Picture(big.resize((1000, 600), Image.BOX))
    assert abs(pic.line_thickness("#ff9800", (), (0, 0, 1000, 600)) - width) <= 0.3
    assert pic.line_thickness("#2962ff", (), (0, 0, 1000, 600)) is None


# ── a change in the member's own words ──

CHANGE = {"said": "Removed EMA 2", "settings": [], "lines": [{"number": 1, "remove": True}]}


def change(client, words="get rid of the EMA 2", now=None, **kw):
    return svc.change_chart(words=words, now={"lines": [{"number": 1, "name": "EMA 2"}]} if now is None else now,
                            user_id="u1", client=client, **kw)


def test_a_change_is_words_only_and_never_uses_up_a_members_pictures(ledger, monkeypatch):
    c = Client(CHANGE, usage=(4000, 200))
    out = change(c)
    assert out["ok"] and out["said"] == "Removed EMA 2" and out["lines"][0]["remove"] and 0 < out["cost_usd"] < 0.02
    sent = c.sent[0]
    assert isinstance(sent["messages"][0]["content"], str) and "EMA 2" in sent["messages"][0]["content"]
    assert "tool_choice" not in sent and "thinking" not in sent
    monkeypatch.setattr(svc, "MAX_PER_HOUR", 1)
    assert change(c)["ok"] and read(Client())["ok"]


@pytest.mark.parametrize("words,now", [("", None), ("   ", None), (None, None), ("grid off", {"x": "y" * 9000})])
def test_nothing_to_change_or_far_too_much_costs_nothing(ledger, words, now):
    c = Client(CHANGE)
    assert change(c, words, now)["ok"] is False and c.sent == []


def test_changes_have_their_own_hour_and_a_failed_one_is_a_sentence(ledger, monkeypatch):
    assert change(Client(CHANGE, stop="max_tokens"))["gate"] == "chart-picture:change-busy"
    monkeypatch.setattr(svc, "CHANGES_PER_HOUR", 1)
    assert change(Client(CHANGE))["gate"] == "chart-picture:hourly-changes"


def test_the_change_schema_is_closed_and_its_words_fit_the_reserved_worst_case():
    for node in _objects(svc._change_schema()):
        assert node["additionalProperties"] is False and set(node["required"]) == set(node["properties"])
    assert len(svc.change_prompt()) / 2.5 < svc.PROMPT_TOKENS_WORST // 2


def test_the_change_door_hides_the_cost_from_a_member(monkeypatch):
    from api.routers import chart_picture as door
    seen = {}
    monkeypatch.setattr(door.svc, "change_chart", lambda **kw: seen.update(kw) or {**CHANGE, "ok": True, "cost_usd": 0.01, "ms": 5, "model": "m"})
    for role, model, shown in (("member", None, False), ("admin", "claude-haiku-5-5", True)):
        client, _ = _app(monkeypatch, role)
        r = client.post("/api/chart-picture/change", json={"words": "no grid", "now": {"lines": []}, "model": "claude-haiku-5-5"})
        assert r.status_code == 200 and seen["model"] == model and ("cost_usd" in r.json()) is shown


# ── 2026-12-31: what real pictures from the web got wrong ──

def test_the_last_prices_tag_never_colors_an_average():
    im = Image.new("RGB", (700, 400), "#0f0f0f")
    d = ImageDraw.Draw(im)
    for x in range(20, 600, 12):
        d.rectangle([x, 60, x + 6, 110], fill="#00ff00" if x % 24 else "#f80116")
    d.line([(10, 300), (300, 240), (610, 180)], fill="#4caf50", width=2)
    d.rectangle([640, 90, 699, 110], fill="#0be70c")          # the candle's green, as a JPEG left it
    pic = pixels.Picture(im)
    pic.palette()
    assert pic.tags(620) and pic.line_color("#4fae52", ["#00ff00", "#f80116"], (0, 0, 620, 390)) in ("#4caf50", "#4cb050")


def test_a_smeared_hue_loses_to_the_color_seen_and_a_clean_one_wins():
    import numpy as np
    clean = Image.new("RGB", (600, 300), "#000000")
    ImageDraw.Draw(clean).line([(0, 100), (600, 160)], fill="#d9a05b", width=3)
    pic = pixels.Picture(clean)
    pic.palette()
    assert pic.line_color("#df7a5b", [], (0, 0, 600, 300)) == "#d9a05b"
    smeared = np.asarray(clean).copy()
    on = smeared.max(axis=2) > 0
    rng = np.random.default_rng(1)
    smeared[on] = np.clip(np.array([200, 100, 115]) + rng.integers(-22, 22, (int(on.sum()), 3)), 0, 255)
    pic = pixels.Picture(Image.fromarray(smeared))
    pic.palette()
    assert pic.line_color("#d9805b", [], (0, 0, 600, 300)) == "#d9805b"


def test_haiku_is_asked_in_three_and_reads_the_same_fields(ledger):
    haiku = svc.parts_of("claude-haiku-5-5")
    assert sorted(k for p in haiku.values() for k in p) == sorted(svc._fields())
    c = Client()
    assert read(c, model="claude-haiku-5-5")["ok"] and len(c.sent) == 3
