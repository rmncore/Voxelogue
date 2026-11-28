# Voxelogue

*Voxel + dialogue: a pipeline that turns a script into a voxel reel.*

Give this repo to your coding agent (Codex, Claude Code, Cursor, or similar), paste a dialogue script, and get back a finished portrait voxel video with characters, camera cuts, voices, captions and sound.

## Example output

| Lost my keys | Should I switch to Claude? | Cold pizza |
| :---: | :---: | :---: |
| [![Lost my keys](examples/videos/lost-my-keys.jpg)](examples/videos/lost-my-keys.mp4) | [![Should I switch to Claude?](examples/videos/should-i-switch-to-claude.jpg)](examples/videos/should-i-switch-to-claude.mp4) | [![Cold pizza](examples/videos/cold-pizza.jpg)](examples/videos/cold-pizza.mp4) |

Click a thumbnail to watch the video.

## How to use it

1. Set up your computer (below).
2. Open this folder in your coding agent.
3. Paste your script and say:

   > Make a voxel reel from this script using this folder.

4. The agent follows [`AGENTS.md`](AGENTS.md) and [`SKILL.md`](SKILL.md). It plans the shots, generates the voices, checks every frame and saves the video to `renders/<name>.mp4`.

A script is just lines of dialogue, for example:

```text
Human: I was late for work because I lost my keys. Again.
Claude: Everywhere. The couch.
Human: Why would my keys be on the couch?
```

## Setup on Windows

1. Install the tools (PowerShell):

   ```powershell
   winget install Python.Python.3.12 OpenJS.NodeJS.LTS Google.Chrome Gyan.FFmpeg
   ```

2. Install the project dependencies, from this folder:

   ```powershell
   npm ci
   ```

3. Add your ElevenLabs API key (get one at elevenlabs.io). This saves it for your user account:

   ```powershell
   [Environment]::SetEnvironmentVariable("ELEVENLABS_API_KEY_2", "your-key-here", "User")
   ```

   Restart your terminal and coding agent after setting it.

The key is optional on Windows. Without it, the pipeline uses the built-in Windows voices, and generated music and sound effects are skipped.

## Setup on macOS

1. Install the tools with [Homebrew](https://brew.sh):

   ```bash
   brew install python node ffmpeg
   brew install --cask google-chrome
   ```

2. Install the project dependencies, from this folder:

   ```bash
   npm ci
   ```

3. Add your ElevenLabs API key (get one at elevenlabs.io) to your shell profile:

   ```bash
   echo 'export ELEVENLABS_API_KEY_2="your-key-here"' >> ~/.zshrc
   source ~/.zshrc
   ```

   Restart your coding agent after setting it.

The key is required for voices on macOS, because the built-in Windows voices are not available there. Without it, you can still render a silent video with `--silent`.

## Alternative: a `.env` file (both systems)

Instead of a system variable, copy `.env.example` to `.env` in this folder and fill in the key:

```text
ELEVENLABS_API_KEY_2=your-key-here
```

`.env` is git-ignored. Never commit your key.

## Run it yourself (optional)

You can also run the pipeline without an agent:

```bash
python pipeline.py build examples/episodes/night-desk.json
python pipeline.py preview examples/episodes/night-desk.json
python pipeline.py check examples/episodes/night-desk.json
python pipeline.py render examples/episodes/night-desk.json
```

On macOS, use `python3` if `python` is not found. The video is saved to `renders/night-desk.mp4`.

## Learn more

- [`docs/pipeline.md`](docs/pipeline.md): full pipeline reference (episode format, shots, actions, audio)
- [`docs/sets.md`](docs/sets.md), [`docs/library.md`](docs/library.md), [`docs/characters.md`](docs/characters.md): sets, moves and characters
- `mascot.html`: browser studio for designing mascots and previewing sets

## License

[MIT](LICENSE)
