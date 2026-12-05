#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_MAIN="$SCRIPT_DIR/app/src/main"
ANDROID_JAR="${ANDROID_JAR:-$HOME/.android-sdk/android-35/android.jar}"
KEYSTORE="${KEYSTORE:-$HOME/.android-sdk/pixgram-owner.jks}"
OUT_DIR="$PROJECT_ROOT/dist"
OUT_APK="$OUT_DIR/PixGram-Owner-v5.0.03.apk"

if [ ! -f "$ANDROID_JAR" ]; then
  echo "Error: android.jar not found at $ANDROID_JAR" >&2
  exit 1
fi

BUILD_DIR="$(mktemp -d "${TMPDIR:-/tmp}/pixgram-owner-apk-XXXXXX")"
trap 'rm -rf "$BUILD_DIR"' EXIT

RES_ZIP="$BUILD_DIR/res.zip"
GEN_JAVA="$BUILD_DIR/gen"
CLASSES_DIR="$BUILD_DIR/classes"
DEX_DIR="$BUILD_DIR/dex"
BASE_APK="$BUILD_DIR/base.apk"
UNALIGNED_APK="$BUILD_DIR/unaligned.apk"

mkdir -p "$GEN_JAVA" "$CLASSES_DIR" "$DEX_DIR" "$OUT_DIR"

echo "[1/4] Compiling resources with aapt2..."
aapt2 compile --dir "$APP_MAIN/res" -o "$RES_ZIP"

echo "[2/4] Linking resources & generating R.java..."
aapt2 link \
  -o "$BASE_APK" \
  -I "$ANDROID_JAR" \
  --manifest "$APP_MAIN/AndroidManifest.xml" \
  --java "$GEN_JAVA" \
  --min-sdk-version 24 \
  --target-sdk-version 35 \
  --version-code 4 \
  --version-name "5.0.03" \
  "$RES_ZIP"

echo "[3/4] Compiling OwnerActivity Java sources..."
mapfile -t JAVA_FILES < <(find "$APP_MAIN/java" "$GEN_JAVA" -name '*.java')
javac --release 17 -cp "$ANDROID_JAR" -d "$CLASSES_DIR" "${JAVA_FILES[@]}"

echo "[4/4] Converting to classes.dex and signing PixGram-Owner-v5.0.03.apk..."
mapfile -t CLASS_FILES < <(find "$CLASSES_DIR" -name '*.class')
d8 --release --min-api 24 --lib "$ANDROID_JAR" --output "$DEX_DIR" "${CLASS_FILES[@]}"

python3 - "$BASE_APK" "$DEX_DIR/classes.dex" "$UNALIGNED_APK" <<'PYEOF'
import struct, sys, zipfile, zlib
base_apk, dex_path, out_apk = sys.argv[1], sys.argv[2], sys.argv[3]
STORE_EXTS = (".png", ".webp")

def write_entry(fout, central_records, arcname: str, data: bytes, store_raw: bool):
    fn_bytes = arcname.encode("utf-8")
    compress_type = zipfile.ZIP_STORED if store_raw else zipfile.ZIP_DEFLATED
    if compress_type == zipfile.ZIP_DEFLATED:
        comp = zlib.compressobj(6, zlib.DEFLATED, -zlib.MAX_WBITS)
        payload = comp.compress(data) + comp.flush()
    else:
        payload = data
    crc = zlib.crc32(data) & 0xFFFFFFFF
    local_offset = fout.tell()
    extra = b""
    if store_raw:
        data_start = local_offset + 30 + len(fn_bytes)
        pad = (4 - (data_start % 4)) % 4
        if pad > 0:
            extra = b"\x00" * pad
    fout.write(struct.pack("<IHHHHHIIIHH", 0x04034B50, 20, 0x0800, compress_type, 0, 0, crc, len(payload), len(data), len(fn_bytes), len(extra)))
    fout.write(fn_bytes)
    fout.write(extra)
    fout.write(payload)
    central_records.append((fn_bytes, compress_type, crc, len(payload), len(data), local_offset))

with open(out_apk, "wb") as fout:
    central_records = []
    with zipfile.ZipFile(base_apk, "r") as zin:
        for info in zin.infolist():
            data = zin.read(info.filename)
            store_raw = info.filename == "resources.arsc" or info.filename.endswith(STORE_EXTS)
            write_entry(fout, central_records, info.filename, data, store_raw)
    with open(dex_path, "rb") as f:
        write_entry(fout, central_records, "classes.dex", f.read(), False)
    cd_offset = fout.tell()
    for fn_bytes, compress_type, crc, csize, usize, l_off in central_records:
        fout.write(struct.pack("<IHHHHHHIIIHHHHHII", 0x02014B50, 20, 20, 0x0800, compress_type, 0, 0, crc, csize, usize, len(fn_bytes), 0, 0, 0, 0, 0, l_off))
        fout.write(fn_bytes)
    cd_size = fout.tell() - cd_offset
    fout.write(struct.pack("<IHHHHIIH", 0x06054B50, 0, 0, len(central_records), len(central_records), cd_size, cd_offset, 0))
PYEOF

if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -alias pixgramowner \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -storepass pixgramownerpass \
    -keypass pixgramownerpass \
    -dname "CN=PixGramOwner, OU=Owner, O=PixGram, L=Aligarh, ST=UP, C=IN" >/dev/null 2>&1
fi

apksigner sign \
  --ks "$KEYSTORE" \
  --ks-key-alias pixgramowner \
  --ks-pass pass:pixgramownerpass \
  --key-pass pass:pixgramownerpass \
  --out "$OUT_APK" \
  "$UNALIGNED_APK"

apksigner verify --verbose "$OUT_APK"
rm -f "$SCRIPT_DIR"/PixGram-Owner-v*.apk
cp "$OUT_APK" "$SCRIPT_DIR/PixGram-Owner-v5.0.03.apk"
ls -lh "$OUT_APK" "$SCRIPT_DIR/PixGram-Owner-v5.0.03.apk"
