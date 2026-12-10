#!/usr/bin/env bash
set -euo pipefail

sdk_dir="$(cd -- "${1:?Provide a ReXGlue SDK Git checkout}" && pwd)"
output_dir="${2:?Provide a destination for the FFmpeg headers and libraries}"
sdk_rev=509ed5bffcffefbdf77ad7132db8dbc2dd570b32
ffmpeg_rev="$(git -C "$sdk_dir" rev-parse "$sdk_rev:thirdparty/FFmpeg")"
work_dir="$(mktemp -d)"
trap 'rm -rf -- "$work_dir"' EXIT

mkdir -p -- "$output_dir" "$work_dir/source" "$work_dir/build"
output_dir="$(cd -- "$output_dir" && pwd)"
git -C "$sdk_dir/thirdparty/FFmpeg" archive "$ffmpeg_rev" | tar -x -C "$work_dir/source"
# The fork includes a native config.h. Out-of-tree configuration
# generates a fresh one for this target and refuses the native copy.
rm -- "$work_dir/source/config.h"
cd "$work_dir/build"

"$work_dir/source/configure" --prefix="$output_dir" \
    --cc=emcc --cxx=em++ --ar=emar --ranlib=emranlib --nm=emnm \
    --enable-cross-compile --target-os=none --arch=wasm64 --disable-asm --disable-autodetect \
    --disable-programs --disable-doc --disable-network --disable-everything \
    --disable-avdevice --disable-avformat --disable-avfilter --disable-swscale --disable-swresample \
    --disable-postproc --enable-pthreads \
    --enable-decoder=xmaframes,wmapro,wmav2,mp3,mp3float --enable-parser=mpegaudio \
    --extra-cflags='-pthread -sMEMORY64=1' --extra-ldflags='-pthread -sMEMORY64=1' || {
        cp ffbuild/config.log "$output_dir/config.log"
        exit 1
    }
grep -q '^#define CONFIG_XMAFRAMES_DECODER 1$' config.h
make -j4 libavutil/libavutil.a libavcodec/libavcodec.a
make install-headers install-libs

cat > "$work_dir/check-xma.c" <<'C'
#include <libavcodec/avcodec.h>
#include <stdio.h>

int main(void) {
    const AVCodec* decoder = avcodec_find_decoder_by_name("xmaframes");
    if (!decoder) return 1;
    AVCodecContext* context = avcodec_alloc_context3(decoder);
    if (!context) return 1;
    avcodec_free_context(&context);
    puts("FFmpeg wasm64 XMA decoder is available");
    return 0;
}
C
emcc -sMEMORY64=1 -pthread -sENVIRONMENT=node -I "$output_dir/include" \
    "$work_dir/check-xma.c" "$output_dir/lib/libavcodec.a" "$output_dir/lib/libavutil.a" \
    -o "$work_dir/check-xma.cjs"
node "$work_dir/check-xma.cjs"
