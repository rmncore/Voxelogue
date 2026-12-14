"""Voxel-aware speech and soundscape generation.

This module is intentionally separate from the Stickman Reels implementation.
It turns a directed voxel episode into cached voice clips, local-first sound
effects, scene ambience, and an instrumental bed for the existing HyperFrames
build.
"""
import hashlib
import html
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen


API = "https://api.elevenlabs.io/v1"
DEFAULT_VOICES = {
    # Public ElevenLabs voices; either ID can be overridden per cast member or
    # with VOXEL_HUMAN_VOICE_ID / VOXEL_MASCOT_VOICE_ID.
    "human": "JBFqnCBsd6RMkjVDRZzb",   # George
    "mascot": "21m00Tcm4TlvDq8ikWAM",  # Rachel
}
MOOD_TAGS = {
    "happy": "happy",
    "angry": "angry",
    "sad": "sad",
    "shocked": "surprised",
    "smug": "mischievously",
    "curious": "curious",
}
DELIVERY_TAGS = {
    "whisper": "whispers",
    "whispering": "whispers",
    "shout": "shouts",
    "shouting": "shouts",
    "laugh": "laughs",
    "laughing": "laughs",
    "chuckle": "chuckles",
    "chuckling": "chuckles",
    "sigh": "sighs",
    "sighing": "sighs",
    "thoughtful": "thoughtful",
    "excited": "excited",
    "curious": "curious",
    "sarcastic": "sarcastically",
    "nervous": "nervously",
}
AMBIENCE_PROMPTS = {
    "campfire": "Quiet nighttime forest ambience around a small campfire, gentle close wood crackle and a few tiny pops, faint distant crickets, no voices, no music.",
    "desk": "Very soft late-night home office room tone, distant city hush and a faint computer fan, calm and unobtrusive, no voices, no music.",
    "cafe": "Low, distant cafe room tone with a faint cup clink and soft indistinct crowd murmur, cozy and restrained, no intelligible speech, no music.",
    "podcast": "Quiet treated podcast studio room tone, subtle HVAC air and close microphone silence, no voices, no music.",
    "office": "Soft modern office room tone with faint ventilation and distant movement, calm and unobtrusive, no intelligible speech, no music.",
    "gym": "Quiet gym room tone with distant muted equipment movement and soft ventilation, no foreground voices, no music.",
    "shop": "Small shop room tone with faint paper rustle and distant movement, calm and subtle, no intelligible speech, no music.",
    "kitchen": "Quiet kitchen room tone with a soft refrigerator hum and a few gentle utensil sounds, no voices, no music.",
    "living-room": "Calm living room tone with faint air-conditioning and distant outdoor hush, no voices, no music.",
    "bedroom": "Very quiet bedroom ambience with soft air movement and faint night-time outdoor hush, no voices, no music.",
    "store": "Small retail store tone with a soft ventilation hum, light paper rustle, and one distant door chime, no voices, no music.",
    "restaurant": "Quiet restaurant room tone with a restrained glass clink and soft ventilation, no voices, no music.",
    "office-place": "Calm shared office room tone with soft HVAC and a few distant keyboard taps, no voices, no music.",
    "bank": "Quiet bank lobby ambience with gentle HVAC, paper handling, and a distant service chime, no voices, no music.",
    "wedding-hall": "Spacious wedding hall room tone with soft air movement and faint fabric rustle, no voices, no music.",
    "garage-startup": "Garage workspace ambience with a low ventilation fan, light tool handling, and a distant machine hum, no voices, no music.",
    "classroom": "Empty classroom ambience with quiet ventilation, a distant clock tick, and faint chalk movement, no voices, no music.",
    "clinic": "Quiet clinic room tone with soft HVAC and one faint medical monitor beep in the distance, no voices, no music.",
    "car": "Inside a moving car at night on an empty forest road: steady low engine hum, soft tire rumble on asphalt, faint wind past the windows, no music, no voices.",
    "corner-cafe": "Cozy corner cafe ambience with a faint espresso steam hiss, a soft cup set-down, and distant street hush, no voices, no music.",
}
ACTION_PROMPTS = {
    "clap": ("One clean, close hand clap with a short natural room tail", 0.55, 0.32, 0.12),
    "type": ("A few light keyboard taps, close and dry, no music", 0.75, 0.28, 0.12),
    "sip": ("A subtle cup lift and small sip, close and natural, no music", 0.8, 0.28, 0.1),
    "hop": ("A small character's soft feet landing on the ground with a gentle dust shuffle, playful but quiet", 0.75, 0.3, 0.16),
    "spin": ("A quick light clothing swish as a character turns in place, no music", 0.65, 0.3, 0.12),
}
AUTO_SFX_LIBRARY_KEYS = {
    "type": "typing-burst",
    "hop": "soft-thump",
    "spin": "quick-swish",
}

# Curated semantic labels for the supplied supplied Free Motion Kit WAVs.
# A match is intentionally conservative: a related sound is not treated as a
# substitute when it would misrepresent the action (for example, a finger snap
# is not a hand clap, and a bubble pop is not a campfire crackle).
VOXEL_VIDEO_GENERATION_SFX_CATALOG = {
    "glass-ping": ("01-glass-ping.wav", ("glass ping", "crystal ping")),
    "glass-ping-low": ("02-glass-ping-low.wav", ("low glass ping", "low crystal ping")),
    "crystal-sparkle": ("03-crystal-sparkle.wav", ("crystal sparkle", "sparkling crystal")),
    "logo-chord": ("04-logo-chord.wav", ("logo chord", "brand chord", "logo reveal")),
    "kalimba-pluck": ("05-kalimba-pluck.wav", ("kalimba", "kalimba pluck", "plucked note")),
    "success-arp": ("06-success-arp.wav", ("success arp", "success sound", "achievement sound", "reward sound")),
    "notification": ("07-notification.wav", ("notification", "message alert", "app alert")),
    "air-pass": ("08-air-pass.wav", ("air pass", "airy transition", "soft air whoosh", "scene transition whoosh", "soft transition")),
    "slow-air": ("09-slow-air.wav", ("slow air", "slow airy whoosh", "gentle air pass")),
    "soft-riser": ("10-soft-riser.wav", ("soft riser", "gentle riser")),
    "long-riser": ("11-long-riser.wav", ("long riser", "long build", "rising tension")),
    "reverse-swell": ("12-reverse-swell.wav", ("reverse swell", "reversed swell")),
    "quick-swish": ("13-quick-swish.wav", ("quick swish", "quick swipe", "quick whoosh", "short transition", "whoosh transition", "soft whoosh", "spin around", "quick spin", "character spinning")),
    "low-whoosh": ("14-low-whoosh.wav", ("low whoosh", "deep whoosh", "bass whoosh")),
    "ui-tap": ("15-ui-tap.wav", ("ui tap", "button tap", "interface tap")),
    "toggle-on": ("16-toggle-on.wav", ("toggle on", "switch on")),
    "toggle-off": ("17-toggle-off.wav", ("toggle off", "switch off")),
    "key-thock": ("18-key-thock.wav", ("key thock", "single key press", "keyboard key press")),
    "typing-burst": ("19-typing-burst.wav", ("typing", "keyboard taps", "typing burst", "typing on keyboard")),
    "soft-tick": ("20-soft-tick.wav", ("soft tick", "clock tick", "single tick")),
    "counter-roll": ("21-counter-roll.wav", ("counter roll", "number roll", "counting ticker")),
    "zip-close": ("22-zip-close.wav", ("zip close", "zipper close", "zipper")),
    "bubble-pop": ("23-bubble-pop.wav", ("bubble pop", "cartoon pop", "pop bubble")),
    "ink-drop": ("24-ink-drop.wav", ("ink drop", "ink drip")),
    "bubble-cluster": ("25-bubble-cluster.wav", ("bubble cluster", "bubbles popping")),
    "soft-boop": ("26-soft-boop.wav", ("soft boop", "gentle boop")),
    "error-boop": ("27-error-boop.wav", ("error boop", "error alert")),
    "spring-twang": ("28-spring-twang.wav", ("spring twang", "spring bounce")),
    "paper-flip": ("29-paper-flip.wav", ("paper flip", "page flip", "turning a page")),
    "paper-slide": ("30-paper-slide.wav", ("paper slide", "paper rustle", "paper handling")),
    "quick-rip": ("31-quick-rip.wav", ("quick rip", "paper tear", "quick tear")),
    "card-land": ("32-card-land.wav", ("card land", "card set down")),
    "rubber-stamp": ("33-rubber-stamp.wav", ("rubber stamp", "stamp hit", "stamping")),
    "pen-stroke": ("34-pen-stroke.wav", ("pen stroke", "writing with a pen", "pen writing")),
    "finger-snap": ("35-finger-snap.wav", ("finger snap", "snapping fingers")),
    "shutter": ("36-shutter.wav", ("camera shutter", "camera snap", "photo shutter")),
    "heavy-land": ("37-heavy-land.wav", ("heavy landing", "heavy impact", "stomp", "hard landing")),
    "soft-thump": ("38-soft-thump.wav", ("soft thump", "gentle landing", "soft feet landing", "small hop landing", "footstep landing", "feet landing")),
    "wood-knock": ("39-wood-knock.wav", ("wood knock", "knocking on wood", "wooden knock")),
    "logo-hit": ("40-logo-hit.wav", ("logo hit", "brand hit", "logo impact")),
}
AMBIENCE_MARKERS = ("ambience", "ambient", "room tone", "roomtone")
SFX_AUDIO_EXTENSIONS = {".wav", ".mp3", ".m4a", ".ogg", ".flac", ".aif", ".aiff"}


class AudioPipelineError(ValueError):
    """A safe, user-actionable audio generation or conversion error."""


def _json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _sha(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
                                     separators=(",", ":")).encode("utf-8")).hexdigest()


# The only ElevenLabs key name the pipeline reads.
# ELEVENLABS_API_KEY_2 is the primary key. ELEVENLABS_API_KEY_3 is an optional
# backup that takes over when the primary account runs out of credits.
API_KEY_NAMES = ("ELEVENLABS_API_KEY_2", "ELEVENLABS_API_KEY_3")
QUOTA_MARKERS = ("quota_exceeded", "quota exceeded", "insufficient credits",
                 "credits remaining", "exceeds your quota")


def _read_env(path):
    """Read only the supported API-key names without exposing their values."""
    try:
        lines = path.read_text(encoding="utf-8-sig").splitlines()
    except OSError:
        return {}
    found = {}
    for line in lines:
        match = re.match(r"^\s*(ELEVENLABS_API_KEY_[23])\s*=\s*(.*?)\s*$", line)
        if not match:
            continue
        value = match.group(2)
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
            value = value[1:-1]
        if value and not value.startswith("#"):
            found[match.group(1)] = value
    return found


def _windows_user_key(name):
    """Read a saved Windows user or system environment key that the running
    process predates."""
    if os.name != "nt":
        return None
    try:
        import winreg
    except ImportError:
        return None
    stores = ((winreg.HKEY_CURRENT_USER, "Environment"),
              (winreg.HKEY_LOCAL_MACHINE,
               r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"))
    for hive, path in stores:
        try:
            with winreg.OpenKey(hive, path) as environment:
                value, _ = winreg.QueryValueEx(environment, name)
        except OSError:
            continue
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


def _find_key_named(name, directories):
    value = os.environ.get(name, "").strip()
    if value:
        return value
    # Windows user variables are saved outside the process environment. Codex
    # can keep running after a key is added, so check that private store too.
    value = _windows_user_key(name)
    if value:
        return value
    for directory in directories:
        values = _read_env(directory / ".env")
        if values.get(name):
            return values[name]
    return None


def _find_keys(source, root):
    """Return the configured keys in priority order, without duplicates."""
    directories = []
    for start in (source.parent, root):
        for directory in (start, *start.parents):
            if directory not in directories:
                directories.append(directory)
    keys = []
    for name in API_KEY_NAMES:
        value = _find_key_named(name, directories)
        if value and value not in keys:
            keys.append(value)
    return keys


def _find_key(source, root):
    keys = _find_keys(source, root)
    return keys[0] if keys else None


def _within(value, low, high, label):
    if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high:
        raise AudioPipelineError(f"{label} must be between {low} and {high}")
    return float(value)


def _tag_name(value):
    raw = str(value).strip().strip("[]").lower()
    if raw in DELIVERY_TAGS:
        raw = DELIVERY_TAGS[raw]
    elif raw in MOOD_TAGS:
        raw = MOOD_TAGS[raw]
    if not re.fullmatch(r"[a-z][a-z0-9 _-]{0,31}", raw):
        return None
    return raw


def _line_tags(beat):
    tags = []
    # Facial mood belongs to the directed actor, who may be listening rather
    # than speaking. Only use it as vocal direction for the actual speaker.
    mood = beat.get("mood") if beat.get("actor", beat.get("speaker")) == beat.get("speaker") else None
    if isinstance(mood, str) and mood.lower() in MOOD_TAGS:
        tags.append(MOOD_TAGS[mood.lower()])
    for field in ("delivery", "voiceTags"):
        delivery = beat.get(field, [])
        values = [delivery] if isinstance(delivery, str) else delivery if isinstance(delivery, list) else []
        for value in values:
            tag = _tag_name(value)
            if tag and tag not in tags:
                tags.append(tag)
    return tags[:3]


def _scene_runs(timeline, default_set):
    runs = []
    for beat in timeline:
        scene = beat.get("set", default_set)
        if runs and runs[-1]["set"] == scene and abs(runs[-1]["end"] - beat["start"]) < 1e-6:
            runs[-1]["end"] = beat["end"]
        else:
            runs.append({"set": scene, "start": beat["start"], "end": beat["end"]})
    return runs


def _auto_sfx(episode, timeline):
    cues = []
    previous_set = None
    for index, beat in enumerate(timeline):
        scene = beat.get("set", episode["set"])
        if previous_set is not None and scene != previous_set:
            cues.append({"beat": index + 1, "offset": 0,
                         "prompt": "A short soft airy cinematic transition whoosh between two animated voxel scenes, no music",
                         "duration": 0.55, "volume": 0.2,
                         "libraryKey": "quick-swish"})
        action = beat.get("action")
        if action in ACTION_PROMPTS:
            prompt, duration, influence, volume = ACTION_PROMPTS[action]
            offset = beat.get("actionAt", 0)
            if action == "hop":
                offset += beat.get("actionDuration", 0.95) * 0.75
            cue = {"beat": index + 1, "offset": offset, "prompt": prompt,
                   "duration": duration, "promptInfluence": influence, "volume": volume}
            if AUTO_SFX_LIBRARY_KEYS.get(action):
                cue["libraryKey"] = AUTO_SFX_LIBRARY_KEYS[action]
            cues.append(cue)
        previous_set = scene
    return cues


class AudioEngine:
    def __init__(self, root, source, output, voice_provider="auto", no_soundscape=False):
        self.root = Path(root)
        self.source = Path(source)
        self.output = Path(output)
        self.media = self.output / "audio"
        self.cache = self.output.parent / ".audio-cache"
        self.voice_provider_request = voice_provider
        self.no_soundscape = no_soundscape
        self.api_keys = _find_keys(self.source, self.root)
        self.api_key = self.api_keys[0] if self.api_keys else None
        self.sfx_library = self.root / "assets" / "sfx"
        self.voice_provider = None
        self.voices_cache = None
        self.last_request_id = None
        self.warnings = []
        self.manifest = {"voices": [], "music": None, "ambience": [], "sfx": [], "warnings": []}

    def _request(self, method, url, payload=None, timeout=180, binary=False):
        while True:
            try:
                return self._request_once(method, url, payload, timeout, binary)
            except AudioPipelineError as error:
                message = str(error).lower()
                if not any(marker in message for marker in QUOTA_MARKERS):
                    raise
                index = self.api_keys.index(self.api_key) if self.api_key in self.api_keys else -1
                if index + 1 >= len(self.api_keys):
                    raise
                # Out of credits on this account: continue on the backup key.
                self.api_key = self.api_keys[index + 1]
                self.voices_cache = None
                self.warnings.append("The primary ElevenLabs key ran out of credits; switched to the backup key (ELEVENLABS_API_KEY_3).")
                print("Audio pipeline: primary ElevenLabs key is out of credits; using the backup key", flush=True)

    def _request_once(self, method, url, payload=None, timeout=180, binary=False):
        body = None if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers = {"xi-api-key": self.api_key}
        if body is not None:
            headers["Content-Type"] = "application/json"
        request = Request(url, data=body, headers=headers, method=method)
        try:
            with urlopen(request, timeout=timeout) as response:
                result = response.read()
                self.last_request_id = response.headers.get("request-id")
        except HTTPError as error:
            body_text = error.read(1600).decode("utf-8", errors="replace")
            try:
                details = json.loads(body_text)
                body_text = str(details.get("detail", details.get("message", details)))
                if isinstance(details.get("detail"), dict):
                    body_text = str(details["detail"].get("message", details["detail"]))
            except (ValueError, AttributeError):
                pass
            for key in self.api_keys:
                body_text = body_text.replace(key, "[redacted]")
            body_text = re.sub(r"\s+", " ", body_text).strip()[:360]
            raise AudioPipelineError(f"ElevenLabs returned HTTP {error.code}: {body_text or error.reason}") from None
        except (URLError, TimeoutError, OSError) as error:
            reason = getattr(error, "reason", None) or error.__class__.__name__
            raise AudioPipelineError(f"Could not reach ElevenLabs ({reason})") from None
        if binary:
            return result
        try:
            return json.loads(result.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            raise AudioPipelineError("ElevenLabs returned an unreadable JSON response") from None

    def _select_provider(self, episode):
        requested = self.voice_provider_request
        soundscape = episode.get("soundscape", {})
        configured = soundscape.get("voice", {}) if isinstance(soundscape, dict) else {}
        configured = configured.get("provider", "auto") if isinstance(configured, dict) else "auto"
        provider = requested if requested != "auto" else configured
        if provider not in {"auto", "elevenlabs", "sapi"}:
            raise AudioPipelineError("soundscape.voice.provider must be auto, elevenlabs, or sapi")
        if provider == "auto":
            provider = "elevenlabs" if self.api_key else "sapi"
        if provider == "elevenlabs" and not self.api_key:
            raise AudioPipelineError("ElevenLabs voice generation needs ELEVENLABS_API_KEY_2 in the process environment, saved Windows user/system environment, or a nearby .env file")
        self.voice_provider = provider
        return provider

    def _voice_id(self, spec, role):
        candidate = spec.get("voiceId", spec.get("voice_id"))
        if candidate is None:
            legacy = spec.get("voice", "")
            if isinstance(legacy, str) and not legacy.lower().startswith("microsoft "):
                candidate = legacy.strip()
        env_names = (f"VOXEL_{role.upper()}_VOICE_ID", f"ELEVENLABS_{role.upper()}_VOICE_ID")
        if not candidate:
            candidate = next((os.environ.get(name, "").strip() for name in env_names
                              if os.environ.get(name, "").strip()), "")
        if not candidate:
            candidate = DEFAULT_VOICES.get(role, DEFAULT_VOICES["human"])
        candidate = str(candidate).strip()
        if re.fullmatch(r"[A-Za-z0-9_-]{20}", candidate):
            return candidate
        if self.voices_cache is None:
            self.voices_cache = self._request("GET", f"{API}/voices?{urlencode({'include_total_count': 'false'})}")
        voices = self.voices_cache.get("voices", [])
        exact = [voice for voice in voices if str(voice.get("name", "")).casefold() == candidate.casefold()]
        if not exact:
            raise AudioPipelineError(f"ElevenLabs voice {candidate!r} was not found; use a voice ID or an exact account voice name")
        return exact[0]["voice_id"]

    def _voice_settings(self, episode, spec):
        soundscape = episode.get("soundscape", {})
        config = soundscape.get("voice", {}) if isinstance(soundscape, dict) else {}
        defaults = config.get("settings", {}) if isinstance(config, dict) else {}
        selected = dict(defaults) if isinstance(defaults, dict) else {}
        per_voice = spec.get("voiceSettings", spec.get("voice_settings", {}))
        if isinstance(per_voice, dict):
            selected.update(per_voice)
        settings = {
            "stability": _within(selected.get("stability", 0.38), 0, 1, "voice stability"),
            "similarity_boost": _within(selected.get("similarity_boost", 0.78), 0, 1, "voice similarity_boost"),
        }
        return settings

    @staticmethod
    def _convert_to_wav(source, target):
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise AudioPipelineError("FFmpeg is required to normalize ElevenLabs speech; install FFmpeg and add it to PATH")
        result = subprocess.run(
            [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", str(source),
             "-ac", "1", "-ar", "44100", "-c:a", "pcm_s16le", str(target)],
            capture_output=True, text=True,
        )
        if result.returncode or not target.exists() or target.stat().st_size == 0:
            detail = (result.stderr or "conversion produced no WAV").strip().splitlines()[-1][:240]
            raise AudioPipelineError(f"Could not normalize ElevenLabs speech: {detail}")

    def _synthesize_line(self, text, voice_id, model, settings, seed, previous_text, next_text,
                         target, previous_request_ids=None):
        cache_key = _sha({"text": text, "voice_id": voice_id, "model_id": model,
                          "voice_settings": settings, "seed": seed,
                          "previous_text": previous_text, "next_text": next_text})
        cached_wav = self.cache / "voice" / f"{cache_key}.wav"
        cached_meta = self.cache / "voice" / f"{cache_key}.json"
        cached_wav.parent.mkdir(parents=True, exist_ok=True)
        was_cached = cached_wav.is_file() and cached_meta.is_file()
        request_id = None
        if not was_cached:
            query = urlencode({"output_format": "mp3_44100_128"})
            url = f"{API}/text-to-speech/{quote(voice_id, safe='')}?{query}"
            payload = {"text": text, "model_id": model, "voice_settings": settings, "seed": seed}
            if previous_request_ids:
                # Stitch only IDs created during this build; API request IDs
                # expire, so they are intentionally not persisted in cache.
                payload["previous_request_ids"] = previous_request_ids[-3:]
            elif previous_text:
                payload["previous_text"] = previous_text
            if next_text:
                payload["next_text"] = next_text
            audio_bytes = self._request("POST", url, payload, timeout=180, binary=True)
            request_id = self.last_request_id
            if not audio_bytes:
                raise AudioPipelineError("ElevenLabs returned an empty speech clip")
            with tempfile.TemporaryDirectory(dir=cached_wav.parent) as temporary:
                stage = Path(temporary)
                mp3 = stage / "line.mp3"
                wav = stage / "line.wav"
                mp3.write_bytes(audio_bytes)
                self._convert_to_wav(mp3, wav)
                shutil.copyfile(wav, cached_wav)
                _json(cached_meta, {"provider": "elevenlabs", "model_id": model,
                                    "voice_id": voice_id, "seed": seed})
        shutil.copyfile(cached_wav, target)
        return {"provider": "elevenlabs", "model": model, "voiceId": voice_id,
                "cached": was_cached, "requestId": request_id}

    def _elevenlabs_files(self, episode, source):
        files, metadata = {}, []
        beats = episode["beats"]
        soundscape = episode.get("soundscape", {})
        voice_config = soundscape.get("voice", {}) if isinstance(soundscape, dict) else {}
        model = voice_config.get("model", "eleven_v4") if isinstance(voice_config, dict) else "eleven_v4"
        previous_by_speaker, request_ids_by_speaker = {}, {}
        for index, beat in enumerate(beats):
            text = beat.get("text", "").strip()
            if not text:
                continue
            target = self.media / f"line-{index + 1:03}.wav"
            target.parent.mkdir(parents=True, exist_ok=True)
            if beat.get("audio"):
                supplied = (source.parent / beat["audio"]).resolve()
                if not supplied.is_file():
                    raise AudioPipelineError(f"Beat {index + 1}: supplied audio file was not found: {supplied}")
                shutil.copyfile(supplied, target)
                files[index] = target
                metadata.append({"beat": index + 1, "provider": "file", "path": beat["audio"]})
                previous_by_speaker[beat["speaker"]] = text
                request_ids_by_speaker[beat["speaker"]] = []
                continue
            speaker = beat["speaker"]
            spec = episode["cast"][speaker]
            role = spec.get("rig", "human")
            voice_id = self._voice_id(spec, role)
            tags = _line_tags(beat)
            spoken_text = (" ".join(f"[{tag}]" for tag in tags) + " " if tags else "") + text
            next_text = next((future.get("text", "").strip() for future in beats[index + 1:]
                              if future.get("speaker") == speaker and future.get("text", "").strip()), "")
            previous_text = previous_by_speaker.get(speaker, "")
            seed = (episode.get("seed", 0) + index) % 4294967296
            settings = self._voice_settings(episode, spec)
            info = self._synthesize_line(spoken_text, voice_id, model, settings, seed,
                                         previous_text, next_text, target,
                                         request_ids_by_speaker.get(speaker, []))
            files[index] = target
            request_id = info.pop("requestId", None)
            if request_id:
                request_ids_by_speaker.setdefault(speaker, []).append(request_id)
            else:
                # A cached line has no fresh request ID. Continue its voice
                # using text context instead of chaining across a stale ID.
                request_ids_by_speaker[speaker] = []
            metadata.append({"beat": index + 1, "speaker": speaker, **info, "tags": tags})
            previous_by_speaker[speaker] = text
        return files, metadata

    def _sapi_files(self, episode, source):
        files, pending = {}, {}
        cache = self.output.parent / ".voice-cache"
        cache.mkdir(parents=True, exist_ok=True)
        for index, beat in enumerate(episode["beats"]):
            if not beat.get("text", "").strip():
                continue
            target = self.media / f"line-{index + 1:03}.wav"
            target.parent.mkdir(parents=True, exist_ok=True)
            if beat.get("audio"):
                supplied = (source.parent / beat["audio"]).resolve()
                if not supplied.is_file():
                    raise AudioPipelineError(f"Beat {index + 1}: supplied audio file was not found: {supplied}")
                shutil.copyfile(supplied, target)
                files[index] = target
                continue
            spec = episode["cast"][beat["speaker"]]
            job = {"text": beat["text"], "voice": spec.get("voice", ""), "rate": spec.get("rate", 0)}
            digest = _sha(job)
            files[index] = target
            pending.setdefault(digest, (job, []))[1].append(target)
        jobs = [{**job, "file": f"{digest}.wav"} for digest, (job, _) in pending.items()
                if not (cache / f"{digest}.wav").is_file()]
        if jobs:
            if os.name != "nt":
                raise AudioPipelineError("Windows SAPI is unavailable; use ElevenLabs, supplied PCM WAV files, or --silent")
            script = self.root / "speak.ps1"
            if not script.is_file():
                raise AudioPipelineError("Windows SAPI helper speak.ps1 is missing")
            with tempfile.TemporaryDirectory(dir=cache) as temporary:
                stage = Path(temporary)
                _json(stage / "jobs.json", jobs)
                result = subprocess.run(["powershell.exe", "-NoProfile", "-File", str(script),
                                         str(stage / "jobs.json"), str(stage)],
                                        capture_output=True, text=True)
                if result.returncode:
                    message = (result.stderr or result.stdout or "SAPI speech generation failed").strip()
                    raise AudioPipelineError(message[-600:])
                for job in jobs:
                    generated = stage / job["file"]
                    if not generated.is_file():
                        raise AudioPipelineError("Windows SAPI did not produce a requested WAV clip")
                    generated.replace(cache / job["file"])
        for digest, (_, targets) in pending.items():
            for target in targets:
                shutil.copyfile(cache / f"{digest}.wav", target)
        return files

    def voice_files(self, episode, source, silent=False):
        self.media.mkdir(parents=True, exist_ok=True)
        if silent:
            self.voice_provider = "silent"
            self.manifest["voiceProvider"] = "silent"
            return {}
        provider = self._select_provider(episode)
        if provider == "elevenlabs":
            files, metadata = self._elevenlabs_files(episode, source)
        else:
            files = self._sapi_files(episode, source)
            metadata = [{"beat": index + 1, "provider": "file" if episode["beats"][index].get("audio") else "sapi",
                         "speaker": episode["beats"][index].get("speaker")}
                        for index in files]
        self.manifest["voiceProvider"] = provider
        self.manifest["voices"] = metadata
        return files

    @staticmethod
    def timing_voice_files(episode, source):
        """Resolve supplied clips for timing and speech energy in silent builds.

        The caller reads these WAVs only to preserve beat timing and acting
        energy. They are never copied into the build or attached to the film.
        """
        files = {}
        for index, beat in enumerate(episode["beats"]):
            if not beat.get("text", "").strip() or not beat.get("audio"):
                continue
            supplied = (source.parent / beat["audio"]).resolve()
            if not supplied.is_file():
                raise AudioPipelineError(f"Beat {index + 1}: supplied audio file was not found: {supplied}")
            files[index] = supplied
        return files

    def _music_prompt(self, episode, timeline):
        scenes = []
        for beat in timeline:
            scene = beat.get("set", episode["set"])
            if not scenes or scenes[-1] != scene:
                scenes.append(scene)
        moods = sorted({beat["mood"] for beat in timeline if beat.get("mood")})
        mood_text = ", ".join(moods) if moods else "natural, understated, suited to the dialogue"
        scene_text = ", ".join(scenes)
        title = str(episode.get("title", "voxel story"))[:100]
        return (f"Create a cohesive instrumental underscore for a short portrait-format voxel character story titled {title!r}. "
                f"Mood: {mood_text}. Story locations: {scene_text}. Use a light marimba or plucked texture, warm soft bass, and subtle pads; "
                "keep the arrangement sparse, low energy, and unobtrusive under spoken dialogue. No vocals, no lyrics, no sound effects, no dramatic hits.")

    def _cached_music(self, prompt, duration, model):
        millis = max(3000, min(600000, int(math.ceil(duration) * 1000)))
        key = _sha({"kind": "music", "prompt": prompt, "music_length_ms": millis,
                    "model_id": model, "force_instrumental": True})
        cached = self.cache / "music" / f"{key}.mp3"
        cached.parent.mkdir(parents=True, exist_ok=True)
        if not cached.is_file() or cached.stat().st_size == 0:
            url = f"{API}/music?{urlencode({'output_format': 'auto'})}"
            result = self._request("POST", url, {"prompt": prompt, "music_length_ms": millis,
                                                  "model_id": model, "force_instrumental": True},
                                   timeout=300, binary=True)
            if not result:
                raise AudioPipelineError("ElevenLabs returned an empty music track")
            cached.write_bytes(result)
        return cached, millis / 1000

    def _cached_sfx(self, prompt, duration, loop=False, influence=0.45):
        duration = _within(duration, 0.5, 30, "sound effect duration")
        influence = _within(influence, 0, 1, "sound effect promptInfluence")
        # SFX v3 supports both one-shot effects and seamless looping.
        model = "eleven_text_to_sound_v3"
        key = _sha({"kind": "sfx", "prompt": prompt, "duration": round(duration, 2),
                    "loop": loop, "prompt_influence": influence, "model_id": model})
        cached = self.cache / "sfx" / f"{key}.mp3"
        cached.parent.mkdir(parents=True, exist_ok=True)
        if not cached.is_file() or cached.stat().st_size == 0:
            url = f"{API}/sound-generation?{urlencode({'output_format': 'mp3_44100_128'})}"
            result = self._request("POST", url, {"text": prompt, "model_id": model,
                                                  "duration_seconds": duration, "loop": loop,
                                                  "prompt_influence": influence}, timeout=180, binary=True)
            if not result:
                raise AudioPipelineError("ElevenLabs returned an empty sound effect")
            cached.write_bytes(result)
        return cached

    def _loop_ambience(self, source, target, duration):
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise AudioPipelineError("FFmpeg is required to extend a loopable ambience bed; install FFmpeg and add it to PATH")
        fade = min(0.7, max(0.08, duration * 0.12))
        filters = f"afade=t=in:st=0:d={fade:.3f},afade=t=out:st={max(0, duration - fade):.3f}:d={fade:.3f}"
        result = subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
                                 "-stream_loop", "-1", "-i", str(source), "-t", f"{duration:.6f}",
                                 "-af", filters, "-c:a", "libmp3lame", "-q:a", "5", str(target)],
                                capture_output=True, text=True)
        if result.returncode or not target.is_file() or target.stat().st_size == 0:
            detail = (result.stderr or "loop rendering produced no audio").strip().splitlines()[-1][:240]
            raise AudioPipelineError(f"Could not prepare looped scene ambience: {detail}")

    def _copy_asset(self, path, filename):
        source = Path(path)
        if not source.is_absolute():
            source = self.source.parent / source
        source = source.resolve()
        if not source.is_file():
            raise AudioPipelineError(f"Audio asset was not found: {source}")
        target = self.media / filename
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
        return target

    @staticmethod
    def _normalize_sfx_text(value):
        return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9]+", " ", str(value).lower())).strip()

    def _find_local_sfx(self, prompt, library_key=None):
        """Find a suitable named asset in assets/sfx without fuzzy guessing."""
        if isinstance(library_key, str) and library_key in VOXEL_VIDEO_GENERATION_SFX_CATALOG:
            filename, _ = VOXEL_VIDEO_GENERATION_SFX_CATALOG[library_key]
            candidate = self.sfx_library / filename
            if candidate.is_file():
                return candidate, library_key
        normalized = f" {self._normalize_sfx_text(prompt)} "
        matches = []
        for key, (filename, aliases) in VOXEL_VIDEO_GENERATION_SFX_CATALOG.items():
            candidate = self.sfx_library / filename
            if not candidate.is_file():
                continue
            for alias in aliases:
                phrase = f" {self._normalize_sfx_text(alias)} "
                if phrase.strip() and phrase in normalized:
                    matches.append((len(phrase), key, candidate))
        # Also accept a newly added asset when its filename itself names the
        # requested sound, without requiring a code change for every new WAV.
        if self.sfx_library.is_dir():
            catalog_files = {filename.lower() for filename, _ in VOXEL_VIDEO_GENERATION_SFX_CATALOG.values()}
            try:
                for candidate in self.sfx_library.rglob("*"):
                    if (not candidate.is_file() or candidate.suffix.lower() not in SFX_AUDIO_EXTENSIONS
                            or candidate.name.lower() in catalog_files):
                        continue
                    relative = candidate.relative_to(self.sfx_library)
                    if any(marker in self._normalize_sfx_text(relative.parent.as_posix())
                           for marker in AMBIENCE_MARKERS):
                        continue
                    stem = re.sub(r"^\d+\s*", "", candidate.stem)
                    phrase = f" {self._normalize_sfx_text(stem)} "
                    if phrase.strip() and phrase in normalized:
                        key = re.sub(r"[^a-z0-9]+", "-", self._normalize_sfx_text(stem)).strip("-")
                        matches.append((len(phrase), key, candidate))
            except OSError:
                pass
        if not matches:
            return None
        _, key, candidate = max(matches, key=lambda item: (item[0], item[1]))
        return candidate, key

    def _find_local_ambience(self, scene):
        """Accept only assets explicitly named as ambience/room tone for a set."""
        if not self.sfx_library.is_dir():
            return None
        scene_aliases = {
            "living-room": ("living room", "living-room", "livingroom"),
            "office-place": ("office", "shared office"),
            "garage-startup": ("garage", "workshop"),
            "wedding-hall": ("wedding hall", "wedding"),
            "corner-cafe": ("corner cafe", "cafe", "coffee shop"),
        }
        scene_terms = scene_aliases.get(scene, (scene.replace("-", " "),))
        candidates = []
        try:
            files = self.sfx_library.rglob("*")
            for path in files:
                if not path.is_file() or path.suffix.lower() not in SFX_AUDIO_EXTENSIONS:
                    continue
                relative = self._normalize_sfx_text(path.relative_to(self.sfx_library).with_suffix("").as_posix())
                if not any(marker in relative for marker in AMBIENCE_MARKERS):
                    continue
                scene_match = any(self._normalize_sfx_text(term) in relative for term in scene_terms)
                generic = any(marker in relative for marker in ("general", "neutral", "generic"))
                if scene_match or generic:
                    candidates.append((0 if scene_match else 1, path))
        except OSError:
            return None
        if not candidates:
            return None
        candidates.sort(key=lambda item: (item[0], item[1].as_posix().lower()))
        return candidates[0][1]

    def soundscape(self, episode, timeline, duration, silent=False):
        if silent or self.no_soundscape:
            self.manifest["soundscape"] = "disabled"
            return []
        config = episode.get("soundscape", {})
        if not isinstance(config, dict):
            raise AudioPipelineError("soundscape must be an object")
        if config.get("enabled", True) is False:
            self.manifest["soundscape"] = "disabled"
            return []
        clips = []
        if not self.api_key and self.voice_provider != "elevenlabs":
            self.warnings.append("No ElevenLabs API key was found; voices use Windows SAPI, and generated music or unmatched sound effects are unavailable. assets/sfx library assets and supplied soundscape files are still used.")

        music_config = config.get("music", {})
        if music_config is not False and not (isinstance(music_config, dict) and music_config.get("enabled") is False):
            if isinstance(music_config, str):
                music_config = {"file": music_config}
            if not isinstance(music_config, dict):
                raise AudioPipelineError("soundscape.music must be an object, a file path, or false")
            volume = _within(music_config.get("volume", 0.12), 0, 1, "music volume")
            if music_config.get("provider") == "none":
                music_config = False
            elif music_config.get("file"):
                bed = self._copy_asset(music_config["file"], "music-bed" + Path(music_config["file"]).suffix.lower())
                music_model, music_source = "provided", "file"
            else:
                prompt = music_config.get("prompt") or self._music_prompt(episode, timeline)
                if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 4100:
                    raise AudioPipelineError("soundscape.music.prompt must contain 1–4100 characters")
                music_model = music_config.get("model", "music_v2_5")
                if not self.api_key:
                    music_config = False
                else:
                    try:
                        bed_cache, _ = self._cached_music(prompt.strip(), duration, music_model)
                        bed = self.media / "music-bed.mp3"
                        shutil.copyfile(bed_cache, bed)
                        music_source = "elevenlabs"
                    except AudioPipelineError as error:
                        self.warnings.append(f"Music generation was skipped: {error}")
                        music_config = False
            if music_config is not False:
                duck_ratio = _within(music_config.get("duckRatio", 0.42), 0, 1, "music duckRatio")
                automation = self._music_automation(timeline, volume, duck_ratio, duration)
                clips.append({"id": "music-bed", "path": bed, "kind": "music", "start": 0,
                              "duration": duration, "volume": volume, "track": 3,
                              "automation": automation})
                self.manifest["music"] = {"provider": music_source, "model": music_model,
                                           "path": str(bed.relative_to(self.output)), "volume": volume,
                                           "prompt": music_config.get("prompt", "auto scene-aware instrumental")}

        ambience_config = config.get("ambience", "auto")
        if ambience_config is not False and not (isinstance(ambience_config, dict) and ambience_config.get("enabled") is False):
            runs = _scene_runs(timeline, episode["set"])
            overrides = ambience_config if isinstance(ambience_config, list) else []
            default_volume = 0.10
            for run_index, run in enumerate(runs):
                override = next((item for item in overrides if isinstance(item, dict)
                                 and item.get("set") == run["set"]), {})
                if not isinstance(ambience_config, list):
                    override = ambience_config if isinstance(ambience_config, dict) else {}
                    if override.get("enabled") is False:
                        continue
                volume = _within(override.get("volume", default_volume), 0, 1, "ambience volume")
                run_duration = max(0, run["end"] - run["start"])
                if run_duration < 0.12:
                    continue
                if override.get("file"):
                    source = self._copy_asset(override["file"], f"ambience-source-{run_index:03}{Path(override['file']).suffix.lower()}")
                    provider = "file"
                else:
                    prompt = override.get("prompt") or AMBIENCE_PROMPTS.get(run["set"])
                    local_ambience = self._find_local_ambience(run["set"])
                    if local_ambience:
                        source = local_ambience
                        provider = "voxel_video_generation_library"
                    else:
                        if not prompt:
                            continue
                        if not self.api_key:
                            self.warnings.append(f"{run['set'].title()} ambience was skipped: no suitable local ambience asset was found in assets/sfx and no ElevenLabs API key is available.")
                            continue
                        try:
                            loop_source = self._cached_sfx(prompt, 8, loop=True,
                                                           influence=override.get("promptInfluence", 0.42))
                        except AudioPipelineError as error:
                            self.warnings.append(f"{run['set'].title()} ambience generation was skipped: {error}")
                            continue
                        source = loop_source
                        provider = "elevenlabs"
                ambient = self.media / f"ambience-{run_index + 1:03}.mp3"
                self._loop_ambience(source, ambient, run_duration)
                clips.append({"id": f"ambience-{run_index + 1:03}", "path": ambient,
                              "kind": "ambience", "start": run["start"], "duration": run_duration,
                              "volume": volume, "track": 10 + run_index})
                ambience_record = {"set": run["set"], "provider": provider,
                                   "path": str(ambient.relative_to(self.output)),
                                   "start": run["start"], "duration": run_duration,
                                   "volume": volume}
                if provider == "voxel_video_generation_library":
                    ambience_record["sourceAsset"] = source.resolve().relative_to(self.root.resolve()).as_posix()
                self.manifest["ambience"].append(ambience_record)

        if "sfx" in config:
            sfx_config = config["sfx"]
            cues = [] if sfx_config is False else sfx_config
        else:
            cues = _auto_sfx(episode, timeline)
        if not isinstance(cues, list):
            raise AudioPipelineError("soundscape.sfx must be a list or false")
        additional_cues = config.get("additionalSfx", [])
        if additional_cues is False:
            additional_cues = []
        if not isinstance(additional_cues, list):
            raise AudioPipelineError("soundscape.additionalSfx must be a list or false")
        cues = [*cues, *additional_cues]
        for cue_index, cue in enumerate(cues):
            if isinstance(cue, str):
                cue = {"prompt": cue}
            if not isinstance(cue, dict):
                raise AudioPipelineError(f"soundscape.sfx item {cue_index + 1} must be an object")
            start = cue.get("at", 0)
            if "beat" in cue:
                beat_number = cue["beat"]
                if type(beat_number) is not int or not 1 <= beat_number <= len(timeline):
                    raise AudioPipelineError(f"soundscape.sfx item {cue_index + 1}: beat must be a 1-based timeline index")
                start = timeline[beat_number - 1]["start"] + _within(cue.get("offset", 0), 0, 30, "SFX offset")
            start = _within(start, 0, max(0, duration), "SFX start")
            volume = _within(cue.get("volume", 0.25), 0, 1, "SFX volume")
            if cue.get("file"):
                source = self._copy_asset(cue["file"], f"sfx-source-{cue_index + 1:03}{Path(cue['file']).suffix.lower()}")
                provider = "file"
                library_match = None
                source_asset = None
            else:
                prompt = cue.get("prompt")
                if not isinstance(prompt, str) or not prompt.strip():
                    raise AudioPipelineError(f"soundscape.sfx item {cue_index + 1}: supply prompt or file")
                sfx_duration = _within(cue.get("duration", 1.0), 0.5, 30, "SFX duration")
                match = self._find_local_sfx(prompt.strip(), cue.get("libraryKey"))
                if match:
                    source, library_match = match
                    provider = "voxel_video_generation_library"
                    source_asset = source.resolve().relative_to(self.root.resolve()).as_posix()
                else:
                    library_match = None
                    source_asset = None
                    if not self.api_key:
                        self.warnings.append(f"SFX {cue_index + 1} was skipped: no suitable asset matched in assets/sfx and no ElevenLabs API key is available.")
                        continue
                    try:
                        source = self._cached_sfx(prompt.strip(), sfx_duration,
                                                  loop=cue.get("loop", False),
                                                  influence=cue.get("promptInfluence", 0.45))
                    except AudioPipelineError as error:
                        self.warnings.append(f"SFX {cue_index + 1} was skipped: {error}")
                        continue
                    provider = "elevenlabs"
            target = self.media / f"sfx-{cue_index + 1:03}{source.suffix.lower()}"
            shutil.copyfile(source, target)
            clip = {"id": f"sfx-{cue_index + 1:03}", "path": target,
                    "kind": "sfx", "start": start, "volume": volume,
                    "track": 100 + cue_index}
            if cue.get("duration"):
                clip["duration"] = min(float(cue["duration"]), max(0.05, duration - start))
            clips.append(clip)
            sfx_record = {"provider": provider, "path": str(target.relative_to(self.output)),
                          "start": start, "volume": volume,
                          "prompt": cue.get("prompt", "provided file")}
            if source_asset:
                sfx_record["sourceAsset"] = source_asset
            if library_match:
                sfx_record["libraryMatch"] = library_match
            self.manifest["sfx"].append(sfx_record)
        self.manifest["soundscape"] = "generated" if clips else "none"
        self.manifest["warnings"] = list(self.warnings)
        return clips

    @staticmethod
    def _music_automation(timeline, volume, duck_ratio, duration):
        intervals = []
        for beat in timeline:
            speech = max(0.0, float(beat.get("speech", 0)))
            if speech > 0.02:
                intervals.append((max(0, beat["start"]), min(duration, beat["start"] + speech + 0.06)))
        merged = []
        for start, end in sorted(intervals):
            if merged and start - merged[-1][1] < 0.55:
                merged[-1] = (merged[-1][0], max(merged[-1][1], end))
            else:
                merged.append((start, end))
        if not merged:
            fade = min(0.8, max(0.05, duration * 0.08))
            points = {0.0: volume * 0.3, round(min(0.8, duration), 3): volume,
                      round(max(0, duration - fade), 3): volume, round(duration, 3): 0.0}
            return {"version": 1, "lanes": [{"target": "volume", "points": [
                {"t": at, "v": round(value, 5)} for at, value in sorted(points.items())
            ]}]}
        points = {0.0: volume * (duck_ratio if merged[0][0] <= 0.12 else 0.3)}
        for index, (start, end) in enumerate(merged):
            before = max(0, start - 0.12)
            duck = volume * duck_ratio
            points[round(before, 3)] = volume if start > 0.12 else duck
            points[round(start, 3)] = duck
            points[round(end, 3)] = duck
            if index < len(merged) - 1 or duration - end > 0.55:
                after = min(duration, end + 0.24)
                points[round(after, 3)] = volume
        fade = min(0.8, max(0.05, duration * 0.08))
        fade_start = max(merged[-1][1], duration - fade)
        fade_at = round(min(duration, fade_start), 3)
        points[fade_at] = points.get(fade_at, volume)
        points[round(duration, 3)] = 0.0
        ordered = sorted(points.items())
        compact = []
        for at, value in ordered:
            if compact and at <= compact[-1]["t"]:
                compact[-1]["v"] = value
            else:
                compact.append({"t": at, "v": round(value, 5)})
        if len(compact) > 512:
            # HyperFrames allows 512 points per lane. Keep the bed ducked for
            # long, frequently alternating scripts rather than dropping the
            # final speech intervals and end fade from the mix.
            duck = round(volume * duck_ratio, 5)
            compact = [{"t": 0.0, "v": duck},
                       {"t": round(max(0, duration - fade), 3), "v": duck},
                       {"t": round(duration, 3), "v": 0.0}]
        return {"version": 1, "lanes": [{"target": "volume", "points": compact}]}

    def finalize_manifest(self):
        self.manifest["warnings"] = list(self.warnings)
        _json(self.output / "audio_manifest.json", self.manifest)


def audio_element(clip, output):
    path = Path(clip["path"])
    if path.is_absolute():
        path = path.relative_to(Path(output).resolve())
    attributes = [f'id="{html.escape(str(clip["id"]), quote=True)}"',
                  f'src="{html.escape(path.as_posix(), quote=True)}"',
                  f'data-start="{float(clip["start"]):.6f}"',
                  f'data-track-index="{int(clip.get("track", 2))}"',
                  f'data-volume="{float(clip.get("volume", 1)):.4f}"']
    if clip.get("duration") is not None:
        attributes.append(f'data-duration="{float(clip["duration"]):.6f}"')
    automation = clip.get("automation")
    if automation:
        encoded = html.escape(json.dumps(automation, separators=(",", ":")), quote=True)
        attributes.append(f'data-automation="{encoded}"')
    return f'<audio class="clip" {" ".join(attributes)}></audio>'
