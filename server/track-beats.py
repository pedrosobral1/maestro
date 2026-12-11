"""Estimate local beat positions from a decoded recording."""
import json
import sys

import librosa
import numpy as np


def main():
    audio, rate = librosa.load(sys.argv[1], sr=22050, mono=True)
    if audio.size < 2 * rate or np.max(np.abs(audio)) < 1e-4:
        print("null")
        return

    onset = librosa.onset.onset_strength(y=audio, sr=rate)
    bpm, beats = librosa.beat.beat_track(onset_envelope=onset, sr=rate, units="time")
    if len(beats) < 4:
        print("null")
        return

    print(json.dumps({
        "bpm": round(float(np.ravel(bpm)[0]), 1),
        "times": beats.tolist(),
        "duration": len(audio) / rate,
    }))


if __name__ == "__main__":
    main()
