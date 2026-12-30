import pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from run_one import check


def test_number_and_list(capfd):
    check(capfd, "zz_counts.py")
