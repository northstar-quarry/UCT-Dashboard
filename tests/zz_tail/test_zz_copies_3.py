import os, sys
import pytest
sys.path.insert(0, os.path.dirname(__file__))


@pytest.mark.timeout(2400)
def test_copies():
    import copies
    copies.go(3)
