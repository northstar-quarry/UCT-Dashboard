"""⭐⭐ (2026-12-16, dev asks J023 and J024) A SETTING THAT IS NOT A NUMBER IS STILL A SETTING.

The reply said its pivot period, its formula and its colours could be changed in the settings, and the panel listed every
one of them: a list for the period, a list for the formula, four colour boxes. The claim check read "period" as a number
the program does not declare, cut the true sentence and wrote "Fixed in the code, not settings: the formula, the pivot
period and the colours". The same with three session-hours boxes called "those windows".
"""
from api.services import reply_claims as rc

PIVOTS = """indicator({ name: 'Pivots', pane: 'price',
  inputs: {
    per: { type: 'choice', options: ['W', 'M', 'Q', 'Y'], default: 'W', label: 'Pivot period' },
    kind: { type: 'choice', options: ['traditional', 'classic'], default: 'traditional', label: 'Pivot formula' },
    pCol: { type: 'color', default: '#fdd835', label: 'Pivot colour' },
  },
  outputs: { p: { type: 'step' } },
  compute(bar) { return { p: bar.ta.pivotPoints(bar.input.kind, bar.input.per).p } } })"""

SESSIONS = """indicator({ name: 'Premarket', pane: 'price',
  inputs: {
    preWin: { type: 'session', default: '0400-0930', label: 'Premarket hours' },
    postWin: { type: 'session', default: '1600-2000', label: 'After-hours' },
    hiCol: { type: 'color', default: '#00bcd4', label: 'Premarket high colour' },
  },
  outputs: { pmh: { type: 'line' } },
  compute(bar) { return { pmh: bar.high } } })"""

ONE_SWITCH = """indicator({ name: 'Ribbon', pane: 'price',
  inputs: { show: { type: 'bool', default: true, label: 'Show ribbon' } },
  outputs: { a: { type: 'line' } },
  compute(bar) { return { a: bar.ta.ema('close', 20) } } })"""


def test_THE_CASE_a_period_that_is_a_list_setting_is_a_setting():
    said = "I used the traditional pivot formula. The formula, the pivot period and the colours can be changed in the settings."
    assert rc.settings_claims(said, "js", PIVOTS) == []


def test_THE_CASE_session_hours_boxes_are_the_windows():
    said = "I used New York hours. Those windows and all four colours can be changed in the settings."
    assert rc.settings_claims(said, "js", SESSIONS) == []


def test_a_number_no_setting_holds_is_still_caught():
    said = "It draws a ribbon. The ribbon spacing and the 20 bar length can be changed in the settings."
    found = rc.settings_claims(said, "js", ONE_SWITCH)
    assert len(found) == 1 and "declares no number setting" in found[0]["why"]


def test_a_list_setting_does_not_excuse_a_number_it_does_not_name():
    said = "It draws pivots. The lookback length can be changed in the settings."
    found = rc.settings_claims(said, "js", PIVOTS)
    assert len(found) == 1 and "declares no number setting" in found[0]["why"]
