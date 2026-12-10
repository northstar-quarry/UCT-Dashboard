"""Chart IQ v6: the rebuild. Plan: lab/chart_iq_rebuild/specs/BUILD-PLAN.md (C1-C12, D1-D10).

One module per area (gap, sr, trend, pattern, candle, cycle), each exposing ``find(S, ctx, prev) -> AreaResult``; shared
helpers in ``common``; the one mark / payload shape in ``contract``; the composer in ``compose``. The area API for the
six area developers is ``AREA_API.md`` in this folder.

Importing this package is cheap: nothing here touches the bars database until ``analyze`` is called.
"""
VERSION = "v6.26"
UI_VERSION = "ciq-ui-1"
ENGINE = "v6"


def analyze(ticker, asof=None, bars=None, debug=False):
    """One chart as of one day: the v6 payload (``contract.validate`` clean, ``validated: true``)."""
    from . import compose
    return compose.analyze(ticker, asof=asof, bars=bars, debug=debug)
