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
