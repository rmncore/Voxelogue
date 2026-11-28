import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import pipeline


class CharacterLibraryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = json.loads((ROOT / "characters" / "catalog.json").read_text(encoding="utf-8"))

    def test_catalog_has_four_variants_per_role(self):
        self.assertEqual(len(self.catalog["humans"]), 12)
        self.assertEqual(len(self.catalog["mascots"]), 4)
        self.assertTrue(all(len(role["variants"]) == 4 for role in self.catalog["humans"]))
        self.assertTrue(all(len(role["variants"]) == 4 for role in self.catalog["mascots"]))

    def test_every_catalog_reference_has_matching_format_and_rig(self):
        for group_name, expected_rig, expected_format in (
            ("humans", "human", "voxel-human-v1"),
            ("mascots", "mascot", "voxel-mascot-v1"),
        ):
            for group in self.catalog[group_name]:
                for variant in group["variants"]:
                    asset = json.loads((ROOT / "characters" / variant["file"]).read_text(encoding="utf-8"))
                    self.assertEqual(asset["format"], expected_format, variant["file"])
                    self.assertEqual(asset["character"]["rig"], expected_rig, variant["file"])
                    self.assertEqual(variant["rig"], expected_rig, variant["file"])

    def test_human_identity_stays_fixed_across_outfits(self):
        for role in self.catalog["humans"]:
            identity = None
            for variant in role["variants"]:
                character = json.loads((ROOT / "characters" / variant["file"]).read_text(encoding="utf-8"))["character"]
                current = tuple(character.get(key) for key in ("skin", "hair", "hairStyle", "beardStyle", "beardColor"))
                identity = current if identity is None else identity
                self.assertEqual(current, identity, variant["file"])

    def test_only_grandpa_has_a_trimmed_beard(self):
        for role in self.catalog["humans"]:
            for variant in role["variants"]:
                character = json.loads((ROOT / "characters" / variant["file"]).read_text(encoding="utf-8"))["character"]
                if role["role"] == "Grandpa":
                    self.assertEqual(character.get("beardStyle"), "trimmed", variant["file"])
                else:
                    self.assertIsNone(character.get("beardStyle"), variant["file"])

    def test_mascot_signature_stays_fixed_across_colorways(self):
        for role in self.catalog["mascots"]:
            signature = None
            for variant in role["variants"]:
                character = json.loads((ROOT / "characters" / variant["file"]).read_text(encoding="utf-8"))["character"]
                current = tuple(character.get(key) for key in ("shape", "eyeStyle", "legs", "antenna", "finish"))
                signature = current if signature is None else signature
                self.assertEqual(current, signature, variant["file"])

    def test_pipeline_loads_human_reference_and_keeps_cast_overrides(self):
        source = ROOT / "build" / "reference-consumer.json"
        cast = pipeline.load_character_reference(source, "mom", {
            "reference": "../characters/people/mom/mustard-cardigan.human.json",
            "voice": "Microsoft Zira Desktop",
        })
        self.assertEqual(cast["rig"], "human")
        self.assertEqual(cast["displayName"], "Mom")
        self.assertEqual(cast["voice"], "Microsoft Zira Desktop")
        self.assertNotIn("reference", cast)

    def test_pipeline_loads_every_catalog_reference(self):
        source = ROOT / "build" / "reference-consumer.json"
        for group_name, expected_rig in (("humans", "human"), ("mascots", "mascot")):
            for role in self.catalog[group_name]:
                for variant in role["variants"]:
                    path = (ROOT / "characters" / variant["file"]).resolve()
                    loaded = pipeline.load_character_reference(source, role["id"], {"reference": str(path)})
                    self.assertEqual(loaded["rig"], expected_rig, variant["file"])
                    self.assertNotIn("reference", loaded, variant["file"])

    def test_legacy_claude_reference_still_loads(self):
        source = ROOT / "build" / "reference-consumer.json"
        cast = pipeline.load_character_reference(source, "claude", {"reference": "../ember.mascot.json"})
        self.assertEqual(cast["rig"], "mascot")
        self.assertEqual(cast["displayName"], "Claude")

    def test_pipeline_rejects_mismatched_reference_rig(self):
        with self.assertRaisesRegex(ValueError, "does not match the human reference"):
            pipeline.load_character_reference(ROOT / "build" / "reference-consumer.json", "mom", {
                "rig": "mascot",
                "reference": "../characters/people/mom/mustard-cardigan.human.json",
            })


if __name__ == "__main__":
    unittest.main()
