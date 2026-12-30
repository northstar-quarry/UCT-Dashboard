import pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from run_part import check


def test_every_fault_is_noticed():
    check(2)
