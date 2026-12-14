"""Offline integration checks for the voxel episode audio build."""
import json
from html.parser import HTMLParser
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT))
import audio_pipeline
import pipeline


class AudioTags(HTMLParser):
    def __init__(self):
        super().__init__()
        self.audio = []

    def handle_starttag(self, tag, attributes):
        if tag == "audio":
            self.audio.append(dict(attributes))


class AudioBuildTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not shutil.which("ffmpeg"):
            raise unittest.SkipTest("FFmpeg is required for the audio build")
        cls.temp = tempfile.TemporaryDirectory(prefix="voxel-audio-check-")
        cls.root = Path(cls.temp.name)
        cls.fixture = cls.root / "fixture.mp3"
        subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                        "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
                        "-codec:a", "libmp3lame", str(cls.fixture)], check=True)
        cls.fixture_bytes = cls.fixture.read_bytes()
        for relative in ("node_modules/three/build/three.module.js",
                         "node_modules/three/build/three.core.js",
                         "node_modules/gsap/dist/gsap.min.js", "world.js", "playback.js"):
            destination = cls.root / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(PROJECT / relative, destination)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def test_documented_episode_passes_validation(self):
        document = (PROJECT / "docs/pipeline.md").read_text(encoding="utf-8")
        example = document.split("```json", 1)[1].split("```", 1)[0]
        episode = json.loads(example)
        pipeline.normalize_shots(episode)
        pipeline.validate(episode)

    def test_build_creates_timed_audio_and_reuses_cache(self):
        episode = {
            "title": "Offline audio check", "set": "campfire", "seed": 9,
            "cast": {"human": {"rig": "human"}, "mascot": {"rig": "mascot"}},
            "soundscape": {"additionalSfx": [
                {"beat": 1, "offset": 0.2,
                 "prompt": "One gentle marshmallow pop above the campfire", "duration": 0.5,
                 "volume": 0.08}
            ]},
            "beats": [
                {"shot": "two", "speaker": "human", "text": "Hello there.",
                 "actor": "mascot", "mood": "happy", "delivery": "whisper"},
                {"set": "desk", "shot": "mascot", "speaker": "mascot",
                 "text": "Welcome back.", "mood": "smug", "action": "hop", "actionDuration": 0.5},
            ],
        }
        source = self.root / "episode.json"
        source.write_text(json.dumps(episode), encoding="utf-8")
        requests = []

        def fake_request(engine, method, url, payload=None, timeout=180, binary=False):
            requests.append((method, url, payload))
            self.assertTrue(binary)
            return self.fixture_bytes

        with mock.patch.object(pipeline, "ROOT", self.root), \
             mock.patch.object(audio_pipeline, "_find_keys", return_value=["offline-placeholder"]), \
             mock.patch.object(audio_pipeline.AudioEngine, "_request", new=fake_request):
            output = pipeline.build(source, silent=False)
            first_requests = list(requests)
            requests.clear()
            pipeline.build(source, silent=False)
            self.assertEqual(requests, [], "rebuilding unchanged audio should use the cache")

        speech = [payload for _, url, payload in first_requests if "/text-to-speech/" in url]
        self.assertEqual([item["text"] for item in speech],
                         ["[whispers] Hello there.", "[mischievously] Welcome back."])
        self.assertTrue(any("/music?" in url for _, url, _ in first_requests))
        sfx_requests = [payload for _, url, payload in first_requests if "/sound-generation?" in url]
        self.assertEqual(len(sfx_requests), 5)
        self.assertTrue(any("marshmallow pop" in payload["text"] for payload in sfx_requests))
        self.assertTrue(all(payload["model_id"] == "eleven_text_to_sound_v3"
                            for payload in sfx_requests))
        self.assertTrue(any(payload["loop"] for payload in sfx_requests))
        self.assertTrue(any(not payload["loop"] for payload in sfx_requests))

        manifest = json.loads((output / "audio_manifest.json").read_text(encoding="utf-8"))
        self.assertNotIn("offline-placeholder", (output / "audio_manifest.json").read_text(encoding="utf-8"))
        self.assertNotIn("offline-placeholder", (output / "index.html").read_text(encoding="utf-8"))
        self.assertEqual(manifest["voiceProvider"], "elevenlabs")
        self.assertTrue(all(voice["cached"] for voice in manifest["voices"]))
        self.assertEqual(len(manifest["ambience"]), 2)
        self.assertEqual(len(manifest["sfx"]), 3)
        self.assertEqual(manifest["warnings"], [])

        parser = AudioTags()
        parser.feed((output / "index.html").read_text(encoding="utf-8"))
        self.assertEqual(len(parser.audio), 8)
        self.assertEqual(len({clip["id"] for clip in parser.audio}), 8)
        for clip in parser.audio:
            self.assertTrue((output / clip["src"]).is_file(), clip["src"])
        music = next(clip for clip in parser.audio if clip["id"] == "music-bed")
        points = json.loads(music["data-automation"])["lanes"][0]["points"]
        self.assertEqual(points[-1]["v"], 0.0)
        self.assertLess(points[0]["v"], float(music["data-volume"]))

    def test_long_dialogue_keeps_music_ducked_through_final_fade(self):
        timeline = [{"start": index * 2.0, "speech": 0.8} for index in range(200)]
        points = audio_pipeline.AudioEngine._music_automation(timeline, 0.12, 0.4, 400)["lanes"][0]["points"]
        self.assertLessEqual(len(points), 512)
        self.assertEqual(points[-1], {"t": 400, "v": 0.0})
        self.assertTrue(all(point["v"] <= 0.048 for point in points))

    def test_music_denied_is_reported_and_supplied_track_works(self):
        source = self.root / "local-music-episode.json"
        output = self.root / "build" / "local-music-episode"
        timeline = [{"start": 0, "speech": 0.5, "set": "desk"}]
        episode = {"set": "desk", "soundscape": {"ambience": False, "sfx": []}}
        with mock.patch.object(audio_pipeline, "_find_keys", return_value=["test-key"]):
            engine = audio_pipeline.AudioEngine(self.root, source, output)
        with mock.patch.object(engine, "_cached_music", side_effect=audio_pipeline.AudioPipelineError("HTTP 402: unavailable")):
            self.assertEqual(engine.soundscape(episode, timeline, 1), [])
        self.assertIn("HTTP 402", engine.warnings[0])
        self.assertIsNone(engine.manifest["music"])

        episode["soundscape"]["music"] = {"file": str(self.fixture)}
        clips = engine.soundscape(episode, timeline, 1)
        self.assertEqual(len(clips), 1)
        self.assertEqual(engine.manifest["music"]["provider"], "file")
        self.assertTrue(clips[0]["path"].is_file())
        self.assertIn("automation", clips[0])

    def test_backup_key_takes_over_when_primary_is_out_of_credits(self):
        source = self.root / "backup-key-episode.json"
        output = self.root / "build" / "backup-key-episode"
        with mock.patch.object(audio_pipeline, "_find_keys", return_value=["primary-key", "backup-key"]):
            engine = audio_pipeline.AudioEngine(self.root, source, output)
        used = []

        def once(method, url, payload=None, timeout=180, binary=False):
            used.append(engine.api_key)
            if engine.api_key == "primary-key":
                raise audio_pipeline.AudioPipelineError("ElevenLabs returned HTTP 401: quota_exceeded")
            return {"ok": True}

        with mock.patch.object(engine, "_request_once", side_effect=once):
            self.assertEqual(engine._request("GET", "https://example.invalid"), {"ok": True})
        self.assertEqual(used, ["primary-key", "backup-key"])
        self.assertIn("backup key", engine.warnings[0])

        def other_error(method, url, payload=None, timeout=180, binary=False):
            raise audio_pipeline.AudioPipelineError("ElevenLabs returned HTTP 404: voice_not_found")

        with mock.patch.object(engine, "_request_once", side_effect=other_error):
            with self.assertRaises(audio_pipeline.AudioPipelineError):
                engine._request("GET", "https://example.invalid")


if __name__ == "__main__":
    unittest.main()
