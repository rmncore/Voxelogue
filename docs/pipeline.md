# Pipeline reference

Turn a dialogue script into a portrait (1080×1920) voxel skit: reusable 3D characters, sets, camera cuts, lip-synced speech, captions and a soundscape, rendered to MP4.

It is built for AI coding agents. Open the folder in Codex or Claude Code, paste a script and say *"Make a voxel reel from this script using this folder."* The agent follows [`SKILL.md`](../SKILL.md) and [`AGENTS.md`](../AGENTS.md) for shot planning, motion checks and delivery. You can also write episode JSON by hand and run the CLI directly.

## Project layout

| Path | What it holds |
| --- | --- |
| `pipeline.py` | CLI: `build`, `preview`, `check`, `render` |
| `audio_pipeline.py` | Voices (ElevenLabs or Windows SAPI), music, ambience, SFX |
| `world.js`, `playback.js` | Three.js scene, rigs, sets, lighting and runtime checks |
| `calibrate.py`, `speak.ps1` | Reference-timing calibration and SAPI helper |
| `ember.mascot.json`, `mascot.html` | Default mascot and the mascot editor |
| `characters/` | Character library (`catalog.json`, people, mascots, previews) |
| `examples/episodes/` | Ready-to-run episodes (`night-desk`, `cafe`, `campfire`) |
| `examples/scripts/` | Plain-text sample scripts |
| `references/` | Source stills, style notes and reference timing |
| `docs/` | Notes on sets, the action library and characters |
| `assets/` | Optional local SFX and caption presets (git-ignored) |
| `tests/` | Python tests and staging fixtures |

Output goes to `build/` (compiled episodes) and `renders/` (MP4s). Both are git-ignored.

## Rendering

The night-desk example reconstructs the look of the reference skit with original geometry and a per-set real-time lighting model.

`world.js` uses matte physically based voxel materials, ACES tone mapping, a restrained sky/ground fill, set-specific key and rim directions, local point/spot lights for practical sources, and soft directional shadows. Point and spot practicals use quadratic distance falloff and stay attached to their set. Desk Night uses fixed city-window lights with no screen-space bokeh or floating skyline dots, so specks cannot cover characters, props, or the phone. This is a real-time lighting approximation for the current WebGL renderer, not path-traced global illumination.

Desk Night defaults to a warm front key, a cooler fill, soft directional shadows, and a dark skyline. For a darker silhouette, set `"deskNightLighting": "classic"` in the episode JSON. Adjust `deskNightFill` between `0` and `2` when a particular cast or shot needs more or less fill. Both controls apply only to Desk Night scenes.

## Run

Requires Python 3.10+, Node.js, Chrome and FFmpeg. Run these from this directory.

```powershell
npm ci
python pipeline.py build examples/episodes/night-desk.json
python pipeline.py preview examples/episodes/night-desk.json
python pipeline.py check examples/episodes/night-desk.json
python pipeline.py render examples/episodes/night-desk.json
```

The compiled episode and timed storyboard are in `build/night-desk`. The finished video goes to `renders/night-desk.mp4`. Run the same commands with `examples/episodes/cafe.json` to change both characters and the set. Add `--draft` to render a lower-quality review copy. `--silent` leaves audio out of the composition; if a beat has a supplied WAV, the pipeline reads it only for exact timing and speech energy. Beats without supplied audio use estimated timing.

For a self-contained style handoff, read `references/source-reference.md` and inspect `references/source-stills/`. The selected frames preserve the original reel's visual guidance without requiring the original `skit.mp4` to travel with this folder.

## Voice, music, ambience, and effects

With `ELEVENLABS_API_KEY_2` in the process environment, the saved Windows user environment, or a `.env` file in this folder or a parent folder, `--voice-provider auto` uses ElevenLabs v4 speech. Checking the saved Windows user environment lets an already-open Codex session use a key that was set after Codex started. Without a key, it falls back to the existing Windows SAPI voices. Use `--voice-provider elevenlabs` to require the API, or `--voice-provider sapi` to choose SAPI. The key is read at generation time and is never written into the episode, manifest, or rendered project.

ElevenLabs uses a stable voice ID per cast member. Set `voiceId` in the cast, or set `VOXEL_HUMAN_VOICE_ID` and `VOXEL_MASCOT_VOICE_ID`; absent an override, the pipeline uses the built-in George voice for the human and Rachel for the mascot. Exact account voice names are also accepted in the cast's `voice` field. The local mascot studio's 21 voice cards export their matching `voiceId`, so the selected voice carries into generated reels. The defaults keep the two characters distinct across reels. Per-voice `voiceSettings` supports `stability` and `similarity_boost`; lower stability leaves more room for expressive delivery.

The existing beat `mood` values add matching ElevenLabs delivery tags, while an optional `delivery` string and `voiceTags` list can add direction such as `whisper`, `excited`, `laughing`, or `sarcastic`. The pipeline combines both fields and carries recent generated line request IDs forward per speaker when available, improving vocal continuity across a conversation. It uses text context when a line is cached or supplied as audio; transient request IDs are never saved. Codex should infer a restrained vocal delivery for each line from the script, using tags only when they add a clear performance cue. These tags affect spoken performance only: the script text, captions, and scene dialogue remain unchanged. For example, for an episode JSON saved in `build/`:

```json
{
  "title": "A campfire joke",
  "set": "campfire",
  "seed": 42,
  "cast": {
    "human": { "rig": "human" },
    "mascot": { "rig": "mascot", "reference": "../ember.mascot.json" }
  },
  "soundscape": {
    "voice": {
      "model": "eleven_v4",
      "settings": { "stability": 0.38, "similarity_boost": 0.78 }
    },
    "music": {
      "prompt": "Warm, playful, sparse instrumental underscore with soft plucked notes",
      "volume": 0.12,
      "duckRatio": 0.42
    },
    "ambience": { "volume": 0.10 },
    "additionalSfx": [
      { "beat": 1, "offset": 0.35, "prompt": "A small campfire crackle and one gentle pop", "duration": 0.8, "volume": 0.22 }
    ]
  },
  "beats": [
    { "shot": "human", "speaker": "human", "mood": "neutral", "delivery": ["curious", "whisper"], "text": "Did you hear that?" },
    { "shot": "mascot", "speaker": "mascot", "mood": "smug", "text": "It was the marshmallow." }
  ]
}
```

The audio stage creates a scene-aware instrumental bed, quiet set ambience, soft scene-change transitions, and Foley for selected actions. Music is automatically ducked under dialogue. Sound effects are matched against the local `assets/sfx/` library first and copied into the episode build; only unmatched effects fall back to ElevenLabs. The match is conservative: a similar but unsuitable sound is not substituted. Scene ambience also checks for explicitly named local ambience/room-tone assets; when none fits, it uses ElevenLabs if available. You can replace the automatic music prompt with `soundscape.music.prompt`, use a local file with `soundscape.music.file`, set `soundscape.music` to `false`, provide your own ambience/SFX files, or set `soundscape.enabled` to `false`. Use `soundscape.additionalSfx` to add story-specific cues while keeping automatic transitions and action Foley. Supplying `soundscape.sfx` replaces those automatic cues; use an empty list to disable them. See `SKILL.md` for the full input shape.

ElevenLabs is used for voice, music, and only those SFX that have no suitable local match. Generated audio is cached under `build/.audio-cache` so rebuilding unchanged lines and cues does not request them again. The `build/<episode>/audio_manifest.json` records each SFX provider and, for library matches, the `assets/sfx/` source asset. A generation error or unavailable fallback is recorded as a warning; voice clips and audio files are listed there for review. `--silent` and `--no-soundscape` skip generation. Per-beat `audio` paths still accept supplied 16-bit PCM WAV voice lines and take precedence over TTS for that beat. Voice clips are normalized to mono PCM WAV for precise timing and speech animation; the mix uses separate HyperFrames audio clips for dialogue, music, ambience, and SFX.

The supplied `assets/sfx/` library contains short one-shot UI, transition, and impact sounds. The pipeline uses its explicitly matched cues first (for example, typing, a soft landing, or a quick transition). It does not loop one-shots as ambience or pretend a finger snap is a clap. This folder currently has no clearly labeled scene ambience, so default ambience uses ElevenLabs Sound Effects v3 when the API key is available; otherwise the manifest explains that it was skipped. Any other unmatched SFX uses the same ElevenLabs endpoint only as a fallback. The pipeline requests seamless looping for generated ambience, then tiles the loop to the scene duration. See the [Sound Effects model guidance](https://elevenlabs.io/docs/overview/capabilities/sound-effects) and [Create sound effect API](https://elevenlabs.io/docs/api-reference/text-to-sound-effects/convert).

If the account cannot access the Music API, provide an instrumental file with `"music": { "file": "path/to/music.mp3" }` inside `soundscape`. The path is relative to the episode JSON; use a track at least as long as the reel. Voice generation and unmatched SFX fallback can still use ElevenLabs. If no music file is supplied, a Music API failure is reported in the build and manifest, and the reel has no music bed. `assets/text-presets/` is an optional local folder for a caption preset catalog; it is not treated as an audio source.

Set `"captionMode": "beat"` to hold a caption across the dialogue and reaction time, like the reference. Longer lines still split into readable cards. By default, captions keep the source-calibrated fade. Optional caption animations load from `assets/text-presets/pipeline-presets.json` when you supply that file (it is not included in the repository); select them with `captionPresets` at the episode or beat level. Effects animate by word or by line, are evaluated deterministically while seeking, and retain the same dialogue text. If the final caption would be too brief to read after its fade-in, the pipeline adds a small readability hold without changing the dialogue or voice timing.

## Make a new episode

For a reel brief pasted into a Codex chat, follow `AGENTS.md` and `SKILL.md`: preserve the script, create a directed episode JSON under `build/`, infer restrained staging and actions, then build and check it before rendering. A script handed to Codex through this pipeline is a reel request unless the user says they only want planning, inspection, or pipeline changes.

Plain text remains available as a quick dialogue-only path. Save a script as `my-reel.txt` and run `python pipeline.py build my-reel.txt`. Each line can be `Name: Dialogue`. The first named speaker becomes the human and the second becomes the mascot. Unlabeled lines use a narrator. Use `[campfire]`, `[office]`, `[cafe]`, `[podcast]`, `[desk]`, `[gym]`, or `[shop]` for the seven ready sets. The Sets page also exports 12 distinct place presets: `[kitchen]`, `[living-room]`, `[bedroom]`, `[store]`, `[restaurant]`, `[office-place]`, `[bank]`, `[wedding-hall]`, `[garage-startup]`, `[classroom]`, `[clinic]`, and `[corner-cafe]`. Add a light after the colon when needed: Campfire accepts `night` or `dusk`; Café accepts `day`, `golden-hour`, or `night`; Desk, Podcast, Office, and Gym accept `night` or `day`; Shop and each place preset accept `day` or `night`. Defaults are Night for Campfire, Desk, Podcast, and Office; Golden hour for Café; Day for Shop and most place presets, with Night for the living room, bedroom, and restaurant. Each scene starts on both characters, followed by speaker close-ups. This mode does not infer actions, listener reactions, or semantic shot changes. For a compile-only check, run `python pipeline.py build my-reel.txt --silent`.

Choose a framing preset with `shot` and optionally add `camera` to direct it. Supported camera styles are `push`, `crash`, `whip`, `high`, `low`, `dutch`, `track`, `top` (overhead), and `ots` (over the shoulder). For example, `{"shot": "human", "camera": "crash"}` punches into the human close-up. Camera moves restart at each internal cut. A `pushDuration` on a push beat or cut sets how many seconds it takes to reach the push, then the camera holds there; without it, the move spans the cut. Existing episodes default to `static` and can still set the numeric `push` distance.

Plain-text scripts use the calibrated night skyline for desk scenes and keep captions visible through the dialogue beat. Use episode JSON when you want to override those choices.

For a custom mascot with plain text, add `--mascot path/to/character.mascot.json` to the build, preview, or render command. Chat-script reels use Claude, the four-legged red cube in `ember.mascot.json`, by default; the asset filename stays unchanged so existing references continue to work. An attached mascot export replaces that default and its design should stay unchanged across scenes.

## Natural acting and physics

`naturalism.js` adds a layer of natural acting and secondary physics on top of every action. It is on by default; set `"naturalMotion": false` in an episode to see the plain rig.

- **Faces:** irregular blinks with eased eyelids (plus a blink as an action starts), saccadic eye darts, listeners looking toward whoever is talking, eyes up for `think` and `eyeroll`, brows that lift on stressed syllables with a small per-character asymmetry, and a mouth that widens on rising sounds and rounds on falling ones.
- **Bodies:** emphasis nods on stressed words, small listener nods a beat after the speaker's emphasis, slow weight shifts, a wind-up before `hop`, `celebrate`, `point` and `wave`, and arm gestures that lag on the way up and overshoot before settling.
- **Physics:** mascots squash and stretch on hops and landings with their feet kept on the floor, the bulb antenna flexes like a spring, human loose hair and hoods lag behind head and body motion, and hanging set pieces (pendant lamps, the living-room lamp, the gym punching bag) swing like pendulums while plants sway.

Every effect is a pure function of time. Springs are evaluated by convolving a driver signal with a damped-spring impulse response, so seeking to any frame gives the same pose as playing through. Campfire keeps its calibrated skewer pose: there is no mascot squash, yaw follow-through or arm overshoot while the skewer is held.

## Character reference library

`characters/catalog.json` indexes 48 human outfit references across 12 roles and 16 alternate mascot colorways across four types. Each reference is a portable JSON file under `characters/people/` or `characters/mascots/`. Episode JSON can reference either rig in `cast`, for example `{"reference": "../characters/people/mom/mustard-cardigan.human.json"}` or `{"reference": "../characters/mascots/tall-robot/silver.mascot.json"}`. Human files use `voxel-human-v1`; mascot files retain `voxel-mascot-v1`. Claude in `ember.mascot.json` remains the default. Open `characters/showcase.html` from the local server with `?kind=human&batch=0`, `batch=1`, or `batch=2` for still-only character previews; use `?kind=mascot` for the mascot sheet.

Append `&view=closeup` to any preview query to inspect faces, hair, eyes, and outfit details; for example `?kind=human&batch=0&view=closeup` or `?kind=mascot&view=closeup`. The exported still sheets are in `characters/previews/`.

For a multi-set example, run `python pipeline.py preview examples/episodes/campfire.json`. It opens at the campfire and cuts to the desk for the final line. Select a set on any beat with `set`. Use the same cast IDs throughout.

For the local studio, run `python -m http.server 8765 --bind 127.0.0.1` from this directory after installing dependencies. Open `http://127.0.0.1:8765/mascot.html`. Characters keeps mascot variations in this browser and exports `.mascot.json`; Sets previews the seven ready sets and 12 distinct place presets with their light options, and exports the selected scene ID and light in a `.set.json`; Library previews the 19 moves, 14 shots, 7 props, 6 moods, and 8 formats and can export a `.library-reference.json`. The Library Moves preview lets you choose Claude or Person as the actor; the export includes `actorRig` so Codex can apply the selected move to the matching rig. Move and prop previews show both characters with the Desk monitor hidden; generated reels retain the calibrated Desk monitor. Attach any selected references with the script when you ask Codex for a reel. The browser stores mascot variations locally; exports are portable JSON files.

On screens 860 pixels wide or narrower, use the menu button to open Characters, Sets, and Library. The menu closes after choosing a section or pressing Escape.

To use a character JSON with an episode, set its cast entry to a `reference` path. Chat-generated episode JSON lives under `build/`, so use paths such as `../characters/people/doctor/white-coat-gray-shirt.human.json` or `../characters/mascots/tiny-sprite/bright-blue.mascot.json`. Existing mascot references such as `../ember.mascot.json` remain supported. For plain text, pass a mascot path with `--mascot`; use episode JSON to select a human reference. A set reference supplies a default location and light. A library reference guides shot or acting choices; the user's dialogue remains authoritative.

Copy one of the episode JSON files. Give it a new filename and change these fields.

- `cast` defines one `human` and one `mascot`. If a human omits `hairStyle`, the default is a smooth, spike-free cropped cap; pointed tufts need an explicit style. Keep the same cast values across episodes to reuse the same identity. Change skin, hair, hairStyle, clothing color, pants, cuff, mascot color, shape, limbs, face, holding prop, `voiceId`, or rate for variations. Mascot references exported from `mascot.html` keep the selected ElevenLabs voice ID.
- `set` selects one of the seven Ready sets (`campfire`, `office`, `cafe`, `podcast`, `desk`, `gym`, or `shop`) or one of the 12 Quick Place sets (`kitchen`, `living-room`, `bedroom`, `store`, `restaurant`, `office-place`, `bank`, `wedding-hall`, `garage-startup`, `classroom`, `clinic`, or `corner-cafe`). Change `seed` to vary randomized background details without changing the camera or cast. Set `"skyline": "reference"` to use the measured window positions in the desk set. Use the optional `set` on a beat to switch locations within an episode. `light` selects a supported set-specific mode from the list above; a beat may override it. See `docs/sets.md` for reference notes and fidelity status.
- `set: "car"` is a night car interior that seats two humans (driver and passenger) and allows off-screen `voice` cast members. See the Car section of `docs/sets.md` for its shots, clock and road-sign inserts.
- A beat's `card` (`{"title": "FOLLOW FOR PART 2", "subtitle": "Part 1 / 10", "at": 0.5}`) shows a centered title card for the rest of the beat. Pair it with the car's `black` shot for an end card.
- `beats` puts the shot plan in playback order. It accepts the 14 Voxel Video Generation Library shot names: `cu`, `push`, `crash`, `whip`, `high`, `low`, `dutch`, `insert`, `ots`, `two`, `track`, `top`, `wide`, and `react`. `cu` targets the speaker, `react` targets the listener, `insert` displays a phone style detail card, and the camera move names use the speaker close-up except `track` and `top`, which use a wide view. The older `human`, `mascot`, and `phone` names still work. Dialogue uses a `speaker` and `text`. A silent reaction uses a positive `hold`. On dialogue beats, hold adds time after the line.
- `camera` can override the move inferred from a direct shot name, or be combined with `human`, `mascot`, `two`, or `wide`. Supported moves are `static`, `push`, `crash`, `whip`, `high`, `low`, `dutch`, `track`, `top`, and `ots`.
- `action` supports all 19 Voxel Video Generation Library moves: `point`, `wave`, `shrug`, `facepalm`, `cross`, `think`, `celebrate`, `clap`, `slump`, `lean`, `nod`, `shake`, `eyeroll`, `look`, `gasp`, `type`, `sip`, `hop`, and `spin`. Moves work on either rig. The speaker acts by default; set `actor` to the other cast ID to direct the listener. A Library reference can specify `actorRig: "human"` or `actorRig: "mascot"`; Codex maps that to the matching cast member. Use `actionAt` and `actionDuration` to place the gesture within the beat, in seconds.
- To cut mid-line, add `cuts` to the beat. For example, `[{"at": 0.8, "shot": "mascot"}]` switches to the mascot 0.8 seconds into the beat while the same dialogue and caption continue.
- Add `"dissolve": {"from": "human", "seconds": 0.23}` to blend from the human close-up at the start of a beat. The dialogue and caption continue through the transition.
- Checklist items can be strings or objects such as `{"text": "Send the draft", "done": false}`. An explicit completed item is crossed out. Add optional `revealAfter` seconds to an item object to reveal it after the phone shot begins; hidden rows keep their layout space.
- A `phone` shot needs a `phone` object containing a title and a short checklist. Give it time to read at phone size.
- Phone inserts rise into frame with an opaque screen; don't add a whole-frame dissolve to a phone shot, which can ghost the outgoing face over the display.

For the source-reference phone framing, side grip, and checklist typography, run `python pipeline.py check tests/desk-phone-insert.json --silent --no-soundscape`. Review the saved stills during the rise and after it settles; this fixture is still-only and does not generate a finished reel.

When an episode has a phone card, the Desk monitor repeats that title and checklist in its small screen UI, matching the reference's closing wide shot. Inspect it with `python pipeline.py check tests/desk-monitor-checklist.json --silent --no-soundscape`.

Review the cut in Preview before a final export. The desk and café share the same two-character blocking, which keeps the same close-up presets usable across episodes. A layout with different blocking needs its own camera positions in `world.js`.

`python pipeline.py check <episode-or-script>` captures a still every 0.25 seconds across the full reel, samples Campfire holds every 0.10 seconds, and checks every 30 fps output-frame time inside each action, moving-camera, phone-rise, and dissolve span. Visual review stills are sampled more sparsely around motion and saved under `build/<episode>/.hyperframes/artifacts/snapshots`. In Campfire, the runtime fails if a roasting shaft or marshmallow intersects either visible character's head, torso, seated lower-body bounds, or non-grip arms, a mascot foot, or a visible hand-held mascot prop. Across all 19 supported scene IDs, visible held props and temporary sip cups are checked against their owner's visible body and the other visible actor's head, torso, arms, lower body, and mascot feet using transformed mesh bounds and a 0.008 world-unit penetration tolerance; the actual grip-arm hierarchy is skipped, and headphones and desk laptops are exempt from owner-body checks. Campfire mascot spins are rejected because the fire-side hand and straight skewer cannot stay clear of the face and body through a full turn; use a non-spin mascot action or spin the human instead. These guards do not cover every set or furniture object, and sampling does not prove collision-free geometry between output frames or for every custom pose. `render` runs the same check first and stops on a failed HyperFrames gate. Inspect every saved still for remaining intersections and body seams.

The skewer conflicts with a two-handed box in Campfire. If the story allows the box to sit beside the mascot's seat, set `"boxPlacement": "ground"` on each Campfire beat; other sets retain the two-hand grip. Without that explicit placement the build rejects the conflict. Campfire shots keep the mascot near front-facing so its fire-side grip stays at the left edge of the body during glances and shakes. While Claude holds the skewer, horizontal turns are clamped to 0.055 radians around the shot facing, and the pose guard rejects drift beyond 0.075 radians; use nods or tilts for expression. Claude keeps the lower lateral fire-side arm mount (`[-0.43, -0.30, 0]` in body-pivot space) while holding a Campfire skewer; his free arm stays at the ordinary `-0.12` height. The centered side-hand grip and runtime camera/silhouette guards keep the hand beside the cube and away from the front-face/mouth area. The skewer grip is centered in the hand block (local `[-0.05, 0, 0]` relative to the arm pivot); do not offset it toward the face or mouth, or move it onto the front-face plane. The runtime pose guard checks the lower side mount, keeps the hand below the eyes in screen space, and checks camera visibility, and rejects a projected hand or skewer path that crosses the cube silhouette in mascot, two-shot, wide, and Campfire OTS views. The mascot close-up and OTS cameras use front-biased Campfire framing to keep the grip and roasting stick visually beside the body. Campfire mascot spins are rejected while the skewer is in hand, even when the mascot carries a one-handed prop. Use a head or body action, or assign the spin to the human. The human can also spin; its skewer target follows the waist pivot through the turn. The build still rejects a mascot sip while holding a box, sign, phone, or megaphone because a convincing two-prop sip still needs staging. These cases need explicit prop placement or a different action before rendering; no prop is silently removed. A temporary sip cup follows the available hand, including the human's free hand in Campfire. Inspect cup and hand contact through the movement for the chosen shot.

For a reusable still-only regression pass on the Desk over-the-shoulder cameras and a four-legged mascot spin, run `python pipeline.py check tests/desk-ots-spin.json --silent --no-soundscape`. Review the saved stills for occlusion and contact, especially when changing the mascot's proportions or adding held props.

For Campfire nods and skewer framing, run `python pipeline.py check tests/campfire-footing-ember.json --silent --no-soundscape`; the matching `campfire-footing-tall.json` and `campfire-footing-small.json` fixtures cover larger and smaller custom mascots with a staged box. Inspect the saved stills for foot support, skewer clearance, and frame edges. The Campfire body pivot leaves the legs planted during the sampled nod, but does not prove clearance for other actions or angles.

For the four-legged Claude mascot's Campfire grip and footing, run `python pipeline.py check tests/campfire-footing-ember.json --silent --no-soundscape`. Mascot spins while holding the skewer are rejected during script validation; human spins remain supported with a waist-pivot skewer target.

For a supported-action Campfire audit with a wide mascot holding a cup, run `python pipeline.py check tests/campfire-limb-audit-wide-max.json --silent --no-soundscape`. The matching `campfire-limb-audit-tall-max.json` and `campfire-limb-audit-fluffy-min.json` fixtures cover larger and smaller four-legged references. Each fixture samples 1,100 scheduled event times in three bounded checks and saves 682 visual review stills. The final Campfire-facing pose keeps the left-hand skewer outside the face during glance and shake actions. These silent fixtures report the expected no-audio finding; they are pose audits, not reels. The compiler adds a fade-safe reading hold to a short final caption, so `line_unread` no longer needs to be worked around in fixtures.

For the seated Campfire mascot slump, run `python pipeline.py check tests/campfire-mascot-slump.json --silent --no-soundscape`. The upper body tilts around its base while all four feet stay planted on the log.


## Reference structure

The supplied 60.86-second clip opens on the human, then alternates human close-ups, mascot close-ups and desk two-shots. The phone arrives near 52.3 seconds and the closing wide begins near 54.9 seconds. The camera presets reproduce this shot vocabulary. Choose the cuts by the dialogue beat, including holding on the listener when the other character speaks.

The night-desk example uses new dialogue and local speech. Its reusable geometry and lighting were built by comparing rendered frames to the reference.

## Inspect the reference calibration

Pass the original source clip to the calibration script. It slices its audio according to the 16 spoken-beat boundaries in `references/reference-timing.json` and builds the matching 3D scene using the normal pipeline. The source's closing `New line` label is stored separately as an editing artifact and is not a spoken line or caption. Calibration retains the supplied speech clips and disables music, ambience, and SFX generation. Use the still-only check to compare framing and motion; this workflow does not render a replacement MP4 of the source.

```powershell
python calibrate.py ../../skit.mp4
python pipeline.py check build/reference-calibration.json --silent --no-soundscape
```

The still check samples the 60.86-second calibration episode and saves its frames and report under `build/reference-calibration`. Calibration audio is extracted locally and kept under `build`; the silent check reads it for timing and motion cues without placing audio in the composition. Keep `--silent --no-soundscape` on the check command to skip audio output and generated music, ambience, or SFX.

## Optional assets

`assets/sfx/` and `assets/text-presets/` are empty in the repository. Add your own sound effects and caption preset catalog locally (see the README in each folder). The pipeline runs without them.

## Configuration

Copy `.env.example` to `.env` and set `ELEVENLABS_API_KEY_2` to enable ElevenLabs voices and sound. Never commit `.env`. An optional `ELEVENLABS_API_KEY_3` is a backup: when the first account runs out of credits mid-build, the pipeline switches to it and records a warning. Voices you use must exist in both accounts.

## License

[MIT](../LICENSE)
