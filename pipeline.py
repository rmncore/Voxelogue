"""Compile and render a dialogue-driven voxel episode."""
import argparse
import html
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import wave
from array import array
from audio_pipeline import AudioEngine, audio_element

ROOT = Path(__file__).resolve().parent
# Optional caption-motion presets. The file is not shipped with the repo; drop a
# compatible pipeline-presets.json into assets/text-presets/ to enable them.
# Without it, captions use the built-in source fade.
CAPTION_PRESET_PATH = ROOT / "assets" / "text-presets" / "pipeline-presets.json"
CAPTION_PRESET_CATALOG = (json.loads(CAPTION_PRESET_PATH.read_text(encoding="utf-8-sig"))
                          if CAPTION_PRESET_PATH.is_file() else {"presets": []})
CAPTION_PRESET_BY_ID = {preset["id"]: preset for preset in CAPTION_PRESET_CATALOG["presets"]}
CAPTION_PRESET_ROLES = ("in", "out", "loop")
HF = "hyperframes@0.9.23"
SHOTS = {"human", "mascot", "two", "wide", "phone"}
# Car-only framings. "driver" and "passenger" are the seat close-ups; "road"
# looks forward through the windshield from the back seat; "backseat" looks
# back at the empty rear bench; "clock" and "footwell" are dashboard and floor
# inserts; "black" is an empty frame for end cards and hard cuts.
CAR_SHOTS = {"driver", "passenger", "road", "backseat", "clock", "footwell", "black"}
CAR_SEATS = ("driver", "passenger")
SHOTS |= CAR_SHOTS
CAMERA_STYLES = {"static", "push", "crash", "whip", "high", "low", "dutch", "track", "top", "ots"}
DIRECT_SHOT_CAMERAS = {"push", "crash", "whip", "high", "low", "dutch", "ots", "track", "top"}
ACTIONS = {"nod", "tilt", "raise", "glance", "react", "shake", "hop", "spin",
           "point", "wave", "shrug", "celebrate", "slump", "lean", "look",
           "facepalm", "cross", "think", "clap", "eyeroll", "gasp", "type", "sip"}
SETS = {"desk", "cafe", "campfire", "podcast", "office", "gym", "shop"}
QUICK_PLACE_SETS = {
    "kitchen", "living-room", "bedroom", "store", "restaurant", "office-place", "bank",
    "wedding-hall", "garage-startup", "classroom", "clinic", "corner-cafe",
}
SETS |= QUICK_PLACE_SETS
SETS.add("car")
SET_LIGHTS = {
    "desk": {"night", "day"},
    "cafe": {"day", "golden-hour", "night"},
    "campfire": {"night", "dusk"},
    "podcast": {"night", "day"},
    "office": {"night", "day"},
    "gym": {"night", "day"},
    "shop": {"day", "night"},
    **{name: {"day", "night"} for name in QUICK_PLACE_SETS},
    "car": {"night"},
}
ACTION_REVIEW_PHASES = {
    "nod": (0.25, 0.375, 0.625, 0.75),
    "shake": (0.125, 0.375, 0.625, 0.875),
    "wave": (0.0833, 0.25, 0.4167, 0.5833, 0.75, 0.9167),
    "clap": (0.1667, 0.3333, 0.5, 0.6667, 0.8333),
    "type": (0.125, 0.375, 0.625, 0.875),
    "spin": (0.25, 0.5, 0.75),
}
BASELINE_REVIEW_INTERVAL = 0.25
MOTION_REVIEW_INTERVAL = 0.10
CAMPFIRE_ACTION_REVIEW_INTERVAL = 1 / 30
RENDER_FRAME_REVIEW_RATE = 30
CHECK_AT_MAX_CHARS = 3500
CLOSING_CAPTION_MIN_VISIBLE_SECONDS = 2.0
CLOSING_CAPTION_FADE_CLEARANCE_SECONDS = 0.65


def require(condition, message):
    if not condition:
        raise ValueError(message)


def validate_caption_presets(settings, label):
    require(isinstance(settings, dict), f"{label} must be an object with in, out, or loop")
    for role, preset_id in settings.items():
        require(role in CAPTION_PRESET_ROLES,
                f"{label}: role must be one of {', '.join(sorted(CAPTION_PRESET_ROLES))}")
        if preset_id is None:
            continue
        require(isinstance(preset_id, str) and preset_id in CAPTION_PRESET_BY_ID,
                f"{label}: unknown caption preset {preset_id!r}"
                + ("" if CAPTION_PRESET_BY_ID else
                   f" (no preset catalog found at {CAPTION_PRESET_PATH.relative_to(ROOT).as_posix()})"))
        require(CAPTION_PRESET_BY_ID[preset_id]["role"] == role,
                f"{label}: {preset_id!r} is an {CAPTION_PRESET_BY_ID[preset_id]['role']} preset")


def effective_caption_presets(episode, beat):
    defaults = episode.get("captionPresets", {})
    overrides = beat.get("captionPresets", {})
    return {role: overrides.get(role, defaults.get(role)) for role in CAPTION_PRESET_ROLES}


def validate(episode):
    require(isinstance(episode["title"], str) and episode["title"].strip(), "Supply a title")
    require(episode["set"] in SETS, f"Set must be one of: {', '.join(sorted(SETS))}")
    default_light = episode.get("light")
    if default_light is not None:
        require(default_light in SET_LIGHTS.get(episode["set"], set()),
                f"Light must match the selected set: {', '.join(sorted(SET_LIGHTS.get(episode['set'], set())))}")
    require(episode.get("deskNightLighting", "portrait") in ("portrait", "classic"),
            "deskNightLighting must be portrait or classic")
    require(episode.get("skyline", "seeded") in ("seeded", "reference"),
            "skyline must be seeded or reference")
    require(episode.get("captionMode", "phrase") in ("phrase", "beat"),
            "captionMode must be phrase or beat")
    if "captionPresets" in episode:
        validate_caption_presets(episode["captionPresets"], "captionPresets")
    soundscape = episode.get("soundscape", {})
    require(isinstance(soundscape, dict), "soundscape must be an object")
    voice_config = soundscape.get("voice", {})
    require(isinstance(voice_config, dict), "soundscape.voice must be an object")
    if "provider" in voice_config:
        require(voice_config["provider"] in {"auto", "elevenlabs", "sapi"},
                "soundscape.voice.provider must be auto, elevenlabs, or sapi")
    if "model" in voice_config:
        require(isinstance(voice_config["model"], str) and voice_config["model"].strip(),
                "soundscape.voice.model must be a model ID")
    if "music" in soundscape:
        require(soundscape["music"] is False or isinstance(soundscape["music"], (str, dict)),
                "soundscape.music must be an object, a file path, or false")
    if "ambience" in soundscape:
        require(soundscape["ambience"] is False or isinstance(soundscape["ambience"], (str, dict, list)),
                "soundscape.ambience must be auto, an object, a list, or false")
    if "sfx" in soundscape:
        require(soundscape["sfx"] is False or isinstance(soundscape["sfx"], list),
                "soundscape.sfx must be a list or false")
    if "additionalSfx" in soundscape:
        require(soundscape["additionalSfx"] is False or isinstance(soundscape["additionalSfx"], list),
                "soundscape.additionalSfx must be a list or false")
    require(type(episode["seed"]) is int, "Seed must be an integer")
    cast = episode["cast"]
    require(all(spec.get("rig") in {"human", "mascot", "voice"} for spec in cast.values()),
            "Each cast member needs a human, mascot, or voice rig")
    on_screen = sorted(spec["rig"] for spec in cast.values() if spec["rig"] != "voice")
    require(isinstance(episode["beats"], list) and episode["beats"], "Supply at least one beat")
    beat_sets = {beat.get("set", episode["set"]) for beat in episode["beats"]}
    if on_screen == ["human", "human"]:
        # Two people share a scene only in the car, where each has a seat.
        require(beat_sets == {"car"}, "Two humans in one episode are supported in the car set only")
        seats = sorted(spec.get("seat") for spec in cast.values() if spec["rig"] == "human")
        require(seats == sorted(CAR_SEATS), "Give the two humans seat driver and seat passenger")
    else:
        require(on_screen == ["human", "mascot"],
                "Supply one human and one mascot, or two humans in the car set")
    if "car" in beat_sets:
        require(beat_sets == {"car"}, "The car set cannot be mixed with other sets yet")
    if "clock" in episode:
        require(isinstance(episode["clock"], str) and 0 < len(episode["clock"]) <= 8,
                "clock must be a short display string such as 3:07")
    for index, beat in enumerate(episode["beats"], 1):
        label = f"Beat {index}"
        if "captionPresets" in beat:
            validate_caption_presets(beat["captionPresets"], f"{label}.captionPresets")
        beat_set = beat.get("set", episode["set"])
        require(beat_set in SETS, f"{label}: unknown set")
        mascot = next((spec for spec in cast.values() if spec["rig"] == "mascot"), {})
        holding = mascot.get("holding", "none")
        if "boxPlacement" in beat:
            require(beat_set == "campfire" and holding == "box" and beat["boxPlacement"] == "ground",
                    f"{label}: boxPlacement ground requires a Campfire mascot with a box")
        require(not (beat_set == "campfire" and holding == "box") or beat.get("boxPlacement") == "ground",
                f"{label}: a two-handed box conflicts with the Campfire skewer; use boxPlacement ground if the script allows placing it beside the seat")
        beat_light = beat.get("light", default_light)
        if beat_light is not None:
            require(beat_light in SET_LIGHTS.get(beat_set, set()),
                    f"{label}: light must match the selected set")
        require(beat["shot"] in SHOTS, f"{label}: unknown shot")
        car_beat = beat_set == "car"
        for selection in (beat, *(beat.get("cuts", []) if isinstance(beat.get("cuts", []), list) else [])):
            shot_name = selection.get("shot") if isinstance(selection, dict) else None
            if shot_name in CAR_SHOTS:
                require(car_beat, f"{label}: the {shot_name} shot needs the car set")
            if car_beat and shot_name in {"human", "mascot", "phone"}:
                require(False, f"{label}: use driver, passenger, two, wide, road, backseat, clock, footwell, or black in the car")
            if car_beat and selection.get("camera") == "ots":
                require(False, f"{label}: over-the-shoulder is not staged for the car yet")
        if "clock" in beat:
            clock = beat["clock"]
            require(car_beat and (isinstance(clock, str) and 0 < len(clock) <= 8
                    or isinstance(clock, dict) and all(isinstance(clock.get(key), str)
                                                       and 0 < len(clock[key]) <= 8 for key in ("from", "to"))
                    and type(clock.get("at")) in (int, float) and 0 <= clock["at"] <= 30),
                    f"{label}: clock needs the car set and a display string, or from, to, and at")
        if "sign" in beat:
            sign = beat["sign"]
            require(car_beat and isinstance(sign, dict)
                    and type(sign.get("at", 0)) in (int, float) and 0 <= sign.get("at", 0) <= 30
                    and isinstance(sign.get("text", "MILE 9"), str) and 0 < len(sign.get("text", "MILE 9")) <= 12,
                    f"{label}: sign needs the car set, an optional at offset, and short text")
        if "card" in beat:
            card = beat["card"]
            require(isinstance(card, dict) and isinstance(card.get("title"), str)
                    and 0 < len(card["title"].strip()) <= 40
                    and isinstance(card.get("subtitle", ""), str) and len(card.get("subtitle", "")) <= 40
                    and type(card.get("at", 0)) in (int, float) and 0 <= card.get("at", 0) <= 30,
                    f"{label}: card needs a short title, an optional subtitle, and an optional offset")
        require(beat.get("camera", "static") in CAMERA_STYLES, f"{label}: unknown camera style")
        speaker = beat.get("speaker")
        text = beat.get("text", "")
        require(isinstance(text, str) and ((speaker in cast) if text.strip() else speaker is None),
                f"{label}: dialogue needs a known speaker")
        if "captionChunks" in beat:
            chunks = beat["captionChunks"]
            require(isinstance(chunks, list) and chunks
                    and all(isinstance(chunk, str) and 0 < len(chunk.strip()) <= 74 for chunk in chunks)
                    and " ".join(" ".join(chunks).split()) == " ".join(text.split()),
                    f"{label}: captionChunks must reproduce the dialogue in readable chunks")
        for key, default, limit in (("hold", 0.23, 30), ("push", 0, 0.6)):
            value = beat.get(key, default)
            require(type(value) in (int, float) and math.isfinite(value) and 0 <= value <= limit,
                    f"{label}: {key} must be between 0 and {limit}")
        for selection in (beat, *(beat.get("cuts", []) if isinstance(beat.get("cuts", []), list) else [])):
            if "pushDuration" in selection:
                duration = selection["pushDuration"]
                require(selection.get("camera") == "push"
                        and type(duration) in (int, float) and math.isfinite(duration)
                        and 1 / 30 <= duration <= 30,
                        f"{label}: pushDuration needs a push camera and must be between 1/30 and 30 seconds")
        require(text.strip() or beat.get("hold", 0) > 0, f"{label}: silent beat needs a hold")
        for key, minimum, maximum in (("actionAt", 0, 30), ("actionDuration", 1 / 30, 30)):
            if key in beat:
                value = beat[key]
                require("action" in beat and type(value) in (int, float) and math.isfinite(value)
                        and minimum <= value <= maximum, f"{label}: invalid {key}")
        if "action" in beat:
            require(beat["action"] in ACTIONS and beat.get("actor", speaker) in cast,
                    f"{label}: action needs a known actor and preset")
            action_spec = cast[beat.get("actor", speaker)]
            if beat["action"] == "spin" and beat_set == "campfire" and action_spec["rig"] == "mascot":
                require(False,
                        f"{label}: Campfire mascot spin sweeps the fire-side grip across the face; use a head/body action or assign the spin to the human")
            require(action_spec["rig"] != "voice", f"{label}: an off-screen voice cannot act")
            if beat_set == "car":
                require(beat["action"] not in {"spin", "hop", "celebrate", "sip", "lean", "slump", "type"},
                        f"{label}: {beat['action']} does not fit a seated car pose; use a head or hand action")
            if beat["action"] == "sip" and action_spec["rig"] == "mascot":
                require(holding != "box", f"{label}: both mascot hands are occupied by the box; choose another action")
                if beat_set == "campfire":
                    require(holding in {"none", "cup", "headphones"},
                            f"{label}: the Campfire skewer and {holding} leave no free mascot hand for a separate cup")
        if "mood" in beat:
            require(beat["mood"] in {"neutral", "happy", "angry", "sad", "shocked", "smug"},
                    f"{label}: mood must be neutral, happy, angry, sad, shocked, or smug")
            require(beat.get("actor", speaker) in cast,
                    f"{label}: mood needs a known actor")
        for key in ("delivery", "voiceTags"):
            if key in beat:
                value = beat[key]
                require(isinstance(value, str) or isinstance(value, list)
                        and all(isinstance(tag, str) and tag.strip() for tag in value),
                        f"{label}: {key} must be a delivery label or a list of labels")
        if "dissolve" in beat:
            dissolve = beat["dissolve"]
            require(isinstance(dissolve, dict) and dissolve.get("from") in SHOTS - {"phone"},
                    f"{label}: dissolve needs an outgoing camera preset")
            require(beat.get("shot") != "phone",
                    f"{label}: use the phone's physical rise instead of dissolving over its screen")
            seconds = dissolve.get("seconds")
            require(type(seconds) in (int, float) and math.isfinite(seconds) and 1 / 30 <= seconds <= 1,
                    f"{label}: dissolve seconds must be between 1/30 and 1")
        cuts = beat.get("cuts", [])
        require(isinstance(cuts, list), f"{label}: cuts must be a list")
        previous = 0
        for cut in cuts:
            require(isinstance(cut, dict) and cut.get("shot") in SHOTS,
                    f"{label}: each cut needs a known shot")
            require(cut.get("camera", "static") in CAMERA_STYLES,
                    f"{label}: unknown camera style on cut")
            at = cut.get("at")
            require(type(at) in (int, float) and math.isfinite(at) and at > previous,
                    f"{label}: cut times must increase from zero")
            previous = at
        if beat["shot"] == "phone" or any(cut["shot"] == "phone" for cut in cuts):
            prop = beat["phone"]
            require(isinstance(prop["title"], str) and 0 < len(prop["title"]) <= 70
                    and prop.get("style", "checklist") in ("checklist", "statement")
                    and isinstance(prop["items"], list) and 0 < len(prop["items"]) <= 7
                    and all(
                        isinstance(item, str) and 0 < len(item) <= 48
                        or isinstance(item, dict) and isinstance(item.get("text"), str)
                        and 0 < len(item["text"]) <= 48 and type(item.get("done")) is bool
                        and ("revealAfter" not in item or type(item.get("revealAfter")) in (int, float)
                             and math.isfinite(item["revealAfter"]) and 0 <= item["revealAfter"] <= 30)
                        for item in prop["items"]
                    ),
                    f"{label}: phone needs a short title, a supported style, and 1–7 short items")
        if "continuePhone" in beat:
            require(type(beat["continuePhone"]) is bool, f"{label}: continuePhone must be a boolean")
        if beat.get("continuePhone"):
            previous_beat = episode["beats"][index - 2] if index > 1 else {}
            require(beat["shot"] == previous_beat.get("shot") == "phone"
                    and not previous_beat.get("cuts") and beat["phone"] == previous_beat["phone"]
                    and beat_set == previous_beat.get("set", episode["set"])
                    and beat_light == previous_beat.get("light", default_light),
                    f"{label}: continuePhone needs the same uninterrupted phone shot in the previous beat")
        if "offer" in beat:
            offer = beat["offer"]
            require(isinstance(offer, dict) and all(
                isinstance(offer.get(key), str) and 0 < len(offer[key].strip()) <= limit
                for key, limit in (("heading", 30), ("discount", 14), ("button", 28))
            ) and type(offer.get("at", 0)) in (float, int) and 0 <= offer.get("at", 0) <= 30,
                    f"{label}: offer needs short heading, discount, and button text and an optional offset")


def save_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def waveform(path):
    with wave.open(str(path), "rb") as audio:
        require(audio.getsampwidth() == 2, f"{path.name}: supply 16-bit PCM WAV")
        fps, channels, frames = audio.getframerate(), audio.getnchannels(), audio.getnframes()
        samples = array("h", audio.readframes(frames))
    if sys.byteorder == "big":
        samples.byteswap()
    levels = []
    for index in range(math.ceil(frames / fps * 30)):
        start = (index * fps // 30) * channels
        end = ((index + 1) * fps // 30) * channels
        window = samples[start:end]
        rms = math.sqrt(sum(x * x for x in window) / max(1, len(window))) / 32768
        levels.append(round(min(1, max(0, (rms - 0.014) * 9)), 3))
    return frames / fps, levels


def captions(line, mode):
    chunks = []
    phrases = [line] if mode == "beat" else re.split(r"(?<=[.!?])\s+", line)
    limit = 74 if mode == "beat" else 54
    for phrase in phrases:
        chunk = []
        for word in phrase.split():
            if chunk and len(" ".join([*chunk, word])) > limit:
                chunks.append(" ".join(chunk))
                chunk = []
            chunk.append(word)
        if chunk:
            chunks.append(" ".join(chunk))
    return chunks


def closing_caption_min_duration(text):
    """Budget a readable final caption plus time for its fade-in."""
    word_count = len(text.split())
    if not word_count:
        return 0.0
    reading_seconds = max(CLOSING_CAPTION_MIN_VISIBLE_SECONDS, 0.5 + 0.3 * word_count)
    return reading_seconds + CLOSING_CAPTION_FADE_CLEARANCE_SECONDS


def script_episode(source, content):
    cast, beats = {}, []
    scene = "desk"
    light = None
    for number, raw in enumerate(content.splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("[") and line.endswith("]"):
            scene_spec = line[1:-1].strip().lower()
            if ":" in scene_spec:
                scene, light = (part.strip() for part in scene_spec.split(":", 1))
            else:
                scene, light = scene_spec, None
            require(scene in SETS, f"Line {number}: unknown scene {scene!r}")
            if light is not None:
                require(light in SET_LIGHTS.get(scene, set()),
                        f"Line {number}: unknown light {light!r} for scene {scene!r}")
            continue
        match = re.fullmatch(r"([^:]{1,40}):\s*(.+)", line)
        name, dialogue = match.groups() if match else ("Narrator", line)
        name = name.strip()
        require(name and dialogue.strip(), f"Line {number}: supply dialogue")
        if name not in cast:
            require(len(cast) < 2, f"Line {number}: the current reel rig supports two speakers")
            rig = "human" if not cast else "mascot"
            cast[name] = {
                "rig": rig, "displayName": name,
                "voice": "Microsoft David Desktop" if rig == "human" else "Microsoft Zira Desktop",
            }
        scene_start = not beats or beats[-1]["set"] != scene or beats[-1].get("light") != light
        beat = {"set": scene, "shot": "two" if scene_start else "cu",
                "speaker": name, "text": dialogue.strip()}
        if light is not None:
            beat["light"] = light
        beats.append(beat)
    require(beats, "The script has no dialogue")
    if len(cast) == 1:
        companion = "Companion" if "Companion" not in cast else "Mascot"
        cast[companion] = {"rig": "mascot", "displayName": companion}
    return {"title": source.stem.replace("-", " ").replace("_", " "),
            "set": beats[0]["set"], "seed": 137, "skyline": "reference",
            "captionMode": "beat", "cast": cast, "beats": beats}


def normalize_shots(episode):
    """Translate Voxel Video Generation Library shot cards into concrete camera and subject presets."""
    for beat in episode["beats"]:
        speaker_spec = episode["cast"].get(beat.get("speaker"), {})
        speaker_rig = speaker_spec.get("rig")
        subject = speaker_rig if speaker_rig in {"human", "mascot"} else "human"
        listener = "mascot" if subject == "human" else "human"
        if beat.get("set", episode.get("set")) == "car":
            # Car close-ups frame a seat. An off-screen voice has no seat, so
            # its close-up falls on the driver, who reacts to it.
            seat = speaker_spec.get("seat") if speaker_rig == "human" else None
            subject = seat if seat in CAR_SEATS else "driver"
            listener = "passenger" if subject == "driver" else "driver"
        selections = [beat, *(beat.get("cuts", []) if isinstance(beat.get("cuts", []), list) else [])]
        for selection in selections:
            if not isinstance(selection, dict) or not isinstance(selection.get("shot"), str):
                continue
            preset = selection["shot"].strip().lower()
            selection["shot"] = preset
            if preset == "cu":
                selection["shot"] = subject
            elif preset == "react":
                selection["shot"] = listener
            elif preset == "insert":
                selection["shot"] = "phone"
                if not isinstance(beat.get("phone"), dict):
                    detail = beat.get("insert")
                    if isinstance(detail, dict):
                        beat["phone"] = detail
                    else:
                        label = detail.strip() if isinstance(detail, str) else "Key detail"
                        copy = beat.get("text", "").strip() or label
                        beat["phone"] = {"title": label[:70], "items": [copy[:48]]}
            elif preset in {"human", "mascot"} and beat.get("set", episode.get("set")) == "car":
                selection["shot"] = subject if preset == "human" else preset
            elif preset in DIRECT_SHOT_CAMERAS:
                selection["shot"] = "wide" if preset in {"track", "top"} else subject
                if "camera" not in selection:
                    selection["camera"] = preset


def load_character_reference(source, actor_id, spec):
    reference = spec.get("reference")
    require(isinstance(reference, str) and reference.strip(),
            f"{actor_id}: reference must be a character JSON path")
    reference_path = Path(reference)
    if not reference_path.is_absolute():
        reference_path = source.parent / reference_path
    try:
        asset = json.loads(reference_path.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError) as error:
        require(False, f"{actor_id}: cannot read character reference {reference!r}: {error}")
    model = asset.get("character") if isinstance(asset, dict) else None
    require(isinstance(model, dict), f"{actor_id}: character reference must contain a character object")
    rig = model.get("rig")
    expected_format = {"human": "voxel-human-v1", "mascot": "voxel-mascot-v1"}.get(rig)
    require(expected_format is not None, f"{actor_id}: character reference has an unsupported rig")
    require(asset.get("format") == expected_format,
            f"{actor_id}: expected {expected_format} for the {rig} rig")
    require(spec.get("rig", rig) == rig,
            f"{actor_id}: cast rig {spec.get('rig')!r} does not match the {rig} reference")
    overrides = {key: value for key, value in spec.items() if key != "reference"}
    resolved = {**model, **overrides}
    require(resolved.get("rig") == rig,
            f"{actor_id}: cast overrides cannot change the reference rig")
    return resolved


def build(source, silent, mascot_reference=None, voice_provider="auto", no_soundscape=False):
    content = source.read_text(encoding="utf-8-sig")
    is_json = source.suffix.lower() == ".json"
    episode = json.loads(content) if is_json else script_episode(source, content)
    if mascot_reference is not None:
        require(not is_json, "For episode JSON, set the mascot's cast reference in the file")
        mascot_id = next(actor_id for actor_id, spec in episode["cast"].items()
                         if spec["rig"] == "mascot")
        episode["cast"][mascot_id] = {
            **episode["cast"][mascot_id], "reference": str(mascot_reference.resolve())
        }
    for actor_id, spec in episode["cast"].items():
        if "reference" not in spec:
            continue
        episode["cast"][actor_id] = load_character_reference(source, actor_id, spec)
    humans = [spec for spec in episode["cast"].values() if spec.get("rig") == "human"]
    if len(humans) == 2:
        # Default seating follows cast order: first human drives.
        for spec, seat in zip(humans, CAR_SEATS):
            spec.setdefault("seat", seat)
    normalize_shots(episode)
    validate(episode)
    output = ROOT / "build" / source.stem
    output.mkdir(parents=True, exist_ok=True)
    assets = output / "vendor"
    assets.mkdir(exist_ok=True)
    for name in ("three.module.js", "three.core.js"):
        shutil.copyfile(ROOT / "node_modules" / "three" / "build" / name, assets / name)
    shutil.copyfile(ROOT / "node_modules" / "gsap" / "dist" / "gsap.min.js", assets / "gsap.min.js")
    shutil.copyfile(ROOT / "world.js", output / "world.js")
    shutil.copyfile(ROOT / "naturalism.js", output / "naturalism.js")
    shutil.copyfile(ROOT / "playback.js", output / "playback.js")
    audio_engine = AudioEngine(ROOT, source, output, voice_provider, no_soundscape)
    files = audio_engine.voice_files(episode, source, silent)
    timing_files = audio_engine.timing_voice_files(episode, source) if silent else files
    timeline, audio, text_clips, offers, cards = [], [], [], [], []
    caption_mode = episode.get("captionMode", "phrase")
    last_caption_index = next((index for index in range(len(episode["beats"]) - 1, -1, -1)
                               if episode["beats"][index].get("text", "").strip()), None)
    frame = 0
    for index, beat in enumerate(episode["beats"]):
        text = beat.get("text", "").strip()
        speech, energy = 0, []
        if index in files:
            speech, energy = waveform(files[index])
            # Keep adjacent clips from overlapping after their timestamps are
            # serialized to six decimals.
            clip_duration = math.floor(speech * 1_000_000) / 1_000_000
            audio.append(audio_element({"id": f"voice-{index}", "path": files[index],
                                       "start": frame / 30, "duration": clip_duration,
                                       "track": 2, "volume": 1}, output))
        elif index in timing_files:
            # Silent staging keeps the supplied line's real duration and
            # speech energy without copying or adding its audio to the film.
            speech, energy = waveform(timing_files[index])
        elif text:
            speech = max(0.9, len(text.split()) / 2.9)
            energy = [round(0.6 + math.sin(n * 1.1) * 0.32, 2) for n in range(math.ceil(speech * 30))]
        start = frame / 30
        requested_hold = beat.get("hold", 0.23)
        closing_readability_hold = 0.0
        if text and index == last_caption_index:
            closing_readability_hold = max(
                0.0, closing_caption_min_duration(text) - speech - requested_hold)
        frame += max(1, math.ceil((speech + requested_hold + closing_readability_hold) * 30))
        duration = frame / 30 - start
        if "dissolve" in beat:
            first_cut = beat.get("cuts", [])
            limit = first_cut[0]["at"] if first_cut else duration
            require(beat["dissolve"]["seconds"] <= limit + 1e-9,
                    f"Beat {index + 1}: dissolve must finish before the next cut")
        if "actionAt" in beat or "actionDuration" in beat:
            action_end = beat.get("actionAt", 0) + beat.get("actionDuration", 0.95)
            require(action_end <= duration + 1e-9,
                    f"Beat {index + 1}: the timed action must fit in the {duration:.2f}s beat")
        require(all(cut["at"] < duration for cut in beat.get("cuts", [])),
                f"Beat {index + 1}: a cut falls after the beat ends at {duration:.2f}s")
        phone_start = None
        if beat.get("continuePhone"):
            previous_beat = timeline[-1]
            phone_start = previous_beat.get("phoneStart", previous_beat["start"])
        timeline.append({**beat, "start": start, "end": frame / 30, "speech": speech,
                         **({"phoneStart": phone_start} if phone_start is not None else {}),
                         **({"readabilityHold": round(closing_readability_hold, 6)}
                            if closing_readability_hold else {}),
                         "actor": beat.get("actor", beat.get("speaker")), "energy": energy,
                         "push": beat.get("push", 0), "camera": beat.get("camera", "static")})
        if "offer" in beat:
            offer = beat["offer"]
            offset = offer.get("at", 0)
            require(offset < duration, f"Beat {index + 1}: offer starts after the beat ends")
            heading, discount, button = (html.escape(offer[key]) for key in ("heading", "discount", "button"))
            offers.append(
                f'<aside id="offer-{index}" class="clip offer" data-start="{start + offset:.6f}" '
                f'data-duration="{duration - offset:.6f}" data-track-index="3">'
                f'<span>{heading}</span><strong>{discount}</strong>'
                f'<span class="offer-button">{button}</span></aside>')
        if "card" in beat:
            card = beat["card"]
            offset = card.get("at", 0)
            require(offset < duration, f"Beat {index + 1}: card starts after the beat ends")
            subtitle = html.escape(card.get("subtitle", ""))
            cards.append(
                f'<aside id="card-{index}" class="clip end-card" data-start="{start + offset:.6f}" '
                f'data-duration="{duration - offset:.6f}" data-track-index="4">'
                f'<strong>{html.escape(card["title"])}</strong>'
                + (f'<span>{subtitle}</span>' if subtitle else '') + '</aside>')
        if text:
            chunks = beat.get("captionChunks") or captions(text, caption_mode)
            caption_time = duration if caption_mode == "beat" else speech
            if index == last_caption_index:
                caption_time = max(caption_time, closing_caption_min_duration(text))
            total = sum(map(len, chunks))
            preset_settings = effective_caption_presets(episode, beat)
            preset_attributes = "".join(
                f' data-caption-{role}="{html.escape(preset_id, quote=True)}"'
                for role, preset_id in preset_settings.items() if preset_id)
            elapsed = 0
            for part, chunk in enumerate(chunks):
                duration = caption_time * len(chunk) / total
                caption_words = " ".join(
                    f'<span class="caption-word">{html.escape(word)}</span>' for word in chunk.split())
                text_clips.append(f'<div id="caption-{index}-{part}" class="clip caption {caption_mode}" data-start="{start + elapsed:.6f}" '
                                  f'data-duration="{duration:.6f}" data-track-index="1"{preset_attributes}>'
                                  f'<span class="caption-card"><span class="caption-copy">{caption_words}</span></span></div>')
                elapsed += duration
    data = {**episode, "beats": timeline, "duration": frame / 30}
    preview_aspect = episode.get("previewAspect")
    if (isinstance(preview_aspect, (int, float)) and not isinstance(preview_aspect, bool)
            and math.isfinite(preview_aspect) and preview_aspect > 0):
        composition_height = 900
        composition_width = round(composition_height * preview_aspect)
    else:
        composition_width, composition_height = 1080, 1920
    sound_clips = audio_engine.soundscape(episode, timeline, frame / 30, silent)
    audio.extend(audio_element(clip, output) for clip in sound_clips)
    audio_engine.finalize_manifest()
    for warning in audio_engine.warnings:
        print(f"Audio pipeline: {warning}", flush=True)
    save_json(output / "storyboard.json", data)
    config = {"$schema": "https://hyperframes.heygen.com/schema/hyperframes.json"}
    save_json(output / "hyperframes.json", config)
    content = json.dumps(data, ensure_ascii=True).replace("<", "\\u003c")
    preset_catalog_content = json.dumps(CAPTION_PRESET_CATALOG, ensure_ascii=True).replace("<", "\\u003c")
    (output / "index.html").write_text(
        f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>{html.escape(episode['title'])}</title>
<style>
  body {{ margin: 0; background: #141737; }}
  #root {{ width: 100%; height: 100%; overflow: hidden; position: relative; }}
  canvas {{ display: block; width: 100%; height: 100%; }}
  .caption {{ position: absolute; z-index: 2; top: 7.5%; left: 18%; width: 64%; opacity: 0;
    text-align: center; font: 400 41px/1.24 sans-serif; color: white; transform-origin: center center;
    will-change: opacity, transform, filter; }}
  #root[data-shot=phone] .caption {{ top: 3.45%; }}
  .caption-card {{ background: #111322c6; padding: 20px 24px; box-decoration-break: clone;
    -webkit-box-decoration-break: clone; border-radius: 24px; }}
  .caption.beat .caption-card {{ display: inline-block; max-width: 100%; box-sizing: border-box;
    background: #111322b8; padding: 20px 24px; border-radius: 24px; }}
  .caption-copy {{ background: none; padding: 0; }}
  .offer {{ position: absolute; z-index: 2; left: 24%; width: 52%; bottom: 15%; box-sizing: border-box;
    background: #fffcf7; border: 2px solid #e2d9cc; border-radius: 30px; padding: 24px;
    box-shadow: 0 12px 36px #25132a44; color: #25132a; text-align: center; font: 600 28px/1.1 sans-serif; }}
  #root[data-shot=mascot] .offer {{ top: 25%; bottom: auto; }}
  .offer span, .offer strong {{ display: block; }}
  .offer strong {{ font-size: 76px; margin: 5px 0 14px; }}
  .offer-button {{ padding: 12px; border-radius: 13px; background: #5633a2; color: #fff; }}
  .end-card {{ position: absolute; z-index: 3; inset: 0; display: flex; flex-direction: column;
    align-items: center; justify-content: center; gap: 28px; color: #f4f1ea; text-align: center;
    font-family: sans-serif; letter-spacing: 0.06em; }}
  .end-card strong {{ font: 800 70px/1.1 sans-serif; max-width: 92%; white-space: nowrap; }}
  .end-card span {{ font: 500 40px/1.2 sans-serif; opacity: 0.72; }}
  .caption-word {{ display: inline-block; background: none; padding: 0; white-space: pre; transform-origin: center center; }}
</style>
<script src="./vendor/gsap.min.js"></script>
</head>
<body>
<div id="root" data-composition-id="voxel" data-width="{composition_width}" data-height="{composition_height}"
     data-duration="{frame / 30:.6f}">
  <canvas id="world" data-layout-allow-overflow></canvas>
  {"".join(text_clips)}
  {"".join(offers)}
  {"".join(cards)}
  {"".join(audio)}
</div>
<script id="episode" type="application/json">{content}</script>
<script id="caption-presets" type="application/json">{preset_catalog_content}</script>
<script type="module" src="./playback.js"></script>
</body>
</html>
""", encoding="utf-8")
    print(f"{output} ({frame / 30:.2f} s)", flush=True)
    return output


def focused_review_times(output, dense_campfire_actions=True, render_rate_motion=False):
    """Sample the whole timeline and densify every animated interval."""
    storyboard = json.loads((output / "storyboard.json").read_text(encoding="utf-8"))
    beats = storyboard["beats"]
    samples = set()
    for beat in beats:
        start = beat["start"]
        duration = beat["end"] - start
        event_times = []

        def add(local_time):
            if 0.02 < local_time < duration - 0.02:
                event_times.append(start + local_time)

        def add_span(local_start, local_end, interval):
            """Sample an interval at a bounded spacing, including both poses."""
            if local_end <= local_start:
                return
            steps = max(1, math.ceil((local_end - local_start) / interval))
            for step in range(steps + 1):
                add(local_start + (local_end - local_start) * step / steps)

        def add_render_frames(local_start, local_end):
            """Check each output-frame time inside a moving span."""
            if local_end <= local_start:
                return
            absolute_start = start + local_start
            absolute_end = start + local_end
            first_frame = math.ceil(absolute_start * RENDER_FRAME_REVIEW_RATE - 1e-9)
            last_frame = math.floor(absolute_end * RENDER_FRAME_REVIEW_RATE + 1e-9)
            for frame in range(first_frame, last_frame + 1):
                add(frame / RENDER_FRAME_REVIEW_RATE - start)
            add(local_start)
            add(local_end)

        # Breathing, speech, firelight, and held props continue between the
        # larger story events. A light full-beat cadence makes those frames
        # reviewable without exporting an MP4.
        add_span(0, duration, BASELINE_REVIEW_INTERVAL)
        campfire_beat = beat.get("set", storyboard["set"]) == "campfire"
        if campfire_beat:
            # Campfire skewers stay close to both characters throughout the
            # beat, so sample their clearance more tightly than general holds.
            add_span(0, duration, MOTION_REVIEW_INTERVAL)

        # Every dialogue beat can change speaker, framing, captions, or props;
        # sample its entry even when the set and lighting stay the same.
        add(min(0.08, duration / 2))

        if beat.get("action"):
            action_at = beat.get("actionAt", 0)
            action_duration = beat.get("actionDuration", 0.95)
            action_end = min(duration, action_at + action_duration)
            add(action_at - 0.04)
            if render_rate_motion:
                add_render_frames(action_at, action_end)
            else:
                action_interval = (CAMPFIRE_ACTION_REVIEW_INTERVAL
                                   if campfire_beat and dense_campfire_actions
                                   else MOTION_REVIEW_INTERVAL)
                add_span(action_at, action_end, action_interval)
            add(action_end + 0.04)
            phases = {0.05 / action_duration, 0.5, 1 - 0.05 / action_duration,
                      1 + 0.08 / action_duration}
            phases.update(ACTION_REVIEW_PHASES.get(beat["action"], ()))
            for phase in phases:
                add(action_at + action_duration * phase)
            for point in (
                action_at + 0.05,
                action_at + action_duration * 0.5,
                action_at + action_duration - 0.05,
                action_at + action_duration + 0.08,
            ):
                add(point)

        cuts = beat.get("cuts", [])
        shot_segments = [(0.0, beat)]
        shot_segments.extend((cut["at"], cut) for cut in cuts)
        for segment_index, (segment_start, selection) in enumerate(shot_segments):
            segment_end = shot_segments[segment_index + 1][0] if segment_index + 1 < len(shot_segments) else duration
            camera_style = selection.get("camera", beat.get("camera", "static"))
            if camera_style != "static":
                if render_rate_motion:
                    add_render_frames(segment_start, segment_end)
                else:
                    add_span(segment_start, segment_end, MOTION_REVIEW_INTERVAL)

        for shot_index, (shot_start, selection) in enumerate(shot_segments):
            shot_name = selection.get("shot")
            if shot_name != "phone":
                continue
            shot_end = shot_segments[shot_index + 1][0] if shot_index + 1 < len(shot_segments) else duration
            phone_elapsed = start - beat.get("phoneStart", start) if shot_start == 0 else 0
            for item in beat["phone"]["items"]:
                if isinstance(item, dict) and "revealAfter" in item:
                    reveal = shot_start + item["revealAfter"] - phone_elapsed
                    if shot_start < reveal < shot_end:
                        add(reveal - 0.034)
                        add(min(shot_end - 0.001, reveal + 0.034))
            if phone_elapsed >= 0.85:
                continue
            phone_end = min(shot_end, shot_start + 0.85 - phone_elapsed)
            if render_rate_motion:
                add_render_frames(shot_start, phone_end)
            else:
                add_span(shot_start, phone_end, MOTION_REVIEW_INTERVAL)

        for cut in cuts:
            at = cut["at"]
            add(at - 0.04)
            add(at + 0.04)

        dissolve = beat.get("dissolve")
        if dissolve:
            seconds = dissolve["seconds"]
            if render_rate_motion:
                add_render_frames(0, min(duration, seconds))
            else:
                add_span(0, min(duration, seconds), MOTION_REVIEW_INTERVAL)
            add(seconds + 0.04)

        samples.update(round(point, 6) for point in event_times)

    total = storyboard["duration"]
    return [point for point in sorted(samples) if 0.02 < point < total - 0.02]


def format_review_times(times):
    return ",".join(f"{time:.6f}".rstrip("0").rstrip(".") for time in times)


def review_time_chunks(times, max_chars=CHECK_AT_MAX_CHARS):
    """Keep explicit --at arguments within Windows command-line limits."""
    chunks = []
    chunk = []
    size = 0
    for time in times:
        value = f"{time:.6f}".rstrip("0").rstrip(".")
        next_size = size + (1 if chunk else 0) + len(value)
        if chunk and next_size > max_chars:
            chunks.append(chunk)
            chunk = []
            size = 0
            next_size = len(value)
        chunk.append(time)
        size = next_size
    if chunk:
        chunks.append(chunk)
    return chunks


def run_quality_gate(npx, output, env):
    check_times = focused_review_times(output, render_rate_motion=True)
    if not check_times:
        subprocess.run([npx, "--yes", HF, "check"], cwd=output, env=env, check=True)
        return

    check_chunks = review_time_chunks(check_times)
    snapshot_times = focused_review_times(output, dense_campfire_actions=False)
    # Keep each still batch small enough that Chrome and the generated review
    # contact sheet do not accumulate hundreds of full-resolution frames at
    # once. The full time list often fits Windows' command line limit while
    # still making a single snapshot job too heavy to finish cleanly.
    snapshot_chunks = review_time_chunks(snapshot_times, max_chars=1200)
    print(f"Pose review: checking {len(check_times)} event times in {len(check_chunks)} bounded passes; "
          f"capturing {len(snapshot_times)} visual review stills in {len(snapshot_chunks)} bounded passes", flush=True)

    # Check every render-frame time through each moving span without
    # capturing a PNG at that same density.
    for chunk in check_chunks:
        subprocess.run([npx, "--yes", HF, "check", "--at", format_review_times(chunk)],
                       cwd=output, env=env, check=True)

    # Keep the visual audit dense around actions, but small enough to review.
    for chunk in snapshot_chunks:
        subprocess.run([npx, "--yes", HF, "snapshot", "--at", format_review_times(chunk), "--no-end"],
                       cwd=output, env=env, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["build", "preview", "check", "render"])
    parser.add_argument("episode", type=Path, help="Episode JSON or a plain-text script")
    parser.add_argument("--silent", action="store_true")
    parser.add_argument("--mascot", type=Path, help="Mascot JSON exported from Characters, for text scripts")
    parser.add_argument("--draft", action="store_true", help="Use the draft render quality")
    parser.add_argument("--voice-provider", choices=["auto", "elevenlabs", "sapi"], default="auto",
                        help="Choose ElevenLabs when a key is available, or force ElevenLabs/SAPI")
    parser.add_argument("--no-soundscape", action="store_true",
                        help="Skip generated/provided background music, ambience, and sound effects")
    args = parser.parse_args()
    try:
        output = build(args.episode.resolve(), args.silent, args.mascot,
                       args.voice_provider, args.no_soundscape)
        if args.command != "build":
            npx = "npx.cmd" if os.name == "nt" else "npx"
            env = os.environ.copy()
            if os.name == "nt":
                winget = Path(env.get("LOCALAPPDATA", "")) / "Microsoft" / "WinGet" / "Links"
                env["PATH"] = str(winget) + os.pathsep + env["PATH"]
            if args.command in {"check", "render"}:
                run_quality_gate(npx, output, env)
                if args.command == "check":
                    return
            command = [npx, "--yes", HF, args.command]
            if args.command == "render":
                renders = ROOT / "renders"
                renders.mkdir(exist_ok=True)
                command += ["-q", "draft" if args.draft else "high", "--fps", "30",
                            "-o", str(renders / (args.episode.stem + ".mp4"))]
            subprocess.run(command, cwd=output, env=env, check=True)
    except (ValueError, KeyError, TypeError, OSError, wave.Error, subprocess.CalledProcessError) as error:
        parser.exit(1, f"Voxel pipeline: {error}\n")


if __name__ == "__main__":
    main()
