"""Check hand-occupancy failures before the pipeline requests audio."""
import copy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import pipeline


class PropConflictTests(unittest.TestCase):
    def setUp(self):
        self.episode = {
            "title": "Hand occupancy", "set": "desk", "seed": 1,
            "cast": {"human": {"rig": "human"}, "mascot": {"rig": "mascot"}},
            "beats": [{"shot": "two", "speaker": "mascot", "text": "Hello."}],
        }

    def test_campfire_rejects_two_hand_box(self):
        self.episode["cast"]["mascot"]["holding"] = "box"
        pipeline.validate(self.episode)
        self.episode["beats"][0]["set"] = "campfire"
        with self.assertRaisesRegex(ValueError, "two-handed box conflicts"):
            pipeline.validate(self.episode)
        self.episode["beats"][0]["boxPlacement"] = "ground"
        pipeline.validate(self.episode)

    def test_sip_uses_free_hand_around_one_handed_props(self):
        self.episode["beats"][0]["action"] = "sip"
        for holding in ("sign", "phone", "megaphone"):
            with self.subTest(holding=holding):
                episode = copy.deepcopy(self.episode)
                episode["cast"]["mascot"]["holding"] = holding
                pipeline.validate(episode)

    def test_campfire_sip_rejects_a_second_hand_prop(self):
        self.episode["cast"]["mascot"]["holding"] = "phone"
        self.episode["beats"][0].update(set="campfire", action="sip")
        with self.assertRaisesRegex(ValueError, "Campfire skewer and phone leave no free mascot hand"):
            pipeline.validate(self.episode)

    def test_sip_reuses_mascots_held_cup(self):
        self.episode["cast"]["mascot"]["holding"] = "cup"
        self.episode["beats"][0]["action"] = "sip"
        self.episode["beats"][0]["set"] = "campfire"
        pipeline.validate(self.episode)

    def test_campfire_human_can_sip_with_free_hand(self):
        episode = copy.deepcopy(self.episode)
        episode["set"] = "campfire"
        episode["beats"][0].update(speaker="human", action="sip")
        pipeline.validate(episode)

    def test_campfire_mascot_spin_rejects_grip_crossing_the_face(self):
        self.episode["beats"][0]["action"] = "spin"
        # The Voxel Video Generation spin move remains available to the mascot outside the
        # Campfire, where no roasting skewer is attached to its side arm.
        pipeline.validate(self.episode)
        self.episode["beats"][0]["set"] = "campfire"
        with self.assertRaisesRegex(ValueError, "Campfire mascot spin sweeps the fire-side grip across the face"):
            pipeline.validate(self.episode)

    def test_campfire_mascot_spin_rejects_with_headphones(self):
        self.episode["cast"]["mascot"]["holding"] = "headphones"
        self.episode["beats"][0].update(set="campfire", action="spin")
        with self.assertRaisesRegex(ValueError, "Campfire mascot spin sweeps the fire-side grip across the face"):
            pipeline.validate(self.episode)

    def test_campfire_human_spin_uses_supported_staging(self):
        episode = copy.deepcopy(self.episode)
        episode["set"] = "campfire"
        episode["beats"][0].update(speaker="human", action="spin")
        pipeline.validate(episode)

    def test_human_spin_uses_supported_non_campfire_staging(self):
        episode = copy.deepcopy(self.episode)
        episode["set"] = "gym"
        episode["beats"][0].update(speaker="human", action="spin")
        pipeline.validate(episode)

    def test_campfire_mascot_spin_rejects_with_hand_held_props(self):
        self.episode["beats"][0].update(set="campfire", action="spin")
        for holding in ("cup", "phone", "sign", "megaphone"):
            with self.subTest(holding=holding):
                episode = copy.deepcopy(self.episode)
                episode["cast"]["mascot"]["holding"] = holding
                with self.assertRaisesRegex(ValueError, "Campfire mascot spin sweeps the fire-side grip across the face"):
                    pipeline.validate(episode)
        episode = copy.deepcopy(self.episode)
        episode["cast"]["mascot"]["holding"] = "box"
        with self.assertRaisesRegex(ValueError, "two-handed box conflicts"):
            pipeline.validate(episode)
        episode["beats"][0]["boxPlacement"] = "ground"
        with self.assertRaisesRegex(ValueError, "Campfire mascot spin sweeps the fire-side grip across the face"):
            pipeline.validate(episode)


if __name__ == "__main__":
    unittest.main()
