#!/bin/sh
# Compila boot ROM e core SameBoy in WebAssembly dentro docs/.
set -e
cd "$(dirname "$0")"
ROOT=$PWD

(cd SameBoy && make bootroms CC=clang >/dev/null)
cp SameBoy/build/bin/BootROMs/cgb_boot.bin docs/cgb_boot.bin

VERSION=$(sed -n 's/VERSION := //p' SameBoy/version.mk)
emcc -O3 -flto -std=gnu11 -D_GNU_SOURCE -DGB_INTERNAL \
  -DGB_DISABLE_TIMEKEEPING -DGB_DISABLE_REWIND -DGB_DISABLE_DEBUGGER -DGB_DISABLE_CHEATS \
  -DGB_VERSION="\"$VERSION\"" -DGB_COPYRIGHT_YEAR='"2026"' \
  -Wno-everything -I SameBoy -include src/pltime.h \
  SameBoy/Core/gb.c SameBoy/Core/sgb.c SameBoy/Core/apu.c SameBoy/Core/memory.c \
  SameBoy/Core/mbc.c SameBoy/Core/timing.c SameBoy/Core/display.c SameBoy/Core/camera.c \
  SameBoy/Core/sm83_cpu.c SameBoy/Core/joypad.c SameBoy/Core/save_state.c \
  SameBoy/Core/random.c SameBoy/Core/rumble.c \
  src/core.c \
  -s MODULARIZE=1 -s EXPORT_NAME=createCore -s ENVIRONMENT=web,node \
  -s ALLOW_MEMORY_GROWTH=1 -s FILESYSTEM=0 \
  -s EXPORTED_RUNTIME_METHODS=HEAPU8,HEAP16 \
  -o docs/core.js
ls -la docs/core.js docs/core.wasm
