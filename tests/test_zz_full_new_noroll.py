"""SCRATCH, never merged: the price server as it runs, for ten minutes. FAILS on purpose with its numbers in the message."""
import sys, pathlib
import pytest
sys.path.insert(0, str(pathlib.Path(__file__).parent / 'zz_soak'))
import runner


@pytest.mark.timeout(1500)
def test_full_new_noroll():
    pytest.fail(runner.full('new_noroll', 24110, 10, {'INGEST_READ_FIRST': '1', 'INGEST_LIGHT_FRAMES': '1', 'SOAK_FILES': 'noroll', 'SOAK_RATE': '5000', 'SOAK_BURST': '12000', 'SOAK_NAMES': '4000', 'SOAK_CUTS': '0'}))
