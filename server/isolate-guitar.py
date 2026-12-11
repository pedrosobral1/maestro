"""Extract and save just the guitar stem with the local Apple Silicon model."""

from pathlib import Path
import sys

from demucs_mlx.api import Separator, save_audio


def main():
    source, destination = map(Path, sys.argv[1:])
    separator = Separator(model="htdemucs_6s", batch_size=1, shifts=0)
    _, stems = separator.separate_audio_file(source, return_mx=True)
    save_audio(stems["guitar"], destination, separator.samplerate)


if __name__ == "__main__":
    main()
