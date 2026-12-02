#!/usr/bin/env python3
"""Compose 10 melodic, rhythmic royalty-free MP3 tracks for PixGram's Music Library."""

import json
import math
import os
import struct
import subprocess
import tempfile
import wave

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MUSIC_DIR = os.path.join(ROOT, "public", "music")
os.makedirs(MUSIC_DIR, exist_ok=True)

SAMPLE_RATE = 22050
DURATION_SEC = 16


def midi_to_hz(midi):
    return 440.0 * (2.0 ** ((midi - 69) / 12.0))


def synth_note(t, freq, tone_type="warm"):
    if tone_type == "warm":
        return (
            0.65 * math.sin(2 * math.pi * freq * t)
            + 0.25 * math.sin(2 * math.pi * freq * 2 * t)
            + 0.10 * math.sin(2 * math.pi * freq * 3 * t)
        )
    if tone_type == "pluck":
        return (
            0.6 * math.sin(2 * math.pi * freq * t)
            + 0.3 * math.sin(2 * math.pi * freq * 2 * t)
            + 0.15 * math.sin(2 * math.pi * freq * 4 * t)
        )
    if tone_type == "flute":
        vib = 1.0 + 0.006 * math.sin(2 * math.pi * 5.2 * t)
        return (
            0.82 * math.sin(2 * math.pi * freq * vib * t)
            + 0.18 * math.sin(2 * math.pi * freq * 2 * vib * t)
        )
    if tone_type == "synth":
        s = 0.0
        for h in range(1, 5):
            s += (1.0 / h) * math.sin(2 * math.pi * freq * h * t)
        return s * 0.65
    return math.sin(2 * math.pi * freq * t)


def render_track(spec, out_mp3):
    bpm = spec["bpm"]
    chords = spec["chords"]
    melody = spec["melody"]
    tone_type = spec["tone"]
    bass_octave = spec.get("bass_offset", -24)
    beat_sec = 60.0 / bpm
    total_samples = int(SAMPLE_RATE * DURATION_SEC)

    samples = [0.0] * total_samples
    num_chords = len(chords)

    # Render harmonic chords + bass + percussion
    for i in range(total_samples):
        t = i / SAMPLE_RATE
        beat_pos = t / beat_sec
        step_in_bar = beat_pos % 4.0
        bar_idx = int(beat_pos // 4.0) % num_chords
        chord = chords[bar_idx]

        # Chord pad with gentle attack/release per bar
        pad_env = min(1.0, step_in_bar / 0.18) * min(1.0, (4.0 - step_in_bar) / 0.25 + 0.25)
        chord_val = 0.0
        for note in chord:
            chord_val += synth_note(t, midi_to_hz(note), tone_type)
        chord_val = (chord_val / len(chord)) * 0.24 * pad_env

        # Bass pulse on beats 0, 1.5, 2, 3
        bass_root = midi_to_hz(chord[0] + bass_octave)
        sub_pos = beat_pos % 1.0
        bass_env = math.exp(-sub_pos * 4.5)
        bass_val = 0.26 * math.sin(2 * math.pi * bass_root * t) * bass_env

        # Simple kick on beat 0 and 2, snare-like noise-free click on 1 and 3
        kick = 0.0
        if int(step_in_bar) in (0, 2):
            kt = (step_in_bar % 1.0) * beat_sec
            if kt < 0.14:
                kf = 120.0 * math.exp(-kt * 26.0) + 46.0
                kick = 0.34 * math.sin(2 * math.pi * kf * kt) * math.exp(-kt * 16.0)

        clap = 0.0
        if int(step_in_bar) in (1, 3):
            ct = (step_in_bar % 1.0) * beat_sec
            if ct < 0.07:
                clap = 0.14 * math.sin(2 * math.pi * 1850 * ct) * math.sin(2 * math.pi * 620 * ct) * math.exp(-ct * 55.0)

        # Melody (8th-note steps)
        mel_step = int(beat_pos * 2.0) % len(melody)
        mel_frac = (beat_pos * 2.0) % 1.0
        mel_note = melody[mel_step]
        mel_val = 0.0
        if mel_note is not None:
            mel_env = min(1.0, mel_frac / 0.05) * math.exp(-mel_frac * 2.8)
            mel_val = 0.26 * synth_note(t, midi_to_hz(mel_note), tone_type) * mel_env

        # Soft master fade in/out for seamless looping
        loop_env = min(1.0, t / 0.15) * min(1.0, (DURATION_SEC - t) / 0.25)
        mixed = (chord_val + bass_val + kick + clap + mel_val) * loop_env
        samples[i] = max(-0.92, min(0.92, mixed))

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
        wav_path = tf.name

    try:
        with wave.open(wav_path, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(SAMPLE_RATE)
            pcm = bytearray()
            for s in samples:
                pcm.extend(struct.pack("<h", int(s * 32767)))
            wf.writeframes(pcm)

        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-i",
                wav_path,
                "-c:a",
                "libmp3lame",
                "-b:a",
                "96k",
                out_mp3,
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    finally:
        if os.path.exists(wav_path):
            os.remove(wav_path)


TRACKS = [
    {
        "id": "golden_lofi",
        "title": "Golden Hour Lo-Fi",
        "artist": "PixGram Beats",
        "genre": "Chill",
        "bpm": 82,
        "duration": DURATION_SEC,
        "tone": "warm",
        "chords": [[60, 64, 67, 71], [57, 60, 64, 67], [53, 57, 60, 64], [55, 59, 62, 65]],
        "melody": [76, None, 79, 76, 72, None, 74, None, 76, 79, 81, None, 79, 76, 74, None],
    },
    {
        "id": "desi_beat",
        "title": "Desi Beat Drop",
        "artist": "DJ Gabhana",
        "genre": "Desi / Punjabi",
        "bpm": 104,
        "duration": DURATION_SEC,
        "tone": "pluck",
        "chords": [[62, 65, 69], [60, 64, 67], [58, 62, 65], [60, 64, 67]],
        "melody": [74, 77, 79, 74, 81, None, 79, 77, 74, 76, 77, 79, 81, 79, 77, 74],
    },
    {
        "id": "mumbai_rain",
        "title": "Mumbai Rain Piano",
        "artist": "Aarav Keys",
        "genre": "Romantic",
        "bpm": 74,
        "duration": DURATION_SEC,
        "tone": "warm",
        "chords": [[64, 67, 71], [60, 64, 67], [62, 66, 69], [59, 62, 66]],
        "melody": [79, 76, 74, 76, 79, None, 83, 81, 79, 76, 74, 72, 74, None, 76, None],
    },
    {
        "id": "midnight_synth",
        "title": "Midnight Neon Drive",
        "artist": "Cyber Pulse",
        "genre": "Synthwave",
        "bpm": 112,
        "duration": DURATION_SEC,
        "tone": "synth",
        "chords": [[57, 60, 64], [53, 57, 60], [60, 64, 67], [55, 59, 62]],
        "melody": [81, 81, 79, 76, 79, None, 76, 72, 76, 79, 81, 84, 83, 79, 76, None],
    },
    {
        "id": "sunset_travel",
        "title": "Mountain Road Breeze",
        "artist": "Wander Vibes",
        "genre": "Travel",
        "bpm": 94,
        "duration": DURATION_SEC,
        "tone": "pluck",
        "chords": [[60, 64, 67], [55, 59, 62], [57, 60, 64], [53, 57, 60]],
        "melody": [72, 76, 79, None, 76, 79, 84, None, 83, 81, 79, 76, 74, 76, 72, None],
    },
    {
        "id": "phonk_gym",
        "title": "Iron Power Phonk",
        "artist": "Beast Mode",
        "genre": "Gym / Hype",
        "bpm": 124,
        "duration": DURATION_SEC,
        "tone": "synth",
        "chords": [[52, 55, 59], [52, 55, 59], [53, 56, 60], [51, 55, 58]],
        "melody": [76, None, 79, 76, 80, None, 79, 76, 76, 79, 83, 80, 79, None, 76, None],
    },
    {
        "id": "sufi_flute",
        "title": "Sufi Morning Flute",
        "artist": "Ruhaniyat",
        "genre": "Peaceful",
        "bpm": 70,
        "duration": DURATION_SEC,
        "tone": "flute",
        "chords": [[62, 69, 74], [62, 69, 74], [60, 67, 72], [62, 69, 74]],
        "melody": [74, None, 76, 77, 79, None, 77, 76, 74, None, 72, 74, 76, None, 74, None],
    },
    {
        "id": "street_hiphop",
        "title": "Street Groove 95",
        "artist": "Urban Flow",
        "genre": "Hip-Hop",
        "bpm": 96,
        "duration": DURATION_SEC,
        "tone": "pluck",
        "chords": [[58, 61, 65], [56, 60, 63], [54, 58, 61], [56, 60, 63]],
        "melody": [73, None, 77, 73, 75, None, 73, 70, 73, 75, 77, None, 80, 77, 75, None],
    },
    {
        "id": "beach_pop",
        "title": "Goa Sunset Pop",
        "artist": "Tropic Sun",
        "genre": "Vlog / Happy",
        "bpm": 116,
        "duration": DURATION_SEC,
        "tone": "pluck",
        "chords": [[65, 69, 72], [60, 64, 67], [62, 65, 69], [58, 62, 65]],
        "melody": [77, 81, 84, None, 81, 84, 86, None, 84, 81, 79, 77, 79, 81, 77, None],
    },
    {
        "id": "cafe_jazz",
        "title": "Espresso Morning",
        "artist": "Cafe Trio",
        "genre": "Aesthetic",
        "bpm": 86,
        "duration": DURATION_SEC,
        "tone": "warm",
        "chords": [[62, 65, 69, 72], [67, 71, 74, 77], [60, 64, 67, 71], [57, 60, 64, 67]],
        "melody": [76, None, 79, 81, 79, 76, 74, None, 72, 74, 76, 79, 76, None, 72, None],
    },
]


def main():
    catalog = []
    for spec in TRACKS:
        filename = f"{spec['id']}.mp3"
        out_mp3 = os.path.join(MUSIC_DIR, filename)
        render_track(spec, out_mp3)
        catalog.append(
            {
                "id": spec["id"],
                "title": spec["title"],
                "artist": spec["artist"],
                "genre": spec["genre"],
                "duration": spec["duration"],
                "url": f"/music/{filename}",
            }
        )

    with open(os.path.join(MUSIC_DIR, "catalog.json"), "w", encoding="utf-8") as f:
        json.dump(catalog, f, indent=2)
    print(f"Generated {len(catalog)} MP3 tracks in {MUSIC_DIR}")


if __name__ == "__main__":
    main()
