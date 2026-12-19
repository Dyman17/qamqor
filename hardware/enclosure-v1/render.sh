#!/bin/sh
# Renders PNGs into render/. Usage: OPENSCAD=<path to openscad.com> sh render.sh
OSC="${OPENSCAD:-openscad}"
cd "$(dirname "$0")"
for v in cow sheep; do
  r() { "$OSC" -D "variant=\"$v\"" -D "part=\"$1\"" -o "render/$v-$2.png" --imgsize=1500,900 --camera="$3" --colorscheme=Tomorrow qamqor_collar_v1.scad >/dev/null 2>&1; }
  r assembly  closed     0,0,16,60,0,30,380
  r exploded  exploded   0,0,16,60,0,28,420
  r section   section    0,0,18,80,0,0,330
  r section_y section_y  0,0,18,80,0,270,300
  r assembly  underside  0,0,16,-120,0,30,380
  r plate     plate      0,0,0,0,0,0,640
  r closed_saddle   closed-saddle   0,0,5,60,0,30,440
  r exploded_saddle exploded-saddle 0,0,0,60,0,28,520
  r section_saddle  section-saddle   0,0,0,80,0,0,360
done
