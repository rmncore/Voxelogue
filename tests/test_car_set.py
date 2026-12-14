"""Validation rules for the car set, two-human scenes, and off-screen voices."""
import copy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import pipeline


class CarSetTests(unittest.TestCase):
    def setUp(self):
        self.episode = {
            "title": "Night drive", "set": "car", "light": "night", "seed": 9, "clock": "3:07",
            "cast": {
                "milo": {"rig": "human", "seat": "driver"},
                "dev": {"rig": "human", "seat": "passenger"},
                "backseat": {"rig": "voice", "displayName": "Back seat"},
            },
            "beats": [
                {"shot": "road", "sign": {"at": 0.2, "text": "MILE 9"}, "hold": 2.0},
                {"shot": "cu", "speaker": "dev", "text": "Didn't we just pass that sign?",
                 "clock": {"from": "3:07", "to": "3:06", "at": 0.8},
                 "cuts": [{"at": 0.6, "shot": "clock"}, {"at": 1.0, "shot": "footwell"}]},
                {"shot": "react", "speaker": "backseat", "text": "Don't stop the car."},
                {"shot": "black", "card": {"title": "FOLLOW FOR PART 2", "subtitle": "Part 1 / 10"}, "hold": 2.0},
            ],
        }

    def normalized(self, episode=None):
        episode = copy.deepcopy(episode or self.episode)
        pipeline.normalize_shots(episode)
        pipeline.validate(episode)
        return episode

    def test_two_humans_and_a_voice_validate_in_the_car(self):
        episode = self.normalized()
        self.assertEqual(episode["beats"][1]["shot"], "passenger")
        # An off-screen voice has no seat; its reaction shot is the passenger.
        self.assertEqual(episode["beats"][2]["shot"], "passenger")

    def test_two_humans_need_the_car_set(self):
        self.episode["set"] = "desk"
        self.episode.pop("light")
        for beat in self.episode["beats"]:
            for key in ("sign", "clock", "cuts"):
                beat.pop(key, None)
            beat["shot"] = "two"
        with self.assertRaisesRegex(ValueError, "car set only"):
            self.normalized()

    def test_seats_must_be_driver_and_passenger(self):
        self.episode["cast"]["dev"]["seat"] = "driver"
        with self.assertRaisesRegex(ValueError, "seat driver and seat passenger"):
            self.normalized()

    def test_car_shots_and_inserts_are_car_only(self):
        episode = {
            "title": "Desk", "set": "desk", "seed": 1,
            "cast": {"human": {"rig": "human"}, "mascot": {"rig": "mascot"}},
            "beats": [{"shot": "road", "hold": 1.0}],
        }
        with self.assertRaisesRegex(ValueError, "needs the car set"):
            self.normalized(episode)
        episode["beats"][0] = {"shot": "two", "hold": 1.0, "clock": "3:06"}
        with self.assertRaisesRegex(ValueError, "clock needs the car set"):
            self.normalized(episode)

    def test_voice_cannot_act_and_car_rejects_standing_moves(self):
        self.episode["beats"][2]["action"] = "nod"
        with self.assertRaisesRegex(ValueError, "off-screen voice cannot act"):
            self.normalized()
        self.episode["beats"][2].pop("action")
        self.episode["beats"][1]["action"] = "hop"
        with self.assertRaisesRegex(ValueError, "seated car pose"):
            self.normalized()

    def test_card_validates_title_length(self):
        self.episode["beats"][3]["card"]["title"] = "X" * 41
        with self.assertRaisesRegex(ValueError, "card needs a short title"):
            self.normalized()


if __name__ == "__main__":
    unittest.main()
