#!/usr/bin/env python3
"""Generate real offline Studio Audio, SFX, HD Stickers, and Light-Leak Overlays for PixGram APK."""

import json
import math
import os
import random
import struct
import sys
import wave
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

OUT_DIR = Path(sys.argv[1]) if len(sys.argv) > 1 else Path.home() / ".pixgram-apk-assets"

MUSIC_DEFS = [
    ("desibass_master", "Desi Bass Studio", "PixGram Studio", 104, [220.0, 261.63, 293.66, 329.63, 392.0], "desi", 30),
    ("lofi_midnight", "Midnight Chai Lo-Fi", "PixGram Studio", 76, [196.0, 246.94, 293.66, 369.99], "chill", 30),
    ("bolly_romance", "monsoon Strings", "Aarav Studio", 84, [261.63, 329.63, 392.0, 493.88], "soft", 30),
    ("punjabi_bounce", "Bhangra Club 808", "DJ Gabhana", 98, [146.83, 174.61, 220.0, 261.63], "desi", 30),
    ("phonk_iron", "Gym Beast Drift", "Iron Beats", 132, [130.81, 155.56, 174.61, 196.0], "hype", 30),
    ("sufi_dawn", "Ruhani Morning", "Sufi Flute Lab", 72, [293.66, 329.63, 392.0, 440.0], "flute", 30),
    ("neon_drive", "Cyber Aligarh Drive", "Synth Lab", 112, [164.81, 207.65, 246.94, 329.63], "synth", 30),
    ("travel_highway", "Yamuna Breeze", "Wander Vibes", 102, [261.63, 293.66, 329.63, 392.0], "acoustic", 30),
    ("hiphop_street", "Gully BoomBap 95", "Urban Flow", 94, [130.81, 164.81, 196.0, 233.08], "desi", 30),
    ("festival_dhol", "Shaadi Dhol Mix", "Rhythm Crew", 118, [196.0, 220.0, 261.63, 293.66], "desi", 30),
    ("sunset_ukulele", "Goa Coastline", "Tropic Sun", 106, [293.66, 369.99, 440.0, 523.25], "acoustic", 30),
    ("cinema_epic", "Trailer Riser Brass", "Hans Studio", 90, [110.0, 146.83, 164.81, 220.0], "synth", 30),
    ("cafe_late", "Espresso Vinyl", "Cafe Trio", 80, [220.0, 277.18, 329.63, 415.30], "chill", 30),
    ("drill_trap", "Dark Trap Anthem", "Night Shift", 140, [123.47, 146.83, 185.0, 220.0], "hype", 30),
    ("flute_meditation", "Peaceful bansuri", "Soul Zen", 68, [329.63, 392.0, 440.0, 523.25], "flute", 30),
    ("retro_bolly_vinyl", "Retro 90s Bolly", "Studio Gold", 92, [220.0, 246.94, 293.66, 329.63], "soft", 32),
    ("garba_festive", "Festive Dhol Beat", "Utsav Crew", 124, [196.0, 246.94, 293.66, 392.0], "desi", 32),
    ("qawwali_groove", "Qawwali Sufi Jam", "Noor Ensemble", 100, [164.81, 196.0, 220.0, 261.63], "flute", 32),
]

SFX_DEFS = [
    ("camera_shutter", "Camera Shutter", 0.35, "click"),
    ("whoosh_transition", "Reel Whoosh", 0.75, "whoosh"),
    ("pop_bubble", "Sticker Pop", 0.25, "pop"),
    ("bell_ding", "Story Ding", 0.9, "bell"),
    ("bass_drop", "808 Impact", 1.2, "drop"),
    ("sparkle_chime", "Magic Sparkle", 1.1, "sparkle"),
    ("countdown_beep", "Timer Beep", 0.4, "beep"),
    ("success_fanfare", "Victory Chime", 1.0, "bell"),
]

STICKERS = [
    ("new_post", "NEW POST", (131, 58, 180), (253, 29, 29)),
    ("trending", "TRENDING", (255, 75, 43), (255, 65, 108)),
    ("desi_vibes", "DESI VIBES", (255, 153, 51), (19, 136, 8)),
    ("100_pct", "100% REAL", (17, 17, 17), (55, 65, 81)),
    ("good_vibes", "GOOD VIBES", (0, 149, 246), (0, 212, 255)),
    ("friday_mood", "FRIDAY MOOD", (217, 70, 239), (124, 58, 237)),
    ("vlog_life", "VLOG LIFE", (239, 68, 68), (245, 158, 11)),
    ("music_on", "MUSIC ON", (29, 185, 84), (16, 185, 129)),
    ("travel_mode", "TRAVEL MODE", (14, 165, 233), (37, 99, 235)),
    ("gym_beast", "GYM MODE", (220, 38, 38), (31, 41, 55)),
    ("love_it", "LOVE IT", (237, 73, 86), (244, 63, 94)),
    ("superstar", "SUPERSTAR", (245, 158, 11), (217, 119, 6)),
    ("sunday_chill", "SUNDAY CHILL", (99, 102, 241), (168, 85, 247)),
    ("reel_star", "REEL STAR", (236, 72, 153), (244, 114, 182)),
    ("birthday", "HAPPY BDAY", (244, 63, 94), (251, 146, 60)),
    ("foodie", "FOODIE TIME", (234, 88, 12), (250, 204, 21)),
    ("coffee_break", "CHAI TIME", (120, 53, 15), (217, 119, 6)),
    ("sunset", "GOLDEN HOUR", (251, 146, 60), (225, 29, 72)),
    ("night_out", "NIGHT OUT", (30, 41, 59), (99, 102, 241)),
    ("flashback", "THROWBACK", (107, 33, 168), (219, 39, 119)),
    ("on_fire", "ON FIRE", (220, 38, 38), (251, 146, 60)),
    ("swag", "FULL SWAG", (17, 24, 39), (16, 185, 129)),
    ("friends", "CLOSE FRIENDS", (30, 215, 96), (5, 150, 105)),
    ("pixgram_pro", "PIXGRAM STUDIO", (131, 58, 180), (252, 176, 69)),
]


def write_wav_samples(filepath: Path, sample_rate: int, total_samples: int, gen_fn):
    with wave.open(str(filepath), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        chunk_size = 4096
        buf = bytearray()
        for start in range(0, total_samples, chunk_size):
            end = min(total_samples, start + chunk_size)
            buf.clear()
            for i in range(start, end):
                l_val, r_val = gen_fn(i, i / sample_rate)
                li = max(-32767, min(32767, int(l_val * 32000)))
                ri = max(-32767, min(32767, int(r_val * 32000)))
                buf.extend(struct.pack("<hh", li, ri))
            wf.writeframes(buf)


def generate_music_wav(filepath: Path, bpm: int, notes: list[float], style: str, duration: int):
    sr = 48000
    total = sr * duration
    beat_len = 60.0 / bpm
    fade_in = int(sr * 0.4)
    fade_out = int(sr * 0.6)

    def sample(idx: int, t: float):
        beat_idx = int(t / beat_len)
        beat_phase = (t % beat_len) / beat_len
        root = notes[beat_idx % len(notes)]
        arp = notes[(beat_idx * 2 + (1 if beat_phase > 0.5 else 0)) % len(notes)] * 2.0

        bass = math.sin(2.0 * math.pi * (root * 0.5) * t) * math.exp(-beat_phase * 2.8) * 0.34
        lead = math.sin(2.0 * math.pi * arp * t) * math.exp(-((beat_phase * 2) % 1.0) * 3.5) * 0.22
        pad = 0.14 * (
            math.sin(2.0 * math.pi * root * t)
            + 0.7 * math.sin(2.0 * math.pi * root * 1.25 * t)
        )
        kick = 0.0
        if beat_phase < 0.14:
            kfreq = 120.0 * math.exp(-beat_phase * 26.0) + 42.0
            kick = math.sin(2.0 * math.pi * kfreq * beat_phase * beat_len) * math.exp(-beat_phase * 18.0) * 0.36
        if style == "flute":
            kick *= 0.2
            lead *= 1.35
        elif style == "hype":
            kick *= 1.3
            lead += 0.08 * math.sin(2.0 * math.pi * arp * 1.5 * t)

        mono = bass + lead + pad + kick
        stereo_detune = 0.06 * math.sin(2.0 * math.pi * (root * 1.503) * t)
        env = 1.0
        if idx < fade_in:
            env = idx / fade_in
        elif idx > total - fade_out:
            env = max(0.0, (total - idx) / fade_out)
        return (mono + stereo_detune) * env, (mono - stereo_detune) * env

    write_wav_samples(filepath, sr, total, sample)


def generate_sfx_wav(filepath: Path, dur: float, kind: str):
    sr = 48000
    total = int(sr * dur)
    rng = random.Random(42)

    def sample(idx: int, t: float):
        prog = idx / max(1, total)
        if kind == "click":
            val = (rng.uniform(-1, 1) * 0.6 + math.sin(2 * math.pi * 1600 * t) * 0.4) * math.exp(-prog * 14)
        elif kind == "whoosh":
            val = rng.uniform(-0.7, 0.7) * math.sin(math.pi * prog) ** 2
        elif kind == "pop":
            val = math.sin(2 * math.pi * (320 + 680 * prog) * t) * math.exp(-prog * 8) * 0.7
        elif kind == "drop":
            val = math.sin(2 * math.pi * (140 * math.exp(-prog * 3) + 40) * t) * math.exp(-prog * 2.5) * 0.85
        elif kind == "sparkle":
            val = sum(math.sin(2 * math.pi * (800 + k * 290) * t) for k in range(4)) * 0.2 * math.exp(-prog * 2.2)
        elif kind == "beep":
            val = math.sin(2 * math.pi * 880 * t) * (1 - prog) * 0.65
        else:
            val = (math.sin(2 * math.pi * 587.33 * t) + math.sin(2 * math.pi * 880 * t)) * 0.4 * math.exp(-prog * 3.5)
        return val, val

    write_wav_samples(filepath, sr, total, sample)


def generate_sticker_png(filepath: Path, text: str, c1, c2):
    size = 512
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    pad = 40
    box_h = 180
    top = (size - box_h) // 2
    for y in range(box_h):
        r = y / max(1, box_h - 1)
        col = tuple(int(c1[i] * (1 - r) + c2[i] * r) for i in range(3)) + (245,)
        draw.line([(pad + 24, top + y), (size - pad - 24, top + y)], fill=col)
    draw.rounded_rectangle([pad, top, size - pad, top + box_h], radius=48, outline=(255, 255, 255, 240), width=10)
    try:
        font = ImageFont.truetype("/system/fonts/Roboto-Bold.ttf", 48)
    except Exception:
        font = ImageFont.load_default()
    bbox = draw.textbbox((0, 0), text, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    draw.text(((size - tw) // 2, top + (box_h - th) // 2 - 4), text, fill=(255, 255, 255, 255), font=font)
    img.save(filepath, "PNG")


def generate_overlay_png(filepath: Path, name: str, variant: int):
    w, h = 1080, 1920
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    rng = random.Random(100 + variant)

    if variant % 4 == 0:
        # Warm bokeh circles
        for _ in range(42):
            cx = rng.randint(40, w - 40)
            cy = rng.randint(40, h - 40)
            rad = rng.randint(40, 170)
            col = rng.choice([(255, 190, 80, 52), (255, 110, 140, 44), (160, 120, 255, 44)])
            draw.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], fill=col)
    elif variant % 4 == 1:
        # Film Grain noise texture
        px = img.load()
        for y in range(0, h, 2):
            for x in range(0, w, 2):
                v = rng.randint(180, 255)
                a = rng.randint(8, 38)
                px[x, y] = (v, v, v, a)
                if x + 1 < w:
                    px[x + 1, y] = (v, v, v, a)
    elif variant % 4 == 2:
        # Neon Gradient Frame Border
        cols = [(253, 29, 29, 170), (131, 58, 180, 170), (0, 149, 246, 170), (30, 215, 96, 170)]
        col = cols[variant % len(cols)]
        draw.rounded_rectangle([28, 28, w - 28, h - 28], radius=64, outline=col, width=26)
    else:
        # Light leak diagonal glow
        for step in range(90):
            alpha = max(0, 75 - step)
            r = 255
            g = 90 + (variant * 25) % 140
            b = 70 + (variant * 40) % 160
            draw.polygon(
                [(0, step * 10), (w, step * 16), (w, step * 16 + 18), (0, step * 10 + 18)],
                fill=(r, g, b, alpha),
            )
    img.save(filepath, "PNG")


def main():
    (OUT_DIR / "music").mkdir(parents=True, exist_ok=True)
    (OUT_DIR / "sfx").mkdir(parents=True, exist_ok=True)
    (OUT_DIR / "stickers").mkdir(parents=True, exist_ok=True)
    (OUT_DIR / "overlays").mkdir(parents=True, exist_ok=True)

    manifest = {"music": [], "sfx": [], "stickers": [], "overlays": []}

    for tid, title, artist, bpm, notes, style, dur in MUSIC_DEFS:
        out = OUT_DIR / "music" / f"{tid}.wav"
        if not out.exists():
            generate_music_wav(out, bpm, notes, style, dur)
        manifest["music"].append({
            "id": f"apk_{tid}",
            "title": title,
            "artist": artist,
            "genre": "APK Studio",
            "cover": "",
            "duration": dur,
            "url": f"/apk-assets/music/{tid}.wav",
        })

    for sid, name, dur, kind in SFX_DEFS:
        out = OUT_DIR / "sfx" / f"{sid}.wav"
        if not out.exists():
            generate_sfx_wav(out, dur, kind)
        manifest["sfx"].append({"id": sid, "name": name, "url": f"/apk-assets/sfx/{sid}.wav"})

    for stid, text, c1, c2 in STICKERS:
        out = OUT_DIR / "stickers" / f"{stid}.png"
        if not out.exists():
            generate_sticker_png(out, text, c1, c2)
        manifest["stickers"].append({"id": stid, "name": text, "url": f"/apk-assets/stickers/{stid}.png"})

    overlay_names = [
        "Golden Bokeh", "35mm Film Grain", "Neon Prism", "Sunset Leak",
        "Starlight Bokeh", "Retro Grain", "Insta Border", "Rose Light Leak",
        "Dream Dust", "Cinema Grain", "Electric Frame", "Morning Flare",
    ]
    for idx, oname in enumerate(overlay_names):
        slug = f"overlay_{idx + 1:02d}"
        out = OUT_DIR / "overlays" / f"{slug}.png"
        if not out.exists():
            generate_overlay_png(out, oname, idx)
        manifest["overlays"].append({"id": slug, "name": oname, "url": f"/apk-assets/overlays/{slug}.png"})

    (OUT_DIR / "packs.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    total_bytes = sum(p.stat().st_size for p in OUT_DIR.rglob("*") if p.is_file())
    print(f"Generated APK packs in {OUT_DIR}: {total_bytes / (1024 * 1024):.2f} MB")


if __name__ == "__main__":
    main()
