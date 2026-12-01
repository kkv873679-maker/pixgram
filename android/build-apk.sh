#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_MAIN="$SCRIPT_DIR/app/src/main"
ANDROID_JAR="${ANDROID_JAR:-$HOME/.android-sdk/android-35/android.jar}"
KEYSTORE="${KEYSTORE:-$HOME/.android-sdk/pixgram-debug.jks}"
OUT_DIR="$PROJECT_ROOT/dist"
OUT_APK="$OUT_DIR/PixGram-v5.apk"

if [ ! -f "$ANDROID_JAR" ]; then
  echo "Error: android.jar not found at $ANDROID_JAR" >&2
  exit 1
fi

BUILD_DIR="$(mktemp -d "${TMPDIR:-/tmp}/pixgram-apk-XXXXXX")"
trap 'rm -rf "$BUILD_DIR"' EXIT

RES_ZIP="$BUILD_DIR/res.zip"
GEN_JAVA="$BUILD_DIR/gen"
CLASSES_DIR="$BUILD_DIR/classes"
DEX_DIR="$BUILD_DIR/dex"
BASE_APK="$BUILD_DIR/base.apk"
UNALIGNED_APK="$BUILD_DIR/unaligned.apk"
ALIGNED_APK="$BUILD_DIR/aligned.apk"

mkdir -p "$GEN_JAVA" "$CLASSES_DIR" "$DEX_DIR" "$OUT_DIR"

echo "[1/5] Compiling resources with aapt2..."
aapt2 compile --dir "$APP_MAIN/res" -o "$RES_ZIP"

echo "[2/5] Linking resources & generating R.java..."
aapt2 link \
  -o "$BASE_APK" \
  -I "$ANDROID_JAR" \
  --manifest "$APP_MAIN/AndroidManifest.xml" \
  --java "$GEN_JAVA" \
  --min-sdk-version 24 \
  --target-sdk-version 35 \
  --version-code 6 \
  --version-name "5.0.1" \
  "$RES_ZIP"

echo "[3/5] Compiling Java sources..."
mapfile -t JAVA_FILES < <(find "$APP_MAIN/java" "$GEN_JAVA" -name '*.java')
javac --release 17 -cp "$ANDROID_JAR" -d "$CLASSES_DIR" "${JAVA_FILES[@]}"

echo "[4/5] Converting bytecode to classes.dex with d8..."
mapfile -t CLASS_FILES < <(find "$CLASSES_DIR" -name '*.class')
d8 --release --min-api 24 --lib "$ANDROID_JAR" --output "$DEX_DIR" "${CLASS_FILES[@]}"

echo "[5/5] Repacking, 4-byte aligning, and signing APK..."
cp "$BASE_APK" "$UNALIGNED_APK"
python3 - "$BASE_APK" "$DEX_DIR/classes.dex" "$ALIGNED_APK" <<'PYEOF'
import struct
import sys
import zipfile

base_apk, dex_path, out_apk = sys.argv[1], sys.argv[2], sys.argv[3]

with open(dex_path, "rb") as f:
    dex_bytes = f.read()

entries = []
with zipfile.ZipFile(base_apk, "r") as zin:
    for info in zin.infolist():
        data = zin.read(info.filename)
        store_raw = info.filename == "resources.arsc" or info.filename.endswith(".png")
        entries.append((info.filename, data, store_raw))

entries.append(("classes.dex", dex_bytes, False))

# Write zip ensuring 4-byte alignment for all STORED entries (required by Android 11+)
with open(out_apk, "wb") as fout:
    central_records = []
    for filename, data, store_raw in entries:
        fn_bytes = filename.encode("utf-8")
        compress_type = zipfile.ZIP_STORED if store_raw else zipfile.ZIP_DEFLATED
        if compress_type == zipfile.ZIP_DEFLATED:
            import zlib
            comp = zlib.compressobj(9, zlib.DEFLATED, -zlib.MAX_WBITS)
            payload = comp.compress(data) + comp.flush()
        else:
            payload = data

        crc = zipfile.crc32(data) & 0xFFFFFFFF
        local_offset = fout.tell()

        extra = b""
        if store_raw:
            # Local header size before extra is 30 + len(fn_bytes)
            data_start = local_offset + 30 + len(fn_bytes)
            pad = (4 - (data_start % 4)) % 4
            if pad > 0:
                extra = b"\x00" * pad

        local_hdr = struct.pack(
            "<IHHHHHIIIHH",
            0x04034B50,
            20,
            0x0800,
            compress_type,
            0,
            0,
            crc,
            len(payload),
            len(data),
            len(fn_bytes),
            len(extra),
        )
        fout.write(local_hdr)
        fout.write(fn_bytes)
        fout.write(extra)
        fout.write(payload)

        central_records.append((
            fn_bytes,
            compress_type,
            crc,
            len(payload),
            len(data),
            local_offset,
        ))

    cd_offset = fout.tell()
    for fn_bytes, compress_type, crc, csize, usize, l_off in central_records:
        cd_hdr = struct.pack(
            "<IHHHHHHIIIHHHHHII",
            0x02014B50,
            20,
            20,
            0x0800,
            compress_type,
            0,
            0,
            crc,
            csize,
            usize,
            len(fn_bytes),
            0,
            0,
            0,
            0,
            0,
            l_off,
        )
        fout.write(cd_hdr)
        fout.write(fn_bytes)

    cd_size = fout.tell() - cd_offset
    eocd = struct.pack(
        "<IHHHHIIH",
        0x06054B50,
        0,
        0,
        len(central_records),
        len(central_records),
        cd_size,
        cd_offset,
        0,
    )
    fout.write(eocd)
PYEOF

if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -alias pixgram \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -storepass pixgrampass \
    -keypass pixgrampass \
    -dname "CN=PixGram, OU=Mobile, O=PixGram, L=Aligarh, ST=UP, C=IN" >/dev/null 2>&1
fi

apksigner sign \
  --ks "$KEYSTORE" \
  --ks-key-alias pixgram \
  --ks-pass pass:pixgrampass \
  --key-pass pass:pixgrampass \
  --out "$OUT_APK" \
  "$ALIGNED_APK"

apksigner verify --verbose "$OUT_APK"
ls -lh "$OUT_APK"
