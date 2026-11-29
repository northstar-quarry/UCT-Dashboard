"""F-16: the secondary sort key (`sort.then`) may not name a hidden field.

`spec.validate` checked only `sort.key`, while the engine honours `sort.then` (query._then_sort) and checks it only
against `_SORTABLE` (every snapshot column, rs_rank among them). So `{"key": "price", "then": {"key": "rs_rank"}}`
was accepted and the order of the returned rows carried the hidden rating. No model, no provider.
"""
from __future__ import annotations

import pytest

from api.services.uct_agent.scan import hidden, sources
from api.services.uct_agent.scan import spec as scan_spec

LEAK = {"filters": [], "sort": {"key": "price", "then": {"key": "rs_rank"}}}


def test_repro_validate_refuses_a_hidden_second_sort_key_with_the_f16_sentence():
    with pytest.raises(scan_spec.SpecError) as e:
        scan_spec.validate(LEAK)
    assert hidden.RATINGS_REFUSAL in str(e.value)


def test_repro_precheck_refuses_it_for_a_spec_and_beside_a_saved_id():
    assert hidden.RATINGS_REFUSAL in (sources.precheck({"spec": LEAK}) or "")
    assert hidden.RATINGS_REFUSAL in (sources.precheck({"saved_id": 7, "sort": LEAK["sort"]}) or "")


@pytest.mark.parametrize("then,why", [
    ({"key": "no_such_field"}, "cannot sort by"),
    ({"key": "price", "dir": "sideways"}, "asc or desc"),
    ("rs_rank", "must be {key, dir}"),
])
def test_a_second_key_is_checked_like_the_first(then, why):
    with pytest.raises(scan_spec.SpecError) as e:
        scan_spec.validate({"filters": [], "sort": {"key": "price", "then": then}})
    assert why in str(e.value)


def test_a_public_second_key_still_passes_unchanged():
    out = scan_spec.validate({"filters": [], "sort": {"key": "price", "dir": "desc", "then": {"key": "chg_pct_1d", "dir": "asc"}}})
    assert out["sort"] == {"key": "price", "dir": "desc", "then": {"key": "chg_pct_1d", "dir": "asc"}}
    assert sources.precheck({"saved_id": 7, "sort": {"key": "price"}}) is None
    assert sources.precheck({"saved_id": 7}) is None
