"""⛔ `POST /api/flow-explain` IS RETIRED — and this file is what makes that a
decision rather than drift.

WHAT CHANGED, 2027-01-01
------------------------
Ravi, decluttering the contract-detail panel: *"No need for the color and
explain columns … Retire it, we don't use that feature."* So:

  * `app/src/pages/optionsFlow/FlowExplainButton.jsx` and its two test files
    are DELETED, and the `of-explain` cells are gone from `OptionsFlow.jsx`.
  * `app.include_router(flow_explain_router)` and its import are gone from
    `api/main.py`. The address no longer answers.

This file replaces the 28 route tests that used to live here (git history has
them). They exercised a door that is now closed, so keeping them green would
have meant keeping the door open.

⛔⛔ THE MODULE IS DELIBERATELY STILL ON DISK, AND THAT IS THE INVERSE OF
`test_earnings_router_stays_unmounted.py`, the rail this one is modelled on.
That one asserts its module is gone AND unimportable. This one asserts the
opposite, because `api/services/member_store_erasure.py` registers a Store over
`flow_explain.db` and reaches into `api/flow_explain.py` — lazily, at deletion
time — for `_db_path`, `_connect` and `_WRITE_LOCK`. Deleting the module raises
nothing at boot and then fails the FIRST member who deletes their account, with
real `flow_explain_user_requests` rows still on the production volume. A
retirement that strands member data is not a retirement.

So the two halves are pinned against each other on purpose: the ROUTE must stay
gone, and the MODULE must stay importable with those three symbols intact.
Every case carries a present-sibling control, so the file cannot pass by
answering "no" to everything.
"""
import importlib
import pytest


def _routes():
    from api.main import app
    out = set()
    for r in app.routes:
        for m in (getattr(r, "methods", None) or ()):
            out.add((m, getattr(r, "path", "")))
    return out


class TestTheRouteStaysGone:
    def test_post_api_flow_explain_is_not_in_the_live_route_table(self):
        assert ("POST", "/api/flow-explain") not in _routes()

    def test_no_route_at_all_answers_that_path(self):
        assert not [p for _, p in _routes() if p == "/api/flow-explain"]

    def test_control_the_walk_can_see_a_route_that_IS_mounted(self):
        # Without this, every assertion above passes on an empty set -- which is
        # exactly what a broken import of api.main would produce.
        paths = {p for _, p in _routes()}
        assert len(paths) > 100, f"route table looks empty ({len(paths)}): the walk is broken, not the route"
        assert "/api/health" in paths

    def test_main_does_not_import_the_router(self):
        import pathlib
        src = pathlib.Path("api/main.py").read_text(encoding="utf-8")
        assert "flow_explain_router" not in src
        assert "include_router(flow_explain_router)" not in src


class TestTheModuleStaysImportableForErasure:
    def test_the_module_still_imports(self):
        mod = importlib.import_module("api.flow_explain")
        assert mod is not None

    @pytest.mark.parametrize("sym", ["_db_path", "_connect", "_WRITE_LOCK"])
    def test_the_three_symbols_erasure_reaches_for_still_exist(self, sym):
        mod = importlib.import_module("api.flow_explain")
        assert hasattr(mod, sym), (
            f"member_store_erasure._flow_explain_* reaches for {sym} at deletion time; "
            "removing it breaks account deletion silently"
        )

    def test_control_a_name_it_does_not_define_is_absent(self):
        # Proves the check above is reading the real module, not a stub that
        # answers True to every hasattr.
        mod = importlib.import_module("api.flow_explain")
        assert not hasattr(mod, "_this_name_does_not_exist")

    def test_erasure_still_registers_the_flow_explain_store(self):
        from api.services import member_store_erasure as mse
        names = [getattr(s, "name", None) for s in mse.STORES]
        assert "flow_explain" in names, (
            "the Store that erases flow_explain_user_requests is gone; its rows "
            "would become unerasable member data"
        )

    def test_the_erasure_helpers_still_resolve_through_the_module(self):
        from api.services import member_store_erasure as mse
        assert callable(mse._flow_explain_path)
        assert callable(mse._flow_explain_connect)
        assert callable(mse._flow_explain_lock)
        assert isinstance(mse._flow_explain_path(), str)


class TestTheUIIsGone:
    @pytest.mark.parametrize("rel", [
        "app/src/pages/optionsFlow/FlowExplainButton.jsx",
        "app/src/pages/optionsFlow/FlowExplainButton.test.jsx",
        "app/src/pages/optionsFlow/explainMount.guard.test.js",
    ])
    def test_the_deleted_files_stay_deleted(self, rel):
        import pathlib
        assert not pathlib.Path(rel).exists()

    def test_control_a_sibling_that_should_still_be_there_is(self):
        import pathlib
        assert pathlib.Path("app/src/pages/optionsFlow/flowCompute.js").exists()

    def test_optionsflow_no_longer_references_the_button(self):
        import pathlib
        src = pathlib.Path("app/src/pages/OptionsFlow.jsx").read_text(encoding="utf-8")
        assert "FlowExplainButton" not in src
        assert "of-explain" not in src
