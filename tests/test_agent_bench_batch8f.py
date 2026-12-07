"""Runner batch 8f (AUDIT-2 R2, 12-07): sealed-set registrations, the Opus 5.5 price row, a closed --model
allowlist, and latency percentiles with n. Nothing here opens a sealed file or reaches a model, key or ledger row."""
import json

import pytest

from tools import agent_bench as ab
from tools import agent_eval_ledger as L

NEW_SETS = {
    "8b958cea4f7beaf2a02fefe21415ba48951a68154752acc5db71e15535340a6b": "chart-targeting-v1-half-a",
    "ffd60670ec1bec07e0b2b6b661c5f606c36e4b4e63671b97a3708dfdd909dfae": "chart-targeting-v1-half-b",
    "4d89a6525b542ad08e3f30b01c56047b11feae17669e774e673263a72beaa8e7": "prcheck-4074-sealed-v1",
    "7af26cc5c539520006875645ee09ab51ac16691820541cd9ba949aa8a24baba3": "prcheck-4095-sealed-v1",
}


def test_the_8f_sets_are_registered_as_sealed_by_full_sha():
    for sha, label in NEW_SETS.items():
        assert ab.SEALED_SETS[sha] == label
    assert len(ab.SEALED_SETS) == len(set(ab.SEALED_SETS.values()))           # no label registered twice
    assert all(len(s) == 64 for s in ab.SEALED_SETS)                         # full shas only, never a prefix
    assert "chart-targeting-v1" in ab.SEALED_SETS.values()                    # the whole set stays registered
