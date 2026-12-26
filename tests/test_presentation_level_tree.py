"""Engine 153 -- `plots[].levelTree`: the server's copy of `levelTree.js::levelTreeProblem` (a level worked out from settings)."""
from api.services.presentation_schema import LEVEL_TREE_MAX_NODES, _check_level_tree, level_tree_problem


def num(v, **k):
    return {"type": "num", "value": v, **k}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


N = {"type": "series", "name": "n"}


def test_a_sum_of_settings_and_numbers_is_a_level():
    for tree in (N, num(5), num(14, param="p1"), op("u-", N), op("+", op("*", N, num(2)), num(-1.5)), op("/", N, num(3))):
        assert level_tree_problem(tree) is None


def test_anything_else_is_named():
    assert "not part of a level" in level_tree_problem(op("sma", N, num(2)))
    assert "takes 2 arguments" in level_tree_problem(op("-", N))
    assert "finite" in level_tree_problem(num(float("nan")))
    assert "`name`" in level_tree_problem({"type": "series"})
    assert "`param`" in level_tree_problem(num(1, param=""))
    deep = N
    for _ in range(LEVEL_TREE_MAX_NODES):
        deep = op("u-", deep)
    assert level_tree_problem(deep)
    assert level_tree_problem([1])


def test_only_a_guide_with_one_level_carries_one():
    def said(plot):
        out = []
        _check_level_tree(plot, "plots[0]", "", out)
        return len(out)
    assert said({"style": "hlines", "levels": [5], "levelTree": N}) == 0
    assert said({"style": "hlines", "levels": [5]}) == 0
    assert said({"style": "line", "levelTree": N}) == 1
    assert said({"style": "hlines", "levels": [5, 6], "levelTree": N}) == 1
    assert said({"style": "hlines", "levels": [5], "levelTree": op("pow", N, N)}) == 1
