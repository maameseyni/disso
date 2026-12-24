#!/usr/bin/env bash
# Transforme les images de l'animation (exportées par render.html, 2160 x 2160) en vidéos et en GIF,
# et prépare l'aperçu de lien en JPEG (WhatsApp ignore les aperçus trop lourds).
# Usage : bash scripts/brand-kit/encode.sh <dossier-des-images>
# Le dossier contient sombre/0000.png… (fond transparent) et clair/0000.png… (fond clair). Demande ffmpeg.
set -euo pipefail
FRAMES="$1"
OUT="$(cd "$(dirname "$0")/../../chartes/6-animation" && pwd)"
SOCIAL="$OUT/../5-reseaux-sociaux"
FPS=30
Q="-hide_banner -loglevel error -y"
X264="-c:v libx264 -crf 15 -preset medium -movflags +faststart"
DARK="$FRAMES/sombre/%04d.png"
pids=()

# Fond sombre, carré 4K (Instagram, WhatsApp, présentations)
ffmpeg $Q -f lavfi -i "color=c=#121733:s=2160x2160:r=$FPS" -framerate $FPS -i "$DARK" \
  -filter_complex "[0][1]overlay=shortest=1,format=yuv420p" $X264 "$OUT/logo-anime-fond-sombre.mp4" & pids+=($!)

# Fond clair, carré 4K
ffmpeg $Q -framerate $FPS -i "$FRAMES/clair/%04d.png" -vf "format=yuv420p" $X264 "$OUT/logo-anime-fond-clair.mp4" & pids+=($!)

# Vertical 4K (stories, TikTok, Reels) : le logo centré sur le fond sombre
ffmpeg $Q -f lavfi -i "color=c=#121733:s=2160x3840:r=$FPS" -framerate $FPS -i "$DARK" \
  -filter_complex "[0][1]overlay=0:840:shortest=1,format=yuv420p" $X264 "$OUT/logo-anime-vertical-2160x3840.mp4" & pids+=($!)
for p in "${pids[@]}"; do wait "$p"; done; pids=()

# Fond transparent, pour le web (Chrome, Firefox, Edge)
ffmpeg $Q -framerate $FPS -i "$DARK" -vf "scale=1080:1080:flags=lanczos" \
  -c:v libvpx-vp9 -pix_fmt yuva420p -b:v 0 -crf 20 -row-mt 1 -auto-alt-ref 0 "$OUT/logo-anime-transparent.webm" & pids+=($!)

# Fond transparent, pour le montage (Premiere, Final Cut, CapCut, After Effects)
ffmpeg $Q -framerate $FPS -i "$DARK" -vf "scale=1080:1080:flags=lanczos" \
  -c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le -qscale:v 9 -vendor apl0 "$OUT/logo-anime-transparent.mov" & pids+=($!)

# GIF (messages, e-mail) : plus petit, sur fond sombre
ffmpeg $Q -f lavfi -i "color=c=#121733:s=2160x2160:r=$FPS" -framerate $FPS -i "$DARK" \
  -filter_complex "[0][1]overlay=shortest=1,fps=20,scale=720:720:flags=lanczos,split[a][b];[a]palettegen=max_colors=160:stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a" \
  "$OUT/logo-anime-fond-sombre.gif" & pids+=($!)

ffmpeg $Q -i "$SOCIAL/apercu-de-lien-1200x630.png" -pix_fmt yuvj444p -q:v 2 "$SOCIAL/apercu-de-lien-1200x630.jpg" & pids+=($!)
for p in "${pids[@]}"; do wait "$p"; done

ls -la "$OUT"
