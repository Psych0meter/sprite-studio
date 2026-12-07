#!/usr/bin/env bash
# pxtransition.sh: the frames of an animation between two sprites. The frames
# are computed (pxtool.py morph: the shape moves from one sprite to the other,
# the colours switch in a dither pattern, only the sprites' own colours
# appear). With --refine, the model redraws each frame in between to make it
# look drawn (pxmake.sh, a low denoise, the same seed for every frame).
# Writes in the output folder: <name>_s00.png ... (the frames, the first and
# the last are the two sprites), transition.png (all the frames in one row: a
# sprite sheet), transition.json (frame size, count, fps, play order: what a
# game engine needs to cut the sheet) and transition.gif (the animation).
#
#   pxtransition.sh --from small_red_1.png --to large_red_2.png --frames 6
#   pxtransition.sh --from a.png --to b.png --frames 8 --loop pingpong --fps 12
#   pxtransition.sh --from a.png --to b.png --refine units --group red --kind small
#
# Options:
#   --from FILE      the first sprite (a path)                       (required)
#   --to FILE        the last sprite (a path)                        (required)
#   --frames N       frames between the two, 1 to 64                 [6]
#   --ease E         linear, in, out or inout: how the change speeds up [inout]
#   --mode M         morph (the shape moves), dissolve (the shapes are cut as
#                    they are), flow (the pixels move) or parts (the sprites
#                    are cut in pieces that move as bodies)          [morph]
#   --pieces N       parts only: pieces each sprite is cut in, 2 to 24 [10]
#   --symmetric      flow and parts: plan the left half and mirror it, so both
#                    sides move alike (for sprites symmetric left to right)
#   --follow F       flow and parts, 0 to 1: how much a piece looks for the same
#                    colour rather than the nearest place            [0.3]
#   --anchor A       center, or bottom (both sprites stand on the same line) [center]
#   --size PX        square frame size (default: the sprites' largest side, up to 8)
#   --fps N          frames per second of the gif and the json       [10]
#   --loop L         loop, pingpong (there and back) or none         [loop]
#   --refine MODEL   redraw the frames in between with this model (needs ComfyUI)
#   --lora FILE      the LoRA to redraw with (a file in ComfyUI's models/loras) [the model's own]
#   --strength N     how strongly the LoRA acts                      [1.0]
#   --group G --kind K --extra "TEXT"   what the redrawn sprites are (with --refine)
#   --denoise D      how far the model may change a frame            [0.35]
#   --seed N         the seed shared by every redrawn frame          [random]
#   --name ID        name of the frame files                         [transition]
#   --out DIR        folder for this job (default $PX_OUTPUT/<name>_<date>)
#
# Environment: those of pxmake.sh (with --refine); PX_OUTPUT.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SG_DATA="${SG_DATA:-$HOME/sprites}"
PX_OUTPUT="${PX_OUTPUT:-$SG_DATA/output}"
export PX_OUTPUT
PX_TOOL="$HERE/pxtool.py"

from="" to="" frames=6 ease=inout mode=morph follow=0.3 pieces=10 symmetric="" anchor=center size="" fps=10 loop=loop
refine="" lora="" strength="" group="" kind="" extra="" denoise=0.35 seed="" name=transition out=""
while [ $# -gt 0 ]; do
	case "$1" in
	--from) from="$2"; shift 2 ;;
	--to) to="$2"; shift 2 ;;
	--frames) frames="$2"; shift 2 ;;
	--ease) ease="$2"; shift 2 ;;
	--mode) mode="$2"; shift 2 ;;
	--follow) follow="$2"; shift 2 ;;
	--pieces) pieces="$2"; shift 2 ;;
	--symmetric) symmetric=1; shift ;;
	--anchor) anchor="$2"; shift 2 ;;
	--size) size="$2"; shift 2 ;;
	--fps) fps="$2"; shift 2 ;;
	--loop) loop="$2"; shift 2 ;;
	--refine) refine="$2"; shift 2 ;;
	--lora) lora="$2"; shift 2 ;;
	--strength) strength="$2"; shift 2 ;;
	--group) group="$2"; shift 2 ;;
	--kind) kind="$2"; shift 2 ;;
	--extra) extra="$2"; shift 2 ;;
	--denoise) denoise="$2"; shift 2 ;;
	--seed) seed="$2"; shift 2 ;;
	--name) name="$2"; shift 2 ;;
	--out) out="$2"; shift 2 ;;
	-h | --help) sed -n '2,42p' "$0"; exit 0 ;;
	*) echo "unknown option: $1" >&2; exit 2 ;;
	esac
done
[ -f "$from" ] || { echo "--from: a sprite file is required" >&2; exit 2; }
[ -f "$to" ] || { echo "--to: a sprite file is required" >&2; exit 2; }
if [ -n "$refine" ] && [ -z "$group" ]; then echo "--refine needs --group" >&2; exit 2; fi
[ -z "$lora" ] || export PX_LORA="$lora"
[ -z "$strength" ] || export PX_LORA_STRENGTH="$strength"

job="${out:-$PX_OUTPUT/${name}_$(date +%Y%m%d-%H%M%S)}"
mkdir -p "$job/morph"
side="$(python3 -W ignore "$PX_TOOL" morph "$from" "$to" "$job/morph" --frames "$frames" --ease "$ease" \
	--mode "$mode" --follow "$follow" --pieces "$pieces" ${symmetric:+--symmetric} --anchor "$anchor" ${size:+--side "$size"})"
cp "$from" "$job/orig.png"
{
	echo "kind=transition name=$name from=$(basename "$from") to=$(basename "$to") frames=$frames ease=$ease mode=$mode follow=$follow pieces=$pieces symmetric=${symmetric:-0} anchor=$anchor side=$side fps=$fps loop=$loop refine=${refine:-none} lora=${lora:-default} strength=${strength:-1.0} group=${group:-none} denoise=${denoise} seed=${seed:-random}"
} | tee "$job/job.txt"

if [ -n "$refine" ]; then
	mkdir -p "$job/frames"
	seed="${seed:-$((RANDOM * 32768 + RANDOM))}"
	last=$((frames + 1))
	for i in $(seq 1 "$frames"); do
		n="$(printf '%02d' "$i")"
		echo "=== [$i/$frames] frame $n"
		sub="$job/refine_$n"
		if "$HERE/pxmake.sh" --model "$refine" --group "$group" ${kind:+--kind "$kind"} ${extra:+--extra "$extra"} \
			--init "$job/morph/frame_$n.png" --denoise "$denoise" --size "$side" --mirror none --fill 0 \
			-n 1 --seed "$seed" --name frame --out "$sub"; then
			res="$(find "$sub" -maxdepth 1 -name 'frame_s*.png' | sort | head -1)"
			[ -n "$res" ] && cp "$res" "$job/frames/frame_$n.png"
		else
			echo "frame $n kept as computed (the model failed)"
		fi
	done
	echo "frames 00 and $(printf '%02d' "$last") are the two sprites, untouched"
fi

python3 -W ignore "$PX_TOOL" transition-build "$job" --name "$name" --fps "$fps" --loop "$loop"
touch "$job/.done"
echo "done: $job"
