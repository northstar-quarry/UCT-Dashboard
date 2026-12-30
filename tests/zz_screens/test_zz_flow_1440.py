import pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from run_one import check


def test_every_page_follows(capfd):
    check(capfd, "flow.py", "1440")
