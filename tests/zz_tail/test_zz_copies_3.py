import os, sys
sys.path.insert(0, os.path.dirname(__file__))


def test_copies():
    import copies
    copies.go(3)
