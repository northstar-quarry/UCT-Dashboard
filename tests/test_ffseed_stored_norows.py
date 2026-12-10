"""(2026-12-09) The miss ledger's whole-feed bucket "not in any pack" (54 slow typed chart records) and the slow "no data".

(a) THE STORE'S TICKERS JOIN THE EXT UNIVERSE (ffseed.stored_symbols / ext_universe_parts): every symbol the server holds
    rows for, whatever its type, is an ext symbol when the listing does not name it, and is packed by the same gates.
    The store-only share of each ext pack is counted on its own (`build_tf` tally), and the manifest is unchanged.
(b) THE KNOWN NO-ROWS LIST (ffseed_norows.proved, ffseed._no_rows_claim): delisted names the server answers with no rows,
    each proved by the server's own verdict at 5 / 15 / 30 / 60, named under `absent.reasons.no_provider_data`, and
    dropped at the next pack once the store holds a row of one (or it is listed active again)."""
from datetime import date

import pytest

from api.services import ffseed, ffseed_norows
from tests.test_ffseed import _fake_read, _trading_days

ASOF = date(2026, 11, 18)


# ---- (a) the store's tickers ---------------------------------------------------------------------------------------

def test_every_plain_store_key_is_a_stored_symbol(monkeypatch):
    keys = ["MTEKW", "CAQUU", "NLYPF", "BRK.B", "BF-B", "AAPL", "I:SPX", "^VIX", "$TICK", "lower", "", "WAY.TOO.LONG.KEY.X"]
    assert ffseed.stored_symbols(lambda: keys) == ["AAPL", "BF-B", "BRK.B", "CAQUU", "MTEKW", "NLYPF"]
    monkeypatch.setenv("FFSEED_STORED", "0")
    assert ffseed.stored_symbols(lambda: keys) == []


def test_an_unreadable_store_leaves_the_listing_alone():
    def boom():
        raise OSError("disk")
    assert ffseed.stored_symbols(boom) == []


def _universe(monkeypatch, listing, stored, main, recent=None):
    """`recent`: the store-only symbols with a recent row (default: all of them); the others' newest row is 2019's."""
    from api.services import barspack, bars_sqlite
    monkeypatch.setenv("FFSEED_EXT", "1")
    monkeypatch.setattr(barspack, "_universe", lambda: list(listing))
    monkeypatch.setattr(ffseed, "stored_symbols", lambda keys=None: sorted(stored))
    monkeypatch.setattr(ffseed, "universe", lambda: list(main))
    fresh = set(stored if recent is None else recent)
    monkeypatch.setattr(bars_sqlite, "get_last_ts", lambda s, tf: (20261117 if s in fresh else 20190104) if tf == "D" else None)


def test_a_store_only_symbol_is_admitted_once_in_its_canonical_spelling_and_only_when_recent():
    asof = date(2026, 11, 18)
    rows = {("MTEKW", "5"): 1794940000, ("CAQUU", "D"): 20260101, ("OLDCO", "D"): 20190104, ("BRK.B", "D"): 20261117,
            ("BRK-B", "D"): 20261117, ("THIN", "15"): 1763000000}            # THIN: 15m only, 2025-11-12
    got, skipped = ffseed.admit_stored(["MTEKW", "CAQUU", "OLDCO", "BRK.B", "BRK-B", "THIN", "NONE"], asof,
                                       last_ts=lambda s, tf: rows.get((s, tf)))
    assert got == ["BRK-B", "CAQUU", "MTEKW", "THIN"]          # within the pass's reach (400 days), hyphen form only
    assert skipped == {"spelling": 1, "stale": 2, "unreadable": 0}   # BRK.B; OLDCO (2019), NONE (no row at all)


def test_the_store_only_admission_follows_the_pass_reach(monkeypatch):
    monkeypatch.setenv("FFSEED_INTRADAY_REACH_DAYS", "30")
    got, skipped = ffseed.admit_stored(["CAQUU"], date(2026, 11, 18), last_ts=lambda s, tf: 20260101 if tf == "D" else None)
    assert got == [] and skipped["stale"] == 1


def test_a_symbol_only_the_store_holds_is_an_ext_and_fill_symbol(monkeypatch):
    _universe(monkeypatch, listing=["AAA", "MTEK", "SPY"], stored=["AAA", "MTEK", "MTEKW", "CAQUU", "SGKOLD"],
              main=["AAA"])
    assert ffseed.ext_universe_parts() == (["MTEK", "SPY"], ["CAQUU", "MTEKW", "SGKOLD"])
    assert ffseed.ext_universe() == ["CAQUU", "MTEK", "MTEKW", "SGKOLD", "SPY"]
    assert ffseed.fill_universe() == ["AAA", "CAQUU", "MTEK", "MTEKW", "SGKOLD", "SPY"]   # the passes prove them too
    monkeypatch.setenv("FFSEED_EXT", "0")
    assert ffseed.ext_universe() == []


def _daily(syms):
    days = [d for d in _trading_days(date(2026, 1, 2), 240) if d <= ASOF]
    return {(s, "D"): [{"t": d.isoformat(), "o": 10.0, "h": 11.0, "l": 9.5, "c": 10.5, "v": 7} for d in days]
            for s in syms}


def test_the_ext_pack_holds_the_store_only_symbols_and_counts_their_share(monkeypatch):
    read = _fake_read(_daily(["AAA", "MTEK", "MTEKW", "CAQUU", "OLDCO"]))

    def build(stored):
        _universe(monkeypatch, listing=["AAA", "MTEK"], stored=stored + ["OLDCO"], main=["AAA"],
                  recent=["MTEKW", "CAQUU"])                     # OLDCO's newest row is 2019's: never admitted
        return ffseed.build(tfs=["D"], asof=ASOF, read=read, min_symbols=1, complete=lambda s, tf: True, workers=1,
                            absent=lambda asof, syms: None)["manifest"]
    m, before = build(["AAA", "MTEKW", "CAQUU"]), build([])
    assert m["ext"]["D"]["symbols"] == 3 and m["universe"]["ext"] == 3
    assert before["ext"]["D"]["symbols"] == 1 and before["universe"]["ext"] == 1
    # the manifest's records carry no new field: the contract (and every ETag the edge derives from it) is unchanged
    assert set(m) == set(before) and set(m["ext"]["D"]) == set(before["ext"]["D"])
    assert set(m["tfs"]["D"]) == set(before["tfs"]["D"]) and set(m["universe"]) == set(before["universe"])


def test_build_tf_counts_the_tallied_symbols_share():
    read = _fake_read(_daily(["AAA", "MTEKW"]))
    data, st = ffseed.build_tf("D", ["AAA", "MTEKW"], ASOF, "b1", read=read, tally=frozenset({"MTEKW"}))
    _d2, alone = ffseed.build_tf("D", ["MTEKW"], ASOF, "b1", read=read)
    assert st["symbols"] == 2 and st["tally"]["symbols"] == 1 and st["tally"]["bars"] == alone["bars"]
    assert 0 < st["tally"]["bytes"] < len(data)
    _d3, none = ffseed.build_tf("D", ["AAA", "MTEKW"], ASOF, "b1", read=read)
    assert "tally" not in none and _d3 == data                     # counting only: the same pack bytes


def test_a_store_only_symbol_is_named_whole_only_by_both_proofs(monkeypatch):
    """A store-only symbol's short copy is named whole as any other's: its rows were stored back to the reach (#4503's
    depth record) AND this copy holds all of them (#4514's cut). The build's own defaults, nothing passed for it."""
    from datetime import timedelta
    from api.services import bars_fetch, bars_sqlite, ffseed_format as fmt, ffseed_intraday, ffseed_onemin
    from tests.test_ffseed_rth_whole import _gapped
    rows, start = _gapped()
    run = [r for r in rows if r[0] >= start]
    table = {"AAA": run, "CUTCO": rows, "UNASKED": run, "PROVED": run}
    _universe(monkeypatch, listing=[], stored=["CUTCO", "UNASKED", "PROVED"], main=["AAA"])
    monkeypatch.setattr(bars_sqlite, "get_bars", lambda s, tf, n: table[s][-n:])
    reached = (ASOF - timedelta(days=ffseed_intraday.serve_reach_days("5"))).isoformat()
    monkeypatch.setattr(ffseed_intraday, "load_depth", lambda: {"5": {"CUTCO": reached, "PROVED": reached}})
    monkeypatch.setattr(ffseed_intraday, "known_complete", lambda asof, **k: lambda s, tf: True)
    monkeypatch.setattr(ffseed_intraday, "quiet_day", lambda asof, **k: lambda s: None)
    monkeypatch.setattr(ffseed_intraday, "thin_day", lambda asof, **k: lambda s: False)
    monkeypatch.setattr(ffseed_onemin, "known_complete", lambda asof, **k: lambda s: True)
    bars_fetch._proven_cache.clear()
    built = ffseed.build(tfs=["5"], asof=ASOF, min_symbols=1, workers=1, splits=lambda asof, syms: None,
                         absent=lambda asof, syms: None, served_delisted=lambda syms: None)
    tr = fmt.read_trailer(built["packs"]["ext/5"])
    assert set(tr["symbols"]) == {"CUTCO", "PROVED", "UNASKED"}           # all three are packed
    assert tr["rth_whole"] == ["PROVED"]
    assert "CUTCO" not in (tr.get("series_from") or {})


def test_a_spliced_symbols_tally_share_is_recounted():
    """#4506 splices one symbol of a child's pack and moves its counts: the store-only share moves with it."""
    read, counts = _fake_read(_daily(["AAA", "MTEKW"])), {}
    _d, st = ffseed.build_tf("D", ["AAA", "MTEKW"], ASOF, "b1", read=read, tally=frozenset({"MTEKW"}), per_symbol=counts)
    bars = st["tally"]["bars"]
    ffseed.move_counts(st, counts["MTEKW"], -1)
    assert not st["tally"].get("symbols") and not st["tally"].get("bars")
    ffseed.move_counts(st, counts["MTEKW"], 1)
    assert st["tally"]["symbols"] == 1 and st["tally"]["bars"] == bars > 0


# ---- (b) the known no-rows list -------------------------------------------------------------------------------------

REF = {"indices": [], "active": {"AAPL", "SYKE2"}, "inactive": {"SGK", "SYKE", "GKK", "AAPL", "HELD", "ALIAS",
                                                                     "FLIP", "FAULT", "TAKEN"}}


class _Server:
    """The server's answers, per symbol: its door, whether the store holds a row, its cold-fetch verdict per timeframe."""

    def __init__(self):
        self.held = {"HELD"}
        self.door = {"ALIAS": "alias"}
        self.verdicts = {"FLIP": {"30": False}, "FAULT": {"15": None}}
        self.asked = []

    def verdict(self, s, tf):
        self.asked.append((s, tf))
        return self.verdicts.get(s, {}).get(tf, True)

    def holds_any(self, s):
        return s in self.held

    def branch(self, s):
        return self.door.get(s, "provider")

    def kw(self, led):
        return dict(verdict=self.verdict, holds_any=self.holds_any, branch=self.branch, spell=lambda s: s.upper(),
                    led=led, persist=False)


def test_only_a_symbol_the_server_answers_with_no_rows_at_every_timeframe_is_named():
    srv, led = _Server(), {"proved": {}, "cursor": ""}
    got = ffseed_norows.proved(ASOF, REF, {"TAKEN"}, **srv.kw(led))
    # AAPL listed active, HELD stored, ALIAS another door, FLIP rows at 30m, FAULT no verdict at 15m, TAKEN claimed
    assert got == ["GKK", "SGK", "SYKE"]
    assert {tf for s, tf in srv.asked if s == "SGK"} == set(ffseed_norows.PROOF_TFS)   # every timeframe asked
    assert not any(s in ("AAPL", "HELD", "ALIAS", "TAKEN") for s, _ in srv.asked)
    assert "FLIP" not in led["proved"] and "FAULT" not in led["proved"]


def test_a_symbol_that_gains_rows_leaves_the_next_pack():
    srv, led = _Server(), {"proved": {}, "cursor": ""}
    assert ffseed_norows.proved(ASOF, REF, {"TAKEN"}, **srv.kw(led)) == ["GKK", "SGK", "SYKE"]
    srv.held.add("SGK")                                       # the store now holds a row of SGK
    ref2 = dict(REF, active=REF["active"] | {"SYKE"})          # SYKE listed active again (a reused ticker)
    srv.asked.clear()
    nxt = date(2026, 11, 19)
    assert ffseed_norows.proved(nxt, ref2, {"TAKEN"}, **srv.kw(led)) == ["GKK"]
    assert "SGK" not in led["proved"] and "SYKE" not in led["proved"]


def test_a_proof_older_than_its_age_is_asked_again_or_not_named(monkeypatch):
    monkeypatch.setenv("FFSEED_NOROWS_MAX_AGE_DAYS", "7")
    srv = _Server()
    led = {"proved": {"GKK": "2026-11-01", "SGK": "2026-11-17"}, "cursor": "ZZZZ"}
    srv.verdicts["GKK"] = {"5": None}                          # tonight's re-proof of GKK has no verdict
    got = ffseed_norows.proved(ASOF, REF, set(), **srv.kw(led))
    assert "GKK" not in got and "SGK" in got
    assert ("GKK", "5") in srv.asked                           # the expiring proof was asked first


def test_no_whole_reference_or_off_claims_nothing(monkeypatch):
    srv = _Server()
    assert ffseed_norows.proved(ASOF, None, set(), **srv.kw({"proved": {"SGK": ASOF.isoformat()}, "cursor": ""})) is None
    monkeypatch.setenv("FFSEED_NOROWS", "0")
    assert ffseed_norows.proved(ASOF, REF, set(), **srv.kw({"proved": {}, "cursor": ""})) is None


def test_the_budget_rotates_through_the_candidates(monkeypatch):
    monkeypatch.setenv("FFSEED_NOROWS_PER_NIGHT", "2")
    srv, led = _Server(), {"proved": {}, "cursor": ""}
    nights = []
    for _ in range(3):
        srv.asked.clear()
        nights.append(ffseed_norows.proved(ASOF, REF, {"TAKEN"}, **srv.kw(led)))
        assert len({s for s, _tf in srv.asked}) <= 2                  # at most the budget's symbols asked a night
    # FAULT and FLIP first (no verdict, rows), then GKK and SGK, then SYKE: an undecided one never stalls the rotation
    assert nights == [[], ["GKK", "SGK"], ["GKK", "SGK", "SYKE"]]


def test_the_ledger_is_saved_and_read_back(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    srv = _Server()
    kw = srv.kw(None)
    kw.pop("led"), kw.pop("persist")
    assert ffseed_norows.proved(ASOF, REF, {"TAKEN"}, **kw) == ["GKK", "SGK", "SYKE"]
    assert set(ffseed_norows.load()["proved"]) == {"GKK", "SGK", "SYKE"}


def _absent():
    return {"asof": ASOF.isoformat(), "tfs": ["5", "15", "30", "60"], "symbols": ["PLAIN"],
            "reasons": {"no_provider_data": ["IDXA"], "delisted": ["DEADCO"]}, "allSession": {"no_provider_data": ["IDXA"]}}


def test_the_claim_joins_the_servers_reason_once_and_never_all_session():
    a = _absent()
    seen = {}

    def no_rows(asof, ref, taken):
        seen["taken"] = set(taken)
        return ["SGK", "PLAIN", "DEADCO", "EXTA", "SYKE"]
    ffseed._no_rows_claim(a, ["AAA"], ["EXTA"], {"PACKED"}, ASOF, lambda: REF, no_rows)
    assert a["reasons"]["no_provider_data"] == ["IDXA", "SGK", "SYKE"]
    assert a["allSession"] == {"no_provider_data": ["IDXA"]}            # its claim ends at the next open
    assert a["reasons"]["delisted"] == ["DEADCO"] and a["symbols"] == ["PLAIN"]
    assert {"AAA", "EXTA", "PACKED", "PLAIN", "DEADCO"} <= seen["taken"] and "IDXA" not in seen["taken"]


def test_the_npd_switch_withdraws_it_and_an_error_adds_nothing(monkeypatch):
    a = _absent()

    def boom(*a_, **k):
        raise RuntimeError("x")
    ffseed._no_rows_claim(a, [], ["EXTA"], set(), ASOF, lambda: REF, boom)
    assert a == _absent()
    monkeypatch.setenv("FFSEED_ABSENT_NPD", "0")
    ffseed._no_rows_claim(a, [], ["EXTA"], set(), ASOF, lambda: REF, lambda *x: ["SGK"])
    assert a == _absent()


def test_the_build_names_the_proven_list_in_its_manifest(monkeypatch):
    read = _fake_read(_daily(["AAA"]))
    m = ffseed.build(tfs=["D"], symbols=["AAA"], ext_symbols=["EXTA"], asof=ASOF, read=read, min_symbols=1,
                     complete=lambda s, tf: True, workers=1, absent=lambda asof, syms: [],
                     delisted=lambda active: [], no_provider_data=lambda taken: [], reference=lambda: REF,
                     no_rows=lambda asof, ref, taken: ["SGK"] if ref is REF else [])["manifest"]
    assert m["absent"]["reasons"]["no_provider_data"] == ["SGK"]


def test_the_claim_asks_no_provider_and_checks_again_now():
    srv, led = _Server(), {"proved": {}, "cursor": ""}
    ffseed_norows.prove(ASOF, REF, {"TAKEN"}, **srv.kw(led))
    assert set(led["proved"]) == {"GKK", "SGK", "SYKE"}
    srv.asked.clear()
    srv.held.add("SGK")                                       # SGK gained a row after its proof
    nxt = date(2026, 11, 19)
    kw = {k: v for k, v in srv.kw(led).items() if k in ("holds_any", "branch", "spell", "led")}
    assert ffseed_norows.claim(nxt, REF, {"TAKEN"}, **kw) == ["GKK", "SYKE"]
    assert srv.asked == []                                    # nothing asked before the publish


def test_the_build_claims_from_the_ledger_and_proves_after_the_publish(monkeypatch):
    calls = []
    monkeypatch.setattr(ffseed_norows, "claim", lambda asof, ref, taken: calls.append("claim") or ["SGK"])
    monkeypatch.setattr(ffseed_norows, "prove", lambda asof, ref, taken: calls.append(("prove", asof, ref)))
    read = _fake_read(_daily(["AAA"]))
    m = ffseed.build(tfs=["D"], symbols=["AAA"], ext_symbols=["EXTA"], asof=ASOF, read=read, min_symbols=1,
                     complete=lambda s, tf: True, workers=1, absent=lambda asof, syms: [],
                     delisted=lambda active: [], no_provider_data=lambda taken: [], reference=lambda: REF)["manifest"]
    assert m["absent"]["reasons"]["no_provider_data"] == ["SGK"] and calls == ["claim"]   # no proof before the publish
    ffseed._prove_no_rows_after_publish()                      # build_and_publish, after `_publish_manifest`
    assert calls == ["claim", ("prove", ASOF, REF)]
    ffseed._prove_no_rows_after_publish()                      # once per build
    assert len(calls) == 2


def test_the_proofs_run_only_after_the_manifest_is_published():
    import inspect
    src = inspect.getsource(ffseed.build_and_publish)
    assert src.count("_prove_no_rows_after_publish()") == 1
    assert src.index("_publish_manifest(") < src.index("_prove_no_rows_after_publish()")
