"""Scratch: copy 17 ("the label without the asked series"). When does the asked series' own number matter? The contract takes the larger of the
route's marks (read first) and the tail's label, so only when the asked series is written between the two."""
import pytest

from api.services import bars_fetch
from tests.test_bars_read_own_tail import *          # noqa: F401,F403 - its fixtures
from tests.test_bars_read_own_tail import _own, _revs, _source, _split, _seed
from tests.test_bars_read_own_tail import VIEWS


@pytest.mark.parametrize("tf,session", VIEWS)
def test_the_asked_series_written_between_the_marks_and_the_tail(live, monkeypatch, tf, session):
    _seed(live.sq, live.proof)
    base = 1_700_000_000_000 + 10 ** 11
    _revs(live, tf5=base, tf15=base, tf30=base, tf60=base)
    real, once = bars_fetch._own_derived_tail, []

    def between(*a, **k):
        if not once:
            once.append(1)
            _revs(live, **{"tf" + _source(tf, session): base + 777})
        return real(*a, **k)
    monkeypatch.setattr(bars_fetch, "_own_derived_tail", between)
    got, own = _own(tf, session)
    assert once and own
    assert _split(got)[1] == base + 777
