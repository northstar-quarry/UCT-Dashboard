"""speed5 (2026-12-07): which short readings UCT holds is the data catalogue's answer, never the model's count.

Mutants this file must kill (ci/mutants/short-readings-speed5.json):
  SR-1 the model's count is left as written          -> test_a_wrong_count_is_corrected
  SR-2 the catalogue line never added                 -> test_a_reply_that_names_too_few_gets_the_catalogue_line
"""
import inspect
import json
import pathlib
import re

from api.services import data_catalogue as cat
from api.services import definition_conversation as conv

READS = (pathlib.Path(__file__).resolve().parents[1] / "app" / "src" / "components" / "chart" / "engine" / "ast"
         / "formulaDataReads.json")
T01 = ("UCT holds two short readings for a symbol, and \"20%\" fits only one of them: days to cover is a number of "
       "days, while the short volume ratio is a percent of the day's volume. Tell me which you want.")


def test_the_readings_are_the_catalogues_own_rows():
    fields = re.findall(r'"field": "(UCT_(?:SHORT_[A-Z_]+|DAYS_TO_COVER))"', READS.read_text(encoding="utf-8"))
    assert len(cat.short_readings()) == len(set(fields)) >= 3
    assert {"short interest", "days to cover", "short volume ratio"} <= set(cat.short_readings())


def test_a_wrong_count_is_corrected():
    n = len(cat.short_readings())
    out = cat.with_short_readings_said(T01)
    assert "holds two short readings" not in out
    assert f"holds {cat._NUMBER_WORDS[n]} short readings" in out


def test_a_reply_that_names_too_few_gets_the_catalogue_line():
    out = cat.with_short_readings_said(T01)
    assert out.endswith(cat.short_readings_line())
    assert cat.with_short_readings_said(out) == out                 # said once


def test_a_reply_naming_them_all_is_untouched():
    said = ("UCT holds three short readings: short interest in shares, days to cover and the daily short volume "
            "ratio. Which one?")
    assert cat.with_short_readings_said(said) == said


def test_a_reply_silent_on_short_data_is_untouched():
    assert cat.with_short_readings_said("I built the 20 EMA.") == "I built the 20 EMA."


def test_converse_applies_it_and_the_envelope_follows():
    assert "result = with_short_readings_named(result)" in inspect.getsource(conv.converse)
    r = {"ok": True, "turn": "question", "reply": T01, "envelope": {"reply": T01, "questions": []}}
    out = conv.with_short_readings_named(r)
    assert out["reply"] != T01 and out["envelope"]["reply"] == out["reply"]
