"""Batch 8 (AUDIT-2 custody 12-06): family-sealed-v1 is registered by sha only (the set itself is never read here)."""
from tools import agent_bench as ab


def test_the_family_set_is_registered_as_sealed():
    assert ab.SEALED_SETS["175e7046bbf8ec359ecbb4099357163ebf9a25288159f3cd8824c47c070b7681"] == "family-sealed-v1"
    assert len(ab.SEALED_SETS) == len(set(ab.SEALED_SETS.values()))
