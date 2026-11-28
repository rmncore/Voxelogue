# Original reel visual reference

This folder contains selected, unmodified stills extracted from the user-provided `skit.mp4`. They are visual evidence for the voxel reel style; use `SKILL.md` for the generation workflow and `references/reference-timing.json` for the source dialogue and beat boundaries. The original MP4 does not need to accompany this pipeline folder for Codex to follow the reference.

## Source format

- Portrait video, 1080 × 1920 at 30 fps.
- Duration: 60.864 seconds, with 16 spoken dialogue beats. A visible `New line` placeholder appears near the end of the supplied source; it is an editing artifact, not spoken dialogue, and must not be copied into a generated reel.
- Original audio is part of the timing reference. New reels should use the supplied script and the configured voice or attached audio, not copy the reference dialogue.

## Visual language

- Low-poly voxel characters, with a human in a purple top and a red cube assistant mascot.
- Nighttime desk setting with a deep blue city skyline, dark desk and monitor, and warm amber light on faces and foreground props.
- The source contains small warm and cool bokeh specks, but the pipeline omits both screen-space bokeh and floating skyline dots because they crossed foreground characters and props. Use fixed city-window lights for night detail. Keep localized campfire embers close to the fire and depth-tested behind opaque geometry.
- Keep the same character proportions, face placement, hair silhouette, and clothing from shot to shot. Use restrained head and upper-body movement so the torso stays joined to the lower body.
- Dialogue captions sit near the top of the portrait frame in a centered, translucent dark panel with generously rounded corners. Keep the text size and width close to the source and avoid covering faces.
- The opening caption has a short lead-in fade. Later captions begin fading with the new beat and reach full opacity within about 0.08 seconds; in the supplied source, the second caption is faint at 4.067s and fully readable by 4.147s. The local pipeline animates this opacity on its seekable timeline.
- The shot pattern uses speaker close-ups, two-shots, and a wide desk close. Speaker close-ups retain the other character as a cropped foreground edge. The second mascot close-up pushes in quickly for emphasis. A physical phone checklist insert appears near the end; the phone is opaque and fills the foreground while the room remains around its edges.

## Source stills

- `source-stills/all-17-beats.jpg` is a contact sheet of 17 sampled source moments in order, left to right and top to bottom; its final sample includes the non-dialogue placeholder caption.
- `opening-human.jpg`, `mascot-closeup.jpg`, `human-nod.jpg`, `human-raise.jpg`, `phone-insert.jpg`, and `closing-wide.jpg` are full-resolution examples of the key framing and poses.
- `references/reference-timing.json` contains source frames for the 16 spoken beats and records the final placeholder separately under `sourceArtifacts`. For a new script, follow the visual pattern and choose timing from its own dialogue; do not copy the source dialogue, placeholder, or timing blindly.

The other set and animation references are recorded in `docs/sets.md`, `docs/library.md`, and `docs/characters.md`.
