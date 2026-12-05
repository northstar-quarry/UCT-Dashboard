"""A BREADTH LIBRARY READ SAYS WHAT ITS NUMBER COUNTS (2026-12-04, capability matrix A1974 A2057 A1862 A2768).

"Up-Volume Issues over NASDAQ" (advancing stocks whose volume rose versus the prior session) was read by the model as
up VOLUME and stood in by UCT's total up volume, or by plain declining issues for "Down-Volume Issues": a different
measure. Each library read's words now carry the metric's own member-facing sentence (`breadth_metrics.DESCRIPTIONS`),
inside the bracket so no name match reads it.
"""
from __future__ import annotations

import json
import pathlib

from api.services import breadth_metrics, formula_data_reads_uct as fu

JSON = pathlib.Path(__file__).resolve().parents[1] / "app/src/components/chart/engine/ast/formulaDataReadsUct.json"


def test_THE_CASE_up_volume_issues_says_it_counts_advancing_stocks():
    words = {r["ticker"]: r["words"] for r in fu._breadth_library_reads()}
    assert "the number: Advancing stocks whose volume rose versus the prior session" in words["NASDAQ:UPV"]
    assert "the number: Declining stocks whose volume rose versus the prior session" in words["NYSE:DNV"]


def test_THE_FILE_the_shipped_catalogue_carries_it():
    reads = {r["ticker"]: r for r in json.loads(JSON.read_text(encoding="utf-8"))["reads"]}
    assert "the number: Advancing stocks" in reads["US:UPV"]["words"]


def test_CONTROL_the_meaning_sits_inside_the_bracket_so_the_name_is_unchanged():
    for r in fu._breadth_library_reads():
        assert r["words"].split(" (")[0].endswith(r["words"].split(" (")[0].split(" over ")[-1])
        meaning = fu._metric_meaning(r["field"])
        if meaning:
            assert r["words"].index(meaning) > r["words"].index(" (")
    assert fu._metric_meaning("no_such_metric") == "" and breadth_metrics.DESCRIPTIONS
