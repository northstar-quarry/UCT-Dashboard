"""The V2 fast-path yield gate is declared on the flag ledger. Its behaviour is tested in
tests/test_uct_agent_v2_fastpath_yield.py; this one check is here, outside the `test_uct_agent*` suite, because it reads
docs/feature_flags.json: every docs file the Agent suite reads must start Agent CI when it changes
(tests/test_ci_agent_docs_paths.py), and that ledger changes many times a day for flags that are not the Agent's."""
import json
from pathlib import Path

from api.services import feature_flag_index as idx
from api.services.uct_agent import turn_v2 as v2


def test_the_gate_is_on_the_flag_ledger():
    """The env name carries a gate marker (ENABLED), so the AST ledger index sees it and docs/feature_flags.json must
    declare it (tests/test_feature_flag_ledger.py fails by name otherwise)."""
    assert idx.is_gate(v2.FASTPATH_ENV) and idx.needs_declaration(v2.FASTPATH_ENV, None)
    ledger = json.loads((Path(__file__).resolve().parents[1] / "docs" / "feature_flags.json").read_text(encoding="utf-8"))
    row = ledger["flags"][v2.FASTPATH_ENV]
    assert row["status"] in ("dark", "pending") and row["where"] == []          # DARK: armed nowhere
