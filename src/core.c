// Ponte tra SameBoy e JavaScript.
#include <string.h>
#include <stdlib.h>
#include <emscripten/emscripten.h>
#include "Core/gb.h"

#define W 160
#define H 144
#define AUDIO_CAP 16384

static GB_gameboy_t *gb;
static uint32_t pixels[W * H];
static int16_t audio[AUDIO_CAP * 2];
static unsigned audio_len;
static uint8_t *rom_buf, *boot_buf;
static size_t boot_size;

static uint32_t rgb_encode(GB_gameboy_t *g, uint8_t r, uint8_t gg, uint8_t b)
{
    return 0xFF000000u | (b << 16) | (gg << 8) | r; // RGBA in memoria
}

static void on_sample(GB_gameboy_t *g, GB_sample_t *s)
{
    if (audio_len >= AUDIO_CAP) return;
    audio[audio_len * 2] = s->left;
    audio[audio_len * 2 + 1] = s->right;
    audio_len++;
}

static void on_boot_rom(GB_gameboy_t *g, GB_boot_rom_t type)
{
    if (boot_buf) GB_load_boot_rom_from_buffer(g, boot_buf, boot_size);
}

EMSCRIPTEN_KEEPALIVE uint8_t *pl_alloc(size_t size) { return malloc(size); }
EMSCRIPTEN_KEEPALIVE void pl_free(void *p) { free(p); }

// boot e rom: buffer allocati con pl_alloc, la proprietà passa al core
EMSCRIPTEN_KEEPALIVE int pl_init(uint8_t *boot, size_t bsize, uint8_t *rom, size_t rsize, unsigned sample_rate)
{
    if (gb) { GB_free(gb); GB_dealloc(gb); }
    free(boot_buf); free(rom_buf);
    boot_buf = boot; boot_size = bsize; rom_buf = rom;

    gb = GB_alloc();
    GB_init(gb, GB_MODEL_CGB_E);
    GB_set_boot_rom_load_callback(gb, on_boot_rom);
    GB_set_pixels_output(gb, pixels);
    GB_set_rgb_encode_callback(gb, rgb_encode);
    GB_set_color_correction_mode(gb, GB_COLOR_CORRECTION_MODERN_BALANCED);
    GB_set_border_mode(gb, GB_BORDER_NEVER);
    GB_set_sample_rate(gb, sample_rate);
    GB_set_highpass_filter_mode(gb, GB_HIGHPASS_ACCURATE);
    GB_apu_set_sample_callback(gb, on_sample);
    GB_set_rtc_mode(gb, GB_RTC_MODE_SYNC_TO_HOST);
    GB_load_boot_rom_from_buffer(gb, boot_buf, boot_size);
    GB_load_rom_from_buffer(gb, rom_buf, rsize);
    GB_reset(gb);
    return 0;
}

EMSCRIPTEN_KEEPALIVE void pl_set_keys(unsigned mask)
{
    // bit: 0 destra, 1 sinistra, 2 su, 3 giù, 4 A, 5 B, 6 select, 7 start (ordine GB_key_t)
    for (unsigned i = 0; i < 8; i++) GB_set_key_state(gb, (GB_key_t)i, (mask >> i) & 1);
}

EMSCRIPTEN_KEEPALIVE void pl_run_frame(void) { GB_run_frame(gb); }

EMSCRIPTEN_KEEPALIVE uint32_t *pl_pixels(void) { return pixels; }
EMSCRIPTEN_KEEPALIVE int16_t *pl_audio(void) { return audio; }
EMSCRIPTEN_KEEPALIVE unsigned pl_audio_len(void) { return audio_len; }
EMSCRIPTEN_KEEPALIVE void pl_audio_clear(void) { audio_len = 0; }

EMSCRIPTEN_KEEPALIVE int pl_save_size(void) { return GB_save_battery_size(gb); }
EMSCRIPTEN_KEEPALIVE int pl_save_write(uint8_t *buf, size_t size) { return GB_save_battery_to_buffer(gb, buf, size); }
EMSCRIPTEN_KEEPALIVE void pl_save_load(uint8_t *buf, size_t size) { GB_load_battery_from_buffer(gb, buf, size); }
EMSCRIPTEN_KEEPALIVE int pl_save_dirty(void) { return GB_get_battery_dirty(gb); }
EMSCRIPTEN_KEEPALIVE void pl_save_clean(void) { GB_clear_battery_dirty(gb); }
