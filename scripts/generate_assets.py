#!/usr/bin/env python3
"""Generate crisp local PWA icons, seed avatars, sample photo posts, and sample MP4 reels."""

import math
import os
import subprocess
import tempfile
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICONS_DIR = os.path.join(ROOT, "public", "icons")
SEED_DIR = os.path.join(ROOT, "public", "seed")

os.makedirs(ICONS_DIR, exist_ok=True)
os.makedirs(SEED_DIR, exist_ok=True)


def lerp_color(c1, c2, t):
    return tuple(int(c1[i] + (c2[i] - c1[i]) * t) for i in range(3))


def make_gradient(w, h, top_left, mid, bottom_right):
    img = Image.new("RGB", (w, h))
    px = img.load()
    for y in range(h):
        ty = y / max(h - 1, 1)
        for x in range(w):
            tx = x / max(w - 1, 1)
            t = 0.5 * tx + 0.5 * ty
            if t < 0.5:
                px[x, y] = lerp_color(top_left, mid, t * 2.0)
            else:
                px[x, y] = lerp_color(mid, bottom_right, (t - 0.5) * 2.0)
    return img


def draw_app_icon(size, out_path):
    img = make_gradient(size, size, (249, 115, 22), (225, 48, 108), (109, 40, 217))
    draw = ImageDraw.Draw(img)
    pad = int(size * 0.18)
    stroke = max(4, int(size * 0.075))
    radius = int(size * 0.22)
    draw.rounded_rectangle(
        [pad, pad, size - pad, size - pad],
        radius=radius,
        outline=(255, 255, 255),
        width=stroke,
    )
    cx, cy = size // 2, size // 2
    r_lens = int(size * 0.16)
    draw.ellipse(
        [cx - r_lens, cy - r_lens, cx + r_lens, cy + r_lens],
        outline=(255, 255, 255),
        width=stroke,
    )
    dot_x = size - pad - int(size * 0.14)
    dot_y = pad + int(size * 0.14)
    r_dot = max(3, int(size * 0.042))
    draw.ellipse([dot_x - r_dot, dot_y - r_dot, dot_x + r_dot, dot_y + r_dot], fill=(255, 255, 255))
    img.save(out_path, "PNG", optimize=True)


def draw_avatar(filename, c1, c2, c3, initials):
    size = 320
    img = make_gradient(size, size, c1, c2, c3)
    draw = ImageDraw.Draw(img, "RGBA")
    # Soft glow orb
    draw.ellipse([40, 20, 220, 200], fill=(255, 255, 255, 38))
    draw.ellipse([120, 140, 300, 320], fill=(0, 0, 0, 28))
    # Minimal silhouette if default, else stylish badge + initials
    if initials == "VG":
        draw.ellipse([115, 78, 205, 168], fill=(255, 255, 255, 225))
        draw.pieslice([65, 182, 255, 340], 180, 360, fill=(255, 255, 255, 225))
    else:
        try:
            font = ImageFont.truetype("/system/fonts/Roboto-Bold.ttf", 112)
        except Exception:
            font = ImageFont.load_default()
        bbox = draw.textbbox((0, 0), initials, font=font)
        tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
        tx = (size - tw) // 2 - bbox[0]
        ty = (size - th) // 2 - bbox[1]
        draw.text((tx, ty), initials, fill=(255, 255, 255, 245), font=font)

    img.save(os.path.join(SEED_DIR, filename), "PNG", optimize=True)


def draw_sunset_mountains(out_path):
    w, h = 900, 900
    img = make_gradient(w, h, (255, 140, 66), (255, 78, 122), (83, 41, 140))
    draw = ImageDraw.Draw(img, "RGBA")
    # Glowing sun
    draw.ellipse([310, 180, 590, 460], fill=(255, 225, 145, 235))
    draw.ellipse([260, 130, 640, 510], fill=(255, 200, 120, 65))
    # Distant mountains
    draw.polygon([(0, 640), (190, 430), (390, 580), (620, 400), (900, 620), (900, 900), (0, 900)],
                 fill=(58, 26, 94, 215))
    # Foreground hills
    draw.polygon([(0, 740), (260, 590), (540, 720), (770, 560), (900, 670), (900, 900), (0, 900)],
                 fill=(28, 14, 48, 255))
    # Reflection lake shimmer
    for i in range(18):
        y = 755 + i * 8
        half_w = max(12, 120 - i * 5)
        draw.line([(450 - half_w, y), (450 + half_w, y)], fill=(255, 210, 140, 95), width=2)
    img.save(out_path, "JPEG", quality=90)


def draw_neon_city(out_path):
    w, h = 900, 1080
    img = make_gradient(w, h, (15, 23, 42), (30, 27, 75), (88, 28, 135))
    draw = ImageDraw.Draw(img, "RGBA")
    # Bokeh lights
    orbs = [(180, 220, 90, (236, 72, 153, 85)), (690, 260, 110, (56, 189, 248, 85)), (460, 380, 130, (168, 85, 247, 70))]
    for ox, oy, r, col in orbs:
        draw.ellipse([ox - r, oy - r, ox + r, oy + r], fill=col)
    # City buildings
    buildings = [
        (40, 520, 170, 1080), (190, 410, 320, 1080), (340, 310, 510, 1080),
        (530, 450, 680, 1080), (700, 360, 860, 1080),
    ]
    for bx1, by1, bx2, by2 in buildings:
        draw.rectangle([bx1, by1, bx2, by2], fill=(12, 16, 33, 245))
        for wy in range(by1 + 26, 980, 34):
            for wx in range(bx1 + 18, bx2 - 20, 28):
                if (wx + wy) % 3 != 0:
                    col = (250, 204, 21, 185) if (wx * wy) % 2 == 0 else (56, 189, 248, 180)
                    draw.rectangle([wx, wy, wx + 12, wy + 18], fill=col)
    # Neon horizon reflection
    draw.rectangle([0, 990, w, h], fill=(236, 72, 153, 55))
    img.save(out_path, "JPEG", quality=90)


def draw_coffee_aesthetic(out_path):
    w, h = 900, 900
    img = make_gradient(w, h, (254, 243, 199), (253, 230, 138), (217, 119, 6))
    draw = ImageDraw.Draw(img, "RGBA")
    # Table shadow & coaster
    draw.ellipse([215, 225, 705, 715], fill=(120, 53, 15, 45))
    draw.ellipse([200, 200, 700, 700], fill=(255, 251, 235, 255))
    draw.ellipse([235, 235, 665, 665], fill=(245, 245, 244, 255))
    # Coffee cup & handle
    draw.rounded_rectangle([635, 415, 745, 485], radius=28, outline=(255, 251, 235, 255), width=28)
    draw.ellipse([280, 280, 620, 620], fill=(113, 63, 18, 255))
    # Latte heart art
    draw.ellipse([365, 360, 455, 450], fill=(254, 243, 199, 235))
    draw.ellipse([445, 360, 535, 450], fill=(254, 243, 199, 235))
    draw.polygon([(372, 420), (528, 420), (450, 530)], fill=(254, 243, 199, 235))
    # Steam swirls
    for sx in (390, 450, 510):
        draw.arc([sx - 25, 110, sx + 25, 230], 90, 270, fill=(255, 255, 255, 140), width=8)
    img.save(out_path, "JPEG", quality=90)


def draw_abstract_studio(out_path):
    w, h = 900, 900
    img = make_gradient(w, h, (240, 253, 250), (167, 243, 208), (52, 211, 153))
    draw = ImageDraw.Draw(img, "RGBA")
    draw.ellipse([80, 110, 560, 590], fill=(244, 63, 94, 195))
    draw.ellipse([350, 280, 820, 750], fill=(59, 130, 246, 175))
    draw.polygon([(140, 760), (450, 180), (760, 760)], outline=(15, 23, 42, 220), width=18)
    draw.ellipse([380, 410, 520, 550], fill=(250, 204, 21, 235))
    img = img.filter(ImageFilter.SMOOTH)
    img.save(out_path, "JPEG", quality=90)


def draw_coding_desk(out_path):
    w, h = 900, 900
    img = make_gradient(w, h, (17, 24, 39), (31, 41, 55), (15, 118, 110))
    draw = ImageDraw.Draw(img, "RGBA")
    # Monitor frame
    draw.rounded_rectangle([110, 150, 790, 640], radius=28, fill=(10, 15, 28, 255), outline=(94, 234, 212, 180), width=6)
    # Code editor lines
    colors = [(244, 114, 182), (56, 189, 248), (167, 243, 208), (251, 191, 36)]
    for idx in range(11):
        y = 220 + idx * 34
        indent = 160 + ((idx % 3) * 32)
        bar_w = 180 + ((idx * 97) % 340)
        draw.rounded_rectangle([indent, y, min(indent + bar_w, 730), y + 16], radius=8, fill=colors[idx % len(colors)] + (220,))
    # Stand & keyboard
    draw.rectangle([410, 640, 490, 725], fill=(55, 65, 81, 255))
    draw.rounded_rectangle([240, 745, 660, 815], radius=16, fill=(31, 41, 55, 255), outline=(148, 163, 184, 150), width=4)
    img.save(out_path, "JPEG", quality=90)


def draw_golden_beach(out_path):
    w, h = 900, 1080
    img = make_gradient(w, h, (14, 165, 233), (251, 146, 60), (244, 63, 94))
    draw = ImageDraw.Draw(img, "RGBA")
    draw.ellipse([290, 260, 610, 580], fill=(254, 240, 138, 240))
    # Ocean & waves
    draw.rectangle([0, 560, w, 820], fill=(3, 105, 161, 210))
    for i in range(10):
        y = 580 + i * 24
        draw.line([(80 + i * 18, y), (820 - i * 18, y)], fill=(254, 240, 138, 120), width=4)
    # Sandy shore
    draw.polygon([(0, 800), (900, 740), (900, 1080), (0, 1080)], fill=(253, 224, 175, 255))
    img.save(out_path, "JPEG", quality=90)


def make_reel_mp4(out_path, title, subtitle, c1, c2, c3):
    w, h = 540, 960
    fps = 24
    seconds = 4
    total_frames = fps * seconds

    try:
        font_title = ImageFont.truetype("/system/fonts/Roboto-Bold.ttf", 48)
        font_sub = ImageFont.truetype("/system/fonts/Roboto-Regular.ttf", 28)
    except Exception:
        font_title = ImageFont.load_default()
        font_sub = ImageFont.load_default()

    with tempfile.TemporaryDirectory() as tmpdir:
        base_bg = make_gradient(w, h, c1, c2, c3)
        for frame_idx in range(total_frames):
            t = frame_idx / total_frames
            frame = base_bg.copy()
            draw = ImageDraw.Draw(frame, "RGBA")

            # Animated floating bokeh spheres
            for k in range(5):
                angle = t * 2 * math.pi + k * 1.25
                cx = int(w * 0.5 + math.cos(angle) * (120 + k * 25))
                cy = int(h * 0.42 + math.sin(angle * 1.2) * (180 + k * 30))
                r = 55 + k * 22
                draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(255, 255, 255, 36))

            # Pulsing center ring
            ring_r = int(115 + 18 * math.sin(t * 2 * math.pi))
            draw.ellipse(
                [w // 2 - ring_r, h // 2 - 120 - ring_r, w // 2 + ring_r, h // 2 - 120 + ring_r],
                outline=(255, 255, 255, 200),
                width=6,
            )

            # Title & subtitle card
            draw.rounded_rectangle([54, h // 2 + 40, w - 54, h // 2 + 210], radius=28, fill=(0, 0, 0, 95))
            bbox1 = draw.textbbox((0, 0), title, font=font_title)
            tw1 = bbox1[2] - bbox1[0]
            draw.text(((w - tw1) // 2, h // 2 + 72), title, fill=(255, 255, 255, 250), font=font_title)

            bbox2 = draw.textbbox((0, 0), subtitle, font=font_sub)
            tw2 = bbox2[2] - bbox2[0]
            draw.text(((w - tw2) // 2, h // 2 + 142), subtitle, fill=(229, 231, 235, 235), font=font_sub)

            frame.save(os.path.join(tmpdir, f"f_{frame_idx:04d}.png"), "PNG")

        cmd = [
            "ffmpeg",
            "-y",
            "-framerate",
            str(fps),
            "-i",
            os.path.join(tmpdir, "f_%04d.png"),
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "fast",
            "-crf",
            "24",
            "-movflags",
            "+faststart",
            out_path,
        ]
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def main():
    draw_app_icon(192, os.path.join(ICONS_DIR, "icon-192.png"))
    draw_app_icon(512, os.path.join(ICONS_DIR, "icon-512.png"))
    draw_app_icon(180, os.path.join(ICONS_DIR, "apple-touch-icon.png"))

    draw_avatar("avatar_default.png", (100, 116, 139), (71, 85, 105), (51, 65, 85), "VG")
    draw_avatar("avatar_aarav.png", (249, 115, 22), (236, 72, 153), (147, 51, 234), "AC")
    draw_avatar("avatar_priya.png", (236, 72, 153), (168, 85, 247), (59, 130, 246), "PV")
    draw_avatar("avatar_rohan.png", (14, 165, 233), (16, 185, 129), (5, 150, 105), "RT")
    draw_avatar("avatar_neha.png", (244, 63, 94), (251, 146, 60), (234, 179, 8), "NA")
    draw_avatar("avatar_dev.png", (15, 23, 42), (30, 64, 175), (6, 182, 212), "DC")

    draw_sunset_mountains(os.path.join(SEED_DIR, "post_1.jpg"))
    draw_neon_city(os.path.join(SEED_DIR, "post_2.jpg"))
    draw_coffee_aesthetic(os.path.join(SEED_DIR, "post_3.jpg"))
    draw_abstract_studio(os.path.join(SEED_DIR, "post_4.jpg"))
    draw_coding_desk(os.path.join(SEED_DIR, "post_5.jpg"))
    draw_golden_beach(os.path.join(SEED_DIR, "post_6.jpg"))

    make_reel_mp4(
        os.path.join(SEED_DIR, "reel_1.mp4"),
        "Golden Hour Vibes",
        "Shot on VibeGram Reels",
        (249, 115, 22),
        (225, 29, 72),
        (109, 40, 217),
    )
    make_reel_mp4(
        os.path.join(SEED_DIR, "reel_2.mp4"),
        "Night City Lights",
        "Explore & Create",
        (15, 23, 42),
        (37, 99, 235),
        (124, 58, 237),
    )
    print("Generated all icons, avatars, photos, and reels cleanly.")


if __name__ == "__main__":
    main()
