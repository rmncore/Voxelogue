# Caption motion presets (local only)

Optional. Place a `pipeline-presets.json` catalog here to enable per-beat
`captionPresets` (`in`, `out`, `loop`). Files in this folder are git-ignored.
Without a catalog, captions use the built-in source fade and episodes that
reference presets fail validation with a clear message.

Expected shape:

```json
{ "presets": [ { "id": "fade-up", "role": "in", "...": "..." } ] }
```
