# Voxel Video Generation Library reference

## Current constraints

As of 2026-11-10, Campfire mascot spins are rejected during validation. Keep Claude's roasting-stick grip centered in the normal-height lateral side-hand block (`[-0.05, 0, 0]` at arm height `-0.12`); never move it onto the front-face/mouth area. Use a head/body action for him or assign the spin to the human. Earlier entries below document experiments and passing fixtures from before this rule and are historical evidence, not current support. The current implementation and handoff instructions in `pipeline.py`, `AGENTS.md`, and `SKILL.md` are authoritative.

Reviewed in the signed-in Library on 2026-11-09. The live page has four tabs: Moves, Shots, Props, and Formats. It exposes 19 moves, 14 shots, 7 props, and 8 writing formats. The entries below record the visible labels and intended behavior. Pipeline support is listed separately so an observed entry is never mistaken for a renderable preset.

| Move | Direction |
| --- | --- |
| point | Extend one arm toward the conversation partner |
| wave | Lift one hand and wave broadly |
| shrug | Raise shoulders and turn hands outward |
| facepalm | Bring a hand to the face and lower the head |
| cross | Fold the arms across the chest |
| think | Lift a hand to the chin and look up |
| celebrate | Throw both arms up with a small jump |
| clap | Bring the hands together for quick applause |
| slump | Sink in the seat |
| lean | Shift forward toward the other character |
| nod | Two quick nods in the Library preview |
| shake | Turn the head side to side |
| eyeroll | Look up and tilt the head |
| look | Turn to camera and hold a deadpan expression |
| gasp | Lean back with raised hands and an open mouth |
| type | Alternate fast hand motions over a keyboard |
| sip | Raise a drink slowly |
| hop | Make a small jump |
| spin | Turn once on the spot |

Faces include Neutral, Happy, Angry, Sad, Shocked, and Smug.

| Shot | Direction |
| --- | --- |
| cu | Speaker close-up |
| push | Slow move toward the subject |
| crash | Fast punch-in |
| whip | Fast pan into the speaker |
| high | Look down at the subject |
| low | Look up at the subject |
| dutch | Roll the camera |
| insert | Show a screen or product detail |
| ots | Frame past the listener's shoulder |
| two | Frame both characters from behind one |
| track | Glide laterally through the set |
| top | View straight down |
| wide | Show the whole set |
| react | Hold on the listener while the line plays |

Props include Laptop, Phone, Coffee, Sign, Product box, Megaphone, and Headphones. The selected prop is shown with the cast in the preview; on the live page, Laptop is described as being on a lap or desk, Phone as hand-held, Sign as held up, Product box as held in both hands, and Headphones as worn.

Formats include The misunderstanding, Rule of three, POV, Customer asks, Before and after, The interview, The flex, and Expectation vs reality. These are writing templates.

## Live preview audit

On 2026-11-09, every move card, all six face choices, all 14 shot cards, all 7 prop cards, and all 8 format cards were selected in the live page. Moves and shots update a canvas preview rather than only changing the selected card. Camera previews visibly change framing, including close-up, overhead, OTS, two-character, wide, and listener-reaction views. Prop previews visibly attach or place the selected object, including the laptop, hand-held phone, cup, sign, product box, megaphone, and headphones. Format cards show a sample 9:16 script with beat tags and an end-card spec; the Start from this action was not used.

The face radio selection is not reflected in the canvas accessibility label, which continues to name the selected move or prop. Verify face previews visually. Short move samples can be caught mid-transition or after returning toward idle, so pipeline checks should sample each important action at its peak and inspect more than one time when contact or prop clearance matters.

Each of the 19 move cards was selected in Voxel Video Generation's live preview. The page uses a canvas preview with a human, mascot, and desk; Point, Wave, Facepalm, Think, and Gasp showed clear poses in sampled frames. Some short gestures were difficult to identify in a single frame because the desk hides lower-body motion and the animations return to idle quickly, so the visible direction labels remain the spec when a sampled pose is ambiguous.

The pipeline implements all 19 move IDs as beat actions. Set `action` to the move ID and optionally set `actor`, `actionAt`, and `actionDuration`. Nod holds a forward, downward head and upper-body posture while adding two smaller downward pulses, so it does not snap back to neutral between them. Raise reaches the hand quickly, holds it, then eases down. Move timings and poses remain procedural recreations that should be checked against the reference.

The local Library tab now exposes all 19 moves, 14 shots, 7 props, and 8 formats. Selecting a card updates a 3D preview built from the pipeline's actual rigs, set geometry, camera presets, and actions. Move previews also expose Neutral, Happy, Angry, Sad, Shocked, and Smug; the selected mood is available as the optional beat `mood` value and changes the target actor's facial pose. The local export uses `voxel-library-reference-v1` so Codex can carry a chosen item into a reel without changing the user's script.

The local move and prop previews keep the human on the left and selected mascot on the right in the Desk two-shot, matching the paired cast visible in Voxel Video Generation's Library canvas. This staging is limited to Library previews; generated reels retain the calibrated Desk actor positions. The Moves preview has a Character selector for Claude or Person, and each selection applies the move to that rig. Its `.library-reference.json` export records `actorRig` as `mascot` or `human`; Codex maps that value to the matching character in the reel. The mascot rig moves its shoulder blocks in screen space for wave, shrug, celebrate, gasp, facepalm, think, sip, point, cross, and clap. Laptop placement is aligned with the desk surface instead of hanging below the table. These are procedural recreations and still need peak-frame and prop-clearance review for each reel.

Person-rig move follow-up, 2026-11-10: the human `sip` now raises a wrist-attached low-poly mug to the mouth, advances the hand and forearm together, and counter-rotates the mug upright while keeping it clear of the head. Its focused check passed 40 event-time samples with zero runtime or layout errors. The full 19-move Person audit passed 495 runtime/layout samples with zero lint, runtime, layout, motion, or craft errors; I visually reviewed one peak still for each move. The only craft warning was `film_silent` because this fixture intentionally used `--silent`. The generic motion analyzer is disabled for this canvas-driven 3D scene, so still sampling does not prove every in-between pose.

### Closing-caption timing follow-up

On 2026-11-10, the compiler began adding a fade-safe readability hold to the last spoken caption when its computed timing is too short. It preserves dialogue and voice timing and records the added amount as `readabilityHold` in `storyboard.json`. `python pipeline.py check examples/episodes/campfire.json --silent --no-soundscape` passed 137 layout/runtime samples, 57 craft samples, and 3/3 caption-contrast checks with zero craft warnings; the final caption now spans 2.67 seconds. The check captured 99 stills and produced no MP4. All 17 unit tests passed.

All 14 shot IDs are accepted directly by episode JSON. `cu` resolves to the speaker, `react` resolves to the listener, `insert` uses the phone-style detail card, and `push`, `crash`, `whip`, `high`, `low`, `dutch`, and `ots` resolve to speaker coverage with the matching camera move. `track` and `top` use a wide base shot with their camera move. `two` and `wide` are direct framings. The older `human`, `mascot`, and `phone` names remain supported. These are procedural recreations and still need visual tuning against the live previews.

### OTS camera behavior

The `ots` camera uses the actual dialogue speaker and the other cast member as the listener. It places the camera behind the listener, turns the listener toward the speaker, keeps the listener's back and shoulder in the foreground, and aims past them toward the speaker. This avoids relying on a fixed left/right sign when the speaking character changes.

The initial 2026-11-09 Campfire-only fixture checked both dialogue directions and informed the first OTS camera behavior. It covered eight still samples and was not enough to establish coverage for the other sets.

### Multi-set camera safety audit

On 2026-11-09, a still-only camera fixture covered close-up, push, crash, top-down, and both OTS dialogue directions across Campfire, Office, Café, Podcast, Desk, Gym, and Shop. It sampled 147 event frames. HyperFrames reported zero lint, runtime, layout, motion, or overlap errors and 5/5 contrast checks. Visual review exposed oversized foreground listeners, an OTS view behind a rear wall, a Shop camera intersecting the clothing rack, excessive head dominance in overhead framing, and unrelated mascots blocking single-subject close-ups.

The camera rules now keep non-OTS close-ups focused on the selected speaker, reserve more headroom for spiky hair, give overhead cameras a stable down-facing orientation, and place OTS cameras higher and farther to the side of the listener. Indoor OTS framing keeps the camera in front of rear walls, while Shop framing also respects the clothing rack. A focused follow-up checked both OTS directions in all seven sets across 56 event samples; it passed with zero lint, runtime, layout, motion, or overlap errors and 5/5 contrast checks. The sole craft warning and audio note are expected because the fixture is intentionally silent.

The final contact sheets show both characters in every tested OTS setup, with a readable speaker in the sampled frames. Desk monitors and Shop racks can still occupy some foreground area, so scripts that depend on a fully unobstructed face should use the speaker close-up for that line. These are procedural camera rules verified with sampled stills; they do not prove every frame between samples or every custom mascot shape, prop combination, or movement path. No MP4 was rendered for this audit.

All seven mascot holding props are supported by the local editor and renderer: Laptop, Phone, Coffee (`cup`), Sign, Product box, Megaphone, and Headphones. The `sip` action animates a cup when one is selected. The Campfire roasting stick is a separate set prop, attached to the hand that holds it and aimed at a set-specific point above the fire so custom mascot widths cannot send it through the other character.

## Action review status

On 2026-11-09, all 23 pipeline action IDs (the 19 Library moves plus `glance`, `react`, `tilt`, and `raise`) were sampled at their gesture peaks on both character rigs in the full-body Campfire view. The 278-event still-only HyperFrames pass reported zero runtime, layout, and overlap errors. Its generic motion scan was disabled for the canvas-driven 3D scene. The silent fixture also produced expected `film_silent` and `line_unread` warnings for the deliberately silent, one-word placeholder dialogue, plus an informational `audio_none` finding. Visual review found that broad human gestures could clip at the left edge; that led to the Campfire framing and lower-body proportion adjustments recorded in `docs/characters.md`.

After those changes, a 156-event still-only follow-up reported zero runtime, layout, and overlap errors, and its 24 peak stills were reviewed across Campfire and Gym. The same silent-fixture warnings apply, and the generic motion scan remained disabled. These checks cover sampled poses, not continuous motion between frames. Props beyond the Campfire skewer-and-cup case, close-ups, mascot proportions outside the tested Campfire variants, and all 15 set-light modes still need scene-specific visual review when a reel uses them.

After correcting the mascot's screen-space arm gestures and guarding its left-hand roasting stick, `build/action-framing-review.json` was rechecked on 2026-11-09. The 156-snapshot pass reported 0 runtime, layout, and overlap errors and 5/5 contrast checks. Visual review of the sampled Campfire sequences confirmed that the stick remained at the mascot's fire-side hand during the sampled moves. The two craft warnings were the fixture's intentionally silent audio and one-word closing line; no MP4 was generated. This does not cover every in-between frame or custom mascot shape.

On 2026-11-09, `build/set-light-shot-action-audit.json` exercised medium/two-shots and both character close-ups, with `raise`, `nod`, and `wave`, across all 15 set/light combinations. All 417 captured stills were visually reviewed. The review found the Café close-up targets were using Gym/Shop coordinates; a Café-specific camera map corrected the off-center framing. The 21-sample `build/cafe-framing-audit.json` follow-up passed with 0 lint, runtime, layout, or motion errors and 5/5 contrast checks. One craft warning came from the QA fixture's intentionally short closing caption. These are sampled stills from the local procedural renderer; they do not prove continuous motion or pixel-level fidelity to Voxel Video Generation.

### Campfire prop clearance across mascot proportions

On 2026-11-09, three still-only Campfire fixtures exercised all 23 action IDs with the skewer on the mascot's left hand and a cup on its free hand. The variants covered Wide at the maximum editor size, Tall at the maximum size, and Fluffy at the minimum size, with different leg counts. Each HyperFrames check sampled 116 event frames and reported zero lint, runtime, layout, and motion errors, with 5/5 contrast checks. Visual review of contact sheets from the start, middle, and end of each sequence found the skewer stayed outside the torso and the grip stayed attached through the sampled poses. The expected fixture warnings were `film_silent` and the one-word `line_unread` caption, plus informational `audio_none`; no MP4 was rendered. The fixtures and captured frames are retained under `build/campfire-prop-clearance-*.json` and their matching build folders. This covers selected action phases rather than every rendered frame or every possible custom width/height combination.

A denser follow-up exposed a missed Wide/max failure: its skewer extended past the fire and crossed the human's face. The renderer now anchors each skewer at its actor's grip and calculates its direction and length toward a separate target over the fire. Wide/max, Tall/max, and Fluffy/min were then each checked at 461 stills over 26.07 seconds. All three reports passed with zero lint, runtime, layout, or motion errors and 5/5 contrast checks. Representative early, middle, and late stills showed the skewers attached to their grips and clear of faces and bodies. No MP4 was rendered. The review is still sampled and does not cover every interpolated frame or every possible custom proportion.

### Hand occupancy and mascot preservation

The Campfire Wide/max calibration mascot uses four legs; the temporary two-leg QA value was corrected without changing its design. The renderer treats a roasting stick and hand-attached item as occupying that hand. One-arm actions use an available hand, while `sip` may intentionally move the cup hand. If both hands are occupied, script planning should use a head or body action. The 23-peak still-only check passed with zero runtime, layout, and overlap errors; seven peak stills confirmed the props and mascot stay in frame. A separate four-event still check with one free hand confirmed that `raise`, `point`, `wave`, and `celebrate` remain readable and inside the portrait frame. No MP4 was rendered, and the automated pass samples poses rather than proving every in-between frame.

For non-Campfire sets, a mascot holding a one-handed phone, sign, or megaphone can sip using the other hand; the held item stays on its original arm. The Desk phone-and-sip fixture passed 26 sampled runtime/layout checks with zero errors and 5/5 contrast checks, and I reviewed its frames before, during, and after the sip. Campfire rejects this pairing because its roasting stick occupies the free hand. The box remains a two-hand hold and cannot be combined with a separate cup action.

Correction after the earlier action audits: a later direct seek found that Campfire spin could fail the skewer clearance guard while the older HyperFrames check displayed a stale frame. Those earlier green reports do not prove every action was rendered. Playback now reports draw failures as browser errors. The current free-handed Campfire mascot spin tracks the skewer grip against the rotating body and passed the updated Ember, Tall/max, and Fluffy/min still checks (59, 69, and 69 samples respectively); their contact sheets were reviewed. A 58-event human spin attempt produced 15 page errors where the skewer crossed the human's head or torso, so validation continues to reject that combination. Spins with hand-held mascot props also remain blocked until staged safely. The generic motion analyzer is disabled for this canvas-driven scene, so the mascot checks do not prove every in-between frame. No MP4 was rendered.

Follow-up on 2026-11-09: human spins outside Campfire now pivot at the waist, keeping the torso, pelvis, and legs turning together instead of twisting only the upper body. The Gym wide regression fixture passed 31 sampled stills with zero lint, runtime, layout, or craft findings and 5/5 contrast checks; all 31 stills were reviewed. The generic motion analyzer is disabled for this renderer, so this is sampled visual evidence, not a continuous-motion proof. At that point, Campfire human spins still remained blocked because their hand-held skewer crossed the turning body.

Campfire human spin follow-up: the roasting target now orbits around the waist pivot with the turning rig, keeping the skewer in the hand-relative pose instead of pulling it back toward the fire through the character. `tests/campfire-human-spin.json` passed 58 runtime/layout samples, 17 craft samples, and 5/5 contrast checks with zero findings. All 34 saved stills were reviewed in contact sheets, with five turn points checked at full size. The generic motion analyzer is disabled for this canvas-driven scene, so the sampled check is not continuous-motion proof. Mascot spins with held props remain blocked.

On 2026-11-09, Campfire collision checks were extended to the non-grip arm bounds on both actors and each of the mascot's feet. The active skewer-grip arm hierarchy is excluded to allow its intentional attachment; arm and foot checks use conservative world AABBs. The Ember, Tall/max, and small footing checks passed 88 samples each, and human and mascot spin checks passed 58 and 59 samples, with zero runtime/layout/craft errors and 5/5 contrast checks. These samples improve detection of skewer intersections but do not guarantee clearance between samples or across every custom model.

## Source-reference calibration — 2026-11-09

After increasing the human nod through the upper body as well as the head, the source-timed 60.87-second still audit was rerun on the current code. It sampled 451 event times and passed with zero lint, runtime, layout, motion, craft, or audio errors and 5/5 contrast checks. At the matching 10.949-second source frame, the head and torso carry the downward lean together; the four-leg red cube mascot remains unchanged. A separate 96-sample full-body Campfire nod review showed the torso, waist, pelvis, and legs staying connected through approach, peak, and recovery. These are sampled checks, not proof of every interpolated frame.

The 53.042-second source still showed the phone insert slightly too wide, more tilted, with its title wrapping earlier and only one readable side finger. The phone prop now uses a narrower horizontal scale and reduced tilt, a three-finger side grip with an opposing thumb, and title typography sized to reproduce the reference wrap. On the source and current pipeline stills, the title now breaks after “Day 1 of” and the portrait handset has comparable side margins. `tests/desk-phone-insert.json` passed 20 event samples with zero lint, runtime, layout, motion, craft, or audio errors and 5/5 contrast checks. The stills were reviewed at full size; no MP4 was rendered.

Follow-up on 2026-11-09: the preserved source-timed storyboard and supplied voice clips were rebuilt into `build/source-caption-fade-recheck.json` with the soundscape disabled. Its still-only check passed 451 layout samples, 487 craft samples, and 23 overlap samples with zero lint, runtime, layout, motion, craft, or audio errors and 4/4 text contrast checks. I reviewed the opening at 0.08, 0.239, 0.478, and 0.957 seconds: the caption is absent in the first two frames, faint during the fade, then fully visible. The phone insert at 53.042 seconds and closing frames at 58.38 and 60.633 seconds were also reviewed. The supplied source's final caption “New line” remains visible in this source-only diagnostic; it is an editing placeholder recorded in `references/reference-timing.json` as a `sourceArtifact`, not dialogue and not desired in new reels. All 451 stills were captured; no MP4 was rendered.

The quality gate now checks every 30 fps output-frame time inside action, moving-camera, phone-rise, and dissolve spans across all sets; still capture stays at a reviewable density. `tests/desk-ots-spin.json` passed 142 runtime/layout samples, 34 craft samples, and 4/4 contrast checks with zero lint, runtime, layout, motion, or craft findings. I reviewed all 80 saved stills across nine contact sheets: the four-legged mascot remained connected and in frame during its turn, and the speaker stayed readable in the OTS framing. No MP4 was rendered. The non-Campfire scenes still need a dedicated geometric collision guard; 30 fps checks alone cannot prove clearance between rendered frames.

The updated frame-rate gate also passed `tests/campfire-mascot-spin.json` across 50 runtime/layout samples with zero lint, runtime, layout, or motion errors, and 4/4 contrast checks. Its 42 stills were reviewed across five contact sheets; the skewer stayed attached and clear of both characters, and the four mascot feet remained on the seat log during the turn. The only craft warning is the fixture's deliberately short closing line; no MP4 was rendered. Held-prop Campfire spins and geometric collision checks outside Campfire remain unfinished.

Follow-up, 2026-11-09: those unfinished checks are now implemented for the default rigs. One-handed mascot props can spin in Campfire with the prop arm staged opposite the fire-side skewer; the two-handed box still requires `boxPlacement: "ground"`. The held-phone Campfire fixture passed 99 sampled runtime/layout/motion times with zero errors, and all 68 stills were reviewed. A seven-set held-phone spin fixture passed 429 frame/action samples across Campfire, Office, Cafe, Podcast, Desk, Gym, and Shop with zero lint, runtime, layout, or motion errors and 4/4 contrast checks; all 273 stills across 31 contact sheets were reviewed. An intentionally oversized Office phone was rejected at 0.000s for overlapping the human head. The all-set prop check uses transformed visible mesh bounds with a 0.008 world-unit penetration tolerance; it tests props against the other actor's visible body, arms, lower body, and mascot feet. It does not cover prop-to-owner contact, set/furniture collisions, arbitrary scales, or continuous interpolation between checked frames. The silent QA fixtures reported the expected no-audio notice. No MP4 was rendered.

Follow-up, 2026-11-10: Campfire mascot spins are rejected during validation because the skewer grip cannot stay on the normal lateral arm mount and keep a straight rod clear of Claude's body through a full turn. The earlier workaround could move the hand onto the front face near the mouth. Use a head/body gesture or spin the human; human Campfire spins still use the waist-pivot target. The default four-legged Claude design is unchanged. `tests/campfire-footing-ember.json` passed 88 samples with zero lint, runtime, layout, or motion errors and 4/4 contrast checks; the opening and nod-peak stills were visually reviewed, 56 stills were captured, and no MP4 was rendered. Across seven sets, the held-prop guard now checks the owner's visible body as well as the other actor, skips the actual grip-arm hierarchy, and exempts headphones and desk laptops from owner-body checks. The guard still uses sampled transformed mesh bounds and does not prove continuous clearance or cover every set object.

Follow-up, 2026-11-10: Rebuilt `build/reference-calibration.json` from the canonical 16-beat `references/reference-timing.json`; the source editing placeholder remains metadata only and is not a dialogue beat or caption. Calibration now keeps the supplied speech clips while disabling generated music, ambience, and SFX. The 60.87-second still-only check completed with zero lint, runtime, layout, motion, craft, or audio errors and 5/5 contrast checks; 452 review stills were captured. I inspected the 53.042-second phone insert and the 60.619-second closing frame: the phone title wraps after “Day 1 of,” and the final caption is “Just now. Enjoy your break. I've got this.” with no “New line” caption. No MP4 was rendered. The Campfire skewer remains anchored to Claude’s normal lateral side arm; Campfire mascot spins are blocked so the grip cannot sweep onto the face.

Follow-up, 2026-11-10: Matched the phone checklist reveal to the supplied clip by supporting per-item `revealAfter` timing and setting the final unchecked row to 0.9 seconds after the insert begins. Added the centered blue earpiece and light row separators. The full still-only calibration passed 428+346 layout samples and 487 craft samples with no layout/runtime/motion errors; all 452 review stills were captured. Reviewing the phone at 52.522, 53.042, and 53.515 seconds exposed decorative bokeh crossing the phone and grip, so I masked that overlay there and reran the focused phone check on the final code. It passed 37 layout samples with zero lint, runtime, layout, motion, craft, or contrast errors. I also reviewed the 60.619-second closing wide. No MP4 was rendered.

Also on 2026-11-10, `python -m unittest discover -s tests -v` passed all 14 existing tests. The plain-text Campfire smoke script compiled with `--silent --no-soundscape`; its still-only check passed 82 runtime/layout samples with zero lint, runtime, layout, motion, or craft findings and 3/3 contrast checks. I reviewed the establishing frame, Claude's close-up, and the final dialogue still; the mascot retained four legs and the stick stayed attached at the lateral side arm. The check reported only the expected `audio_none` information and captured 82 stills. This confirms the plain-text CLI path and silent scene gate, not ElevenLabs or Codex's semantic chat-script direction. No MP4 was rendered.

Audio API compatibility follow-up, 2026-11-10: looped ambience requests now use `eleven_text_to_sound_v2`, while one-shot Foley and story effects use `eleven_text_to_sound_v3`; the current provider documentation says only v2 supports the loop flag. The mocked offline audio build verifies those model IDs, cache reuse, music ducking, and manifest output. The 14-test suite passes. No live ElevenLabs request was made, so the configured account's access and response quality remain unverified.

### Silent timing correction — 2026-11-10

The source-calibration JSON includes supplied speech WAVs. `--silent` previously ignored them when laying out beats, so timed actions could exceed the shorter text-based duration estimate. Silent builds now read supplied WAVs only for duration and speech energy; they do not copy or attach voice audio, and soundscape generation remains disabled. `python pipeline.py check build/reference-calibration.json --silent --no-soundscape` now passes two HyperFrames checks (428 and 346 layout samples, 487 craft samples each), with zero lint/runtime/layout/craft/audio errors and 4/4 plus 5/5 contrast checks. The 60.87-second composition has no audio tags, preserves the fourth beat's 4.67-second speech duration, and passes the 4.5-second action end. All 452 review stills were captured; no MP4 was rendered.

### Campfire grip and Desk phone follow-up — 2026-11-10

Historical experiment, superseded by the centered-grip follow-up below: the Campfire grip was moved from the center of Claude's side-hand block to its outer edge (`[-0.135, 0, 0]` relative to the arm pivot), keeping the normal arm height while putting the stick's origin visibly outside the cube silhouette. The runtime guard briefly required that outer-edge grip. `build/campfire-final-grip-check.json` passed with 137 layout samples, 57 craft samples, zero lint/runtime/layout/motion/craft findings, and 4/4 contrast checks; I reviewed the 2.775-second mascot close-up and the two-shot contact sheet. The check captured 99 stills and rendered no MP4.

The final Desk phone insert adjustment aligned the display vertically and brought the supporting palm and three side fingers closer to the source still. Check `aad9e188-9b4e-4cd6-8b79-869e5a513a09` passed 37 layout samples, 27 craft samples, and 4/4 contrast checks with zero lint/runtime/layout/motion/craft findings. I compared the 0.933-second still with `references/source-stills/phone-insert.jpg`; the display bounds, charcoal case, blue side button, checklist wrap after “Day 1 of,” and hand positions are close. This is a focused insert comparison, not a pixel match. No MP4 was rendered.


Grip implementation follow-up, 2026-11-10: the outer-edge anchor recorded above was re-applied in the source by mistake. The current Campfire rig now anchors the skewer at the center of the normal side-hand block. Still-only check f0ce52a6-a749-4078-810f-ce4116f4d782 passed 111 runtime/layout samples and 35 craft samples with zero findings; all 79 review stills were inspected. The four-legged mascot design is unchanged, and no MP4 was rendered.

### Library pair-preview framing — 2026-11-10

Live Voxel Video Generation Library review showed its move preview keeps the human and mascot side by side without the Desk monitor in front of the mascot. The local preview previously reused the full Desk monitor, which obscured most of the mascot. `world.js` now hides that monitor only when `previewFraming` is `library-pair`; the normal Desk composition and its monitor remain enabled for reel shots. I hard-refreshed the local Library in Chrome and visually confirmed both characters remain visible in the preview. The reel regression check `python pipeline.py check tests/desk-monitor-checklist.json --silent --no-soundscape` passed report `8ad0227e-576c-4d50-bf32-006bbef7fca2` with 12 layout samples, 24 craft samples, zero lint/runtime/layout/motion/craft findings, and 4/4 contrast checks. I reviewed all 12 saved Desk stills across two contact sheets; the monitor and checklist remain in the reel scene. Voxel Video Generation tabs were left open. Still-only; no MP4 was rendered.

### Campfire grip framing guard — 2026-11-10

At the time of this check, Claude's roasting stick was anchored at the center of the standard lateral hand block (`[-0.05, 0, 0]` at arm center `[-0.43, -0.12, 0]`); this passed the then-current checks, but later review found the hand visually near the mouth. The lower-mount correction below supersedes it. The Campfire pose guard projects the grip and skewer path against the whole cube silhouette, rejecting mascot, two-shot, wide, or Campfire OTS framing that makes the hand or stick appear to come from the body. The mascot close-up and OTS cameras now use front-biased framing to keep the hand and stick visibly beside Claude. `python pipeline.py check build/campfire-mascot-grip-qa.json --silent --no-soundscape` passed report `f5f2f3a1-e58b-4fca-9740-825ad79309c5`; its 57 stills included a visually reviewed close-up showing the side hand, stick, marshmallow, and four legs clearly. `python pipeline.py check build/campfire-ots-grip-qa.json --silent --no-soundscape` passed report `e74ad03d-7d68-4e8c-8f6f-a996d98c3c53` with 139 event samples, zero runtime/layout/craft errors, 4/4 contrast checks, and 57 captured stills. No MP4 was rendered.

Latest Campfire hand-position correction, 2026-11-10: the standard `-0.12` arm height made Claude's side hand and skewer read at the mouth line in the current camera angle. The held-skewer pose now uses the lower lateral arm center `[-0.43, -0.30, 0]` and centered hand grip `[-0.05, 0, 0]`; a screen-space guard requires the hand to remain below the eyes as well as outside the cube silhouette. The still-only check `tests/campfire-footing-ember.json` passed 111 layout samples, 35 craft samples, and 5 overlap samples with zero lint/runtime/layout/motion/craft findings and 4/4 contrast checks. I reviewed all 79 stills across nine contact sheets, including the Campfire two-shot and mascot close-up. Claude keeps his red cube and original four legs. No MP4 was rendered.
