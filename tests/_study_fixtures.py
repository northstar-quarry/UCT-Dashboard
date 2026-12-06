"""Shared study-test fixture (2026-12-01). Kept OUT of tests/conftest.py, which is an AUDIT self-protected path that
cannot pass the merge queue (agent_ci_required.py): modules opt in with
    from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
    pytestmark = pytest.mark.usefixtures("study_datasets_listed")
"""
import pytest


@pytest.fixture
def study_datasets_listed(monkeypatch):
    """UCT_AGENT_STUDY_DATASETS FAILS CLOSED (2026-12-01, AUDIT-1): unset lists and runs NO study dataset. A study test
    module whose subject is not the allowlist opts in with `pytestmark = pytest.mark.usefixtures("study_datasets_listed")`:
    every registered dataset listed BY NAME (no wildcard exists), as the owner would arm them all. The allowlist itself
    is pinned, with this fixture absent, in tests/test_uct_agent_study_dataset_acl.py."""
    from api.services.uct_agent.study import catalog
    monkeypatch.setenv(catalog.DATASETS_ENV, ",".join(catalog.registry().ids()))
    yield


class WaitSpyPool:
    """The study load pool (study/series._pool), recording the `timeout` every pooled read is waited for with
    (`fut.result(timeout=…)`). A bounded-read test pins the bound the code USES (== series.LOAD_TIMEOUT_S), not how long
    the run took: a fixed bound of its own (AUDIT-2 F3s / F3p) or no bound at all is caught with no clock read."""

    def __init__(self, real):
        self.real, self.waits = real, []

    def submit(self, *a, **k):
        fut, spy = self.real.submit(*a, **k), self

        class _Fut:
            def result(self, timeout=None):
                spy.waits.append(timeout)
                return fut.result(timeout=timeout)

            def __getattr__(self, name):
                return getattr(fut, name)
        return _Fut()

    def __getattr__(self, name):
        return getattr(self.real, name)


def refused_before_and_at_run(plan, nid, code, turn="t-so1"):
    """SO-1 (2026-12-06): a knowability refusal is made BEFORE anything runs (plan.validate, so the planner's repair round
    sees it) and, as the backstop, AT run time for a plan that reached exec unvalidated: the same code, the same words.
    Returns (run result, the step's record)."""
    import json as _json
    from api.services.uct_agent.study import exec as _X
    from api.services.uct_agent.study import plan as _P
    _norm, why = _P.validate(_json.loads(_json.dumps(plan)))
    assert why is not None and why["code"] == code, why
    res = _X.run(_json.loads(_json.dumps(plan)), user_id=7, turn_id=turn)
    rec = next(n for n in res["nodes"] if n["id"] == nid)
    assert rec["status"] != "ok" and rec.get("code") == code, rec
    assert why["detail"] == f"step {nid}: {rec['detail']}", (why["detail"], rec["detail"])
    return res, rec
