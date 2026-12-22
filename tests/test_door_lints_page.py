"""(2026-12-21, triage next tier) a finding for the JavaScript lane's one repair round: an average the page already
draws, drawn again though the member named it only as a condition (set m M032). Positives and controls."""
from api.services import door_lints_page as page

M032 = "Buy signal when the MACD line crosses above its signal line while price is above the 200-day average"


PASTED = ("//@version=5\nindicator('x', overlay=true)\nlen = input.int(200)\nma = ta.sma(close, len)\n"
          "up = close > ma\nplot(ma)\nplotshape(up)")


def build(length="bar.input.maLen", helper="sma", out="ma: ma", spec="type: 'line', label: 'Trend average'", pane="price"):
    return f"""indicator({{
  name: 'MACD cross buy above 200-day',
  pane: '{pane}',
  inputs: {{
    maLen: {{ type: 'int', default: 200, min: 2, max: 500, label: 'Trend average length' }},
  }},
  outputs: {{
    buy: {{ type: 'marker', label: 'Buy', position: 'below', shape: 'triangleUp' }},
    ma: {{ {spec} }},
  }},
  compute(bar) {{
    const m = bar.ta.macd('close', 12, 26, 9)
    const ma = bar.ta.{helper}('close', {length})
    const aboveMa = ma !== null && bar.close > ma
    return {{ buy: aboveMa, {out} }}
  }},
}})"""


def found(source, words=M032, earlier=(), prior=None, picture=None):
    return page.findings(source, words, earlier, prior, picture)


def test_the_pages_own_average_drawn_for_a_condition_is_a_finding():
    got = found(build())
    assert [f.code for f in got] == ["page-average-drawn"]
    assert "200-bar simple average" in got[0].sentence and "SMA 200" in got[0].sentence
    assert got[0].detail == page.PAGE_AVERAGE_REPAIR and "do not draw it again" in got[0].detail
    # the length as a number, the value wrapped, the output named as the variable
    for source in (build(length="200"), build(out="ma: ma === null ? null : { value: ma, color: '#fff' }"), build(out="ma")):
        assert found(source), source
    k5 = "Short backtest: sell when price closes under the 50-day after being above it for 20 days"
    assert found(build(length="50").replace("default: 200", "default: 50"), k5)
    assert found(build(helper="ema", length="20"), "long when price pulls back to the 20 EMA and holds")


def test_CONTROL_an_average_the_member_asked_to_see_is_never_a_finding():
    for words in ("Plot the 200-day average and a buy signal when MACD crosses up above it",
                  "Plot three moving averages: 50, 100 and 200 days",
                  "200 day moving average with a buy signal on a MACD cross",
                  "Buy signal when MACD crosses up above the 200-day average. Show the 200-day average too",
                  "Buy when price is above the 200 SMA and draw the 200 SMA in orange",
                  "MACD buy signal",                                     # never named: cannot tell, nothing said
                  "Buy signal while price is above the 150-day average"):   # another average is the one named
        assert found(build(), words) == [], words


def test_CONTROL_only_the_pages_own_four_drawn_on_price_as_a_visible_line():
    assert found(build(length="150"), M032.replace("200", "150")) == []              # not a page line
    assert found(build(helper="ema")) == []                                          # the page's 200 is simple
    assert found(build(out="")) == []                                                # computed, never drawn
    assert found(build(spec="type: 'line', label: 'Trend average', hidden: true")) == []
    assert found(build(spec="type: 'value', label: 'Trend average'")) == []
    assert found(build(pane="own")) == []
    assert found(build(spec="type: 'line', label: 'Trend average', pane: 'own'")) == []
    other_source = build().replace("bar.ta.sma('close', bar.input.maLen)", "bar.ta.sma('volume', bar.input.maLen)")
    assert found(other_source) == []


def test_CONTROL_never_on_a_follow_up_a_picture_or_pasted_code():
    assert found(build(), "put the signal as a small green triangle", earlier=[M032]) == []
    assert found(build(), M032, earlier=["an earlier ask"]) == []
    assert found(build(), M032, prior={"source": build()}) == []
    assert found(build(), M032, picture={"data": "x"}) == []
    assert found(build(), M032 + "\n" + PASTED) == []


def test_how_the_member_named_it_is_read_per_mention():
    yes = ("while price is above the 200-day average", "only when the close is over its 200 SMA",
           "first signal after price reclaims the 200-day", "buy when price pulls back to the 200 SMA")
    no = ("plot the 200-day average", "the 200-day average, with alerts", "a 50 and a 200 day average",
          "above the 200-day average and show the 200-day average", "rsi 200", "volume above 200")
    for words in yes:
        assert page.named_only_as_condition(words, "sma", 200), words
    for words in no:
        assert not page.named_only_as_condition(words, "sma", 200), words


# ------------------------------------------------------------------------------------ the door's own turn repairs it

from tests.test_p2_truth_server import conv, empty_view  # noqa: E402,F401 -- fixture by name
from tests.test_p2x_truth_converse import clean_env  # noqa: E402,F401 -- fixture by name
from tests.test_picture_script_lanes import js_writes, model  # noqa: E402,F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: E402,F401 -- fixture by name

DRAWN = build().replace("const m = bar.ta.macd('close', 12, 26, 9)\n", "")
FIXED = build(out="").replace("const m = bar.ta.macd('close', 12, 26, 9)\n", "").replace(
    "    ma: { type: 'line', label: 'Trend average' },\n", "")
ASKED = "Buy signal on every close above the 200-day average"


def turn(conv, model, words, *answers):  # noqa: F811
    client = model(list(answers))
    r = conv.converse(words, user_id="u1", view=empty_view(0), chart={"sym": "AMD", "tf": "D"}, admin=True,
                      accepts=["note.by", "offer", "script", "js"])
    return client, r


def repairs(client):
    return [m["content"] for c in client.calls for m in c["messages"] if m["role"] == "user"
            and "[js:verify]" in str(m["content"])]


def test_a_page_average_drawn_for_a_condition_gets_the_one_repair(conv, clean_env, model, lane):  # noqa: F811
    client, r = turn(conv, model, ASKED, js_writes(DRAWN, "A buy mark on closes above the 200-day average."),
                     js_writes(FIXED, "A buy mark on closes above the 200-day average; the chart's own SMA 200 shows it."))
    assert r["ok"] and r["turn"] == "js", r.get("gate")
    told = repairs(client)
    assert told and "THE PAGE ALREADY DRAWS" in str(told[-1]) and "200-bar simple average" in str(told[-1])
    assert r["script"]["source"] == FIXED and "THE PAGE ALREADY" not in r["reply"]


def test_CONTROL_the_same_build_when_the_member_asked_to_see_the_average(conv, clean_env, model, lane):  # noqa: F811
    client, r = turn(conv, model, "Plot the 200-day average and a buy signal on every close above it",
                     js_writes(DRAWN, "A buy mark on closes above the 200-day average, drawn as a line."))
    assert r["ok"] and r["turn"] == "js", r.get("gate")
    assert not any("THE PAGE ALREADY DRAWS" in str(t) for t in repairs(client)) and r["script"]["source"] == DRAWN
