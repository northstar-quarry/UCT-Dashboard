import pathlib, sys

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from run_one import check

pytestmark = pytest.mark.timeout(2400)


def test_where_the_keyboard_goes(capfd):
    check(capfd, "safari.py")
