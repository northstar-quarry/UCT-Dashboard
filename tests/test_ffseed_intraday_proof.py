"""The proof ledger's reader on its own (api/services/ffseed_intraday_proof.py, 2026-12-20): one reader, re-exported by
ffseed_intraday, its timeframes ffseed's, and nothing in it pulls a thread-starting module into bars-api's graph."""
from api.services import ffseed, ffseed_intraday, ffseed_intraday_proof as proof


def test_its_timeframes_are_the_gated_ones():
    assert tuple(proof.PROOF_TFS) == tuple(ffseed.GATED_TFS)


def test_ffseed_intraday_reads_through_the_one_reader():
    for name in ("_ledger_path", "_empty", "load_ledger", "_store_rev", "_holds", "known_complete", "_LEDGER_FILE"):
        assert getattr(ffseed_intraday, name) is getattr(proof, name), name


def test_bars_prewarm_reads_the_proof_without_ffseed_intraday():
    import ast
    import inspect
    from api.services import bars_prewarm
    names = {a.name for n in ast.walk(ast.parse(inspect.getsource(bars_prewarm)))
             if isinstance(n, (ast.Import, ast.ImportFrom)) for a in n.names}
    assert "ffseed_intraday_proof" in names and "ffseed_intraday" not in names
