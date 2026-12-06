"""Design A3: every `memory` a reading choice carries (readings.catalogue.json) is a value the server's
remembered-choice store accepts. Mutant that must turn this red: a catalogue value the registry does not hold."""
import json
from pathlib import Path

from api.services import definition_conversation as dc

CATALOGUE = Path(__file__).resolve().parents[1] / "app/src/components/chart/builder/authoring/readings.catalogue.json"


class _Memory:
    def __init__(self):
        self.kept = []

    def remember(self, qid, value, label, source=None):
        self.kept.append((qid, value))
        return True


def test_every_reading_memory_is_a_choice_the_store_accepts():
    seen = 0
    for entry in json.loads(CATALOGUE.read_text(encoding="utf-8"))["entries"]:
        for v in entry["variants"]:
            m = v.get("memory")
            if not m:
                continue
            seen += 1
            mem = _Memory()
            assert dc.set_memory(mem, m["question"], m["value"]), (entry["id"], v["key"], m)
    assert seen >= 4
