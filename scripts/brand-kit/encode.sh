#!/usr/bin/env bash
# Turns the animation frames (exported by render.html) into videos and a GIF.
# Usage: bash scripts/brand-kit/encode.sh <frames-folder>
# The folder holds sombre/0000.png… (transparent background) and clair/0000.png… (light background).
# Requires ffmpeg.
set -euo pipefail
FRAMES="$1"
OUT="$(cd "$(dirname "$0")/../../chartes/6-animation" && pwd)"
FPS=30
Q="-hide_banner -loglevel error -y"

# Dark background, square (Instagram, WhatsApp, presentations)
ffmpeg $Q -f lavfi -i "color=c=#121733:s=1080x1080:r=$FPS" -framerate $FPS -i "$FRAMES/sombre/%04d.png" \
  -filter_complex "[0][1]overlay=shortest=1,format=yuv420p" -c:v libx264 -crf 16 -preset slow -movflags +faststart \
  "$OUT/logo-anime-fond-sombre.mp4"

# Light background, square
ffmpeg $Q -framerate $FPS -i "$FRAMES/clair/%04d.png" \
  -vf "format=yuv420p" -c:v libx264 -crf 16 -preset slow -movflags +faststart \
  "$OUT/logo-anime-fond-clair.mp4"

# Vertical (stories, TikTok, Reels): the logo centred on the dark background
ffmpeg $Q -f lavfi -i "color=c=#121733:s=1080x1920:r=$FPS" -framerate $FPS -i "$FRAMES/sombre/%04d.png" \
  -filter_complex "[0][1]overlay=0:420:shortest=1,format=yuv420p" -c:v libx264 -crf 16 -preset slow -movflags +faststart \
  "$OUT/logo-anime-vertical-1080x1920.mp4"

# Transparent background, for the web (Chrome, Firefox, Edge)
ffmpeg $Q -framerate $FPS -i "$FRAMES/sombre/%04d.png" \
  -c:v libvpx-vp9 -pix_fmt yuva420p -b:v 0 -crf 24 -row-mt 1 -auto-alt-ref 0 \
  "$OUT/logo-anime-transparent.webm"

# Transparent background, for video editing (Premiere, Final Cut, CapCut, After Effects)
ffmpeg $Q -framerate $FPS -i "$FRAMES/sombre/%04d.png" \
  -c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le -qscale:v 9 -vendor apl0 \
  "$OUT/logo-anime-transparent.mov"

# GIF (messages, email): smaller, on the dark background
ffmpeg $Q -f lavfi -i "color=c=#121733:s=1080x1080:r=$FPS" -framerate $FPS -i "$FRAMES/sombre/%04d.png" \
  -filter_complex "[0][1]overlay=shortest=1,fps=20,scale=540:540:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a" \
  "$OUT/logo-anime-fond-sombre.gif"

ls -la "$OUT"
