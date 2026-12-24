#!/bin/sh
# Render every lichess piece set to 192px PNGs under testdata/pieces/<set>/<wK..bP>.png
set -e
HERE=$(cd "$(dirname "$0")/.." && pwd)
SRC=${PIECE_SRC:-$HERE/../../assets/lila-src/public/piece}
OUT=$HERE/testdata/pieces
mkdir -p "$OUT"
for d in "$SRC"/*/; do
  s=$(basename "$d"); mkdir -p "$OUT/$s"
  for f in "$d"*.svg; do [ -e "$f" ] || continue; b=$(basename "$f" .svg); rsvg-convert -w 192 -h 192 -a "$f" -o "$OUT/$s/$b.png"; done
done
python3 - "$SRC" "$OUT" <<'PY'
import sys, os
from PIL import Image
src, out = sys.argv[1], sys.argv[2]
for s in os.listdir(src):
    for f in os.listdir(os.path.join(src, s)):
        if f.endswith('.webp'):
            Image.open(os.path.join(src, s, f)).convert('RGBA').resize((192,192), Image.LANCZOS).save(os.path.join(out, s, f[:-5] + '.png'))
PY
rsvg-convert -w 1024 -h 1024 "$SRC/../images/board/svg/newspaper.svg" -o "$HERE/testdata/newspaper.png"
echo "rendered to $OUT"
