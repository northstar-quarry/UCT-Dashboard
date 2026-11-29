"""The Agent's statements adapter names the source that answered, SEC EDGAR included.

Licensed-first pass 1 (#3061) put the company's own SEC EDGAR statements between FMP and Yahoo in
`financial_statements`; its `meta.source` then reads "SEC EDGAR". The adapter maps that label to the
envelope source `sec-edgar`, so the Agent never names FMP for statements EDGAR served."""
from api.services.uct_agent.marketdata import statements as st


def test_each_statements_label_maps_to_its_own_source():
    assert st._source_of({"source": "SEC EDGAR"}) == "sec-edgar"
    assert st._source_of({"source": "Yahoo Finance"}) == "yahoo-finance"
    assert st._source_of({"source": "FMP"}) == "fmp"
    assert st._source_of({}) == "fmp"
