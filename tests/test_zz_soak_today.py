"""SCRATCH, never merged: a long run of the price server's reader. FAILS on purpose with its numbers in the message."""
import sys, pathlib, os
import pytest
sys.path.insert(0, str(pathlib.Path(__file__).parent / 'zz_soak'))
import runner


@pytest.mark.timeout(1700)
def test_soak_today():
    pytest.fail(runner.go('today', 24011, 5, {'INGEST_READ_FIRST': '0', 'INGEST_LIGHT_FRAMES': '0'}))
