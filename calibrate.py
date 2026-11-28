"""Build the calibration episode from the supplied skit.mp4."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import wave

from pipeline import ROOT, build

SAMPLES_PER_FRAME = 1600
END_FRAME = 1826


def extract_audio(source):
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg and os.name == "nt":
        winget = Path(os.environ["LOCALAPPDATA"]) / "Microsoft/WinGet/Links/ffmpeg.exe"
        if winget.is_file():
            ffmpeg = str(winget)
    if not ffmpeg:
        raise ValueError("FFmpeg is required to extract the reference audio")
    audio = subprocess.check_output([
        ffmpeg, "-v", "error", "-i", str(source), "-map", "0:a:0",
        "-ar", "48000", "-ac", "1", "-f", "s16le", "-",
    ])
    expected = END_FRAME * SAMPLES_PER_FRAME * 2
    if abs(len(audio) - expected) > SAMPLES_PER_FRAME * 2:
        raise ValueError("The audio duration differs from the 60.864-second skit.mp4")
    return audio[:expected].ljust(expected, b"\0")


def prepare(source):
    audio = extract_audio(source)
    episode = json.loads((ROOT / "references" / "reference-timing.json").read_text(encoding="utf-8"))
    directory = ROOT / "build"
    media = directory / "reference-audio"
    media.mkdir(parents=True, exist_ok=True)
    starts = [beat.pop("sourceFrame") for beat in episode["beats"]]
    ends = starts[1:] + [END_FRAME]
    bytes_per_frame = SAMPLES_PER_FRAME * 2
    for index, (beat, start, end) in enumerate(zip(episode["beats"], starts, ends), 1):
        target = media / f"line-{index:02}.wav"
        with wave.open(str(target), "wb") as output:
            output.setnchannels(1)
            output.setsampwidth(2)
            output.setframerate(48000)
            output.writeframes(audio[start * bytes_per_frame:end * bytes_per_frame])
        beat["audio"] = target.relative_to(directory).as_posix()
    episode_path = directory / "reference-calibration.json"
    episode_path.write_text(json.dumps(episode, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    # This episode is a visual/timing calibration with the source speech
    # segments attached. Keep reference calibration away from generated music,
    # ambience, or SFX APIs; those belong to new reel builds.
    return build(episode_path, False, no_soundscape=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="The original skit.mp4")
    args = parser.parse_args()
    try:
        prepare(args.source.resolve())
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"Calibration: {error}\n")
