// Ponte tra SameBoy e JavaScript: fino a due console, collegabili col cavo link.
#include <string.h>
#include <stdlib.h>
#include <emscripten/emscripten.h>
#include "Core/gb.h"

#define W 160
#define H 144
#define AUDIO_CAP 16384
#define FRAME_TICKS 140448 // un frame in tick da 8 MHz (70224 cicli CPU), uguale anche in double speed

typedef struct {
    GB_gameboy_t *gb;
    uint32_t work[W * H];   // dove SameBoy disegna
    uint32_t front[W * H];  // ultimo frame completo
    int16_t audio[AUDIO_CAP * 2];
    unsigned audio_len;
    bool send_bit;          // bit che questa console sta inviando sul cavo
    int ticks;              // tick avanzati nel frame corrente
} console_t;

static console_t con[2];
static double virt_base = -1; // < 0: ora reale; altrimenti secondi Unix all'inizio della sessione online
static uint64_t frame_no;     // frame emulati dall'inizio della sessione

time_t pl_time(time_t *t)
{
    time_t v = virt_base < 0 ? (time)(NULL) : (time_t)(virt_base + frame_no * 70224 / 4194304);
    if (t) *t = v;
    return v;
}
static bool linked;
static uint8_t *boot_buf;
static size_t boot_size;

static console_t *of(GB_gameboy_t *g) { return (console_t *)GB_get_user_data(g); }
static console_t *other(GB_gameboy_t *g) { return of(g) == &con[0] ? &con[1] : &con[0]; }

static uint32_t rgb_encode(GB_gameboy_t *g, uint8_t r, uint8_t gg, uint8_t b)
{
    return 0xFF000000u | (b << 16) | (gg << 8) | r; // RGBA in memoria
}

static void on_vblank(GB_gameboy_t *g, GB_vblank_type_t type)
{
    if (type == GB_VBLANK_TYPE_REPEAT) return; // lo schermo tiene il frame precedente
    console_t *c = of(g);
    memcpy(c->front, c->work, sizeof(c->front));
}

static void on_sample(GB_gameboy_t *g, GB_sample_t *s)
{
    console_t *c = of(g);
    if (c->audio_len >= AUDIO_CAP) return;
    c->audio[c->audio_len * 2] = s->left;
    c->audio[c->audio_len * 2 + 1] = s->right;
    c->audio_len++;
}

static void on_boot_rom(GB_gameboy_t *g, GB_boot_rom_t type)
{
    if (boot_buf) GB_load_boot_rom_from_buffer(g, boot_buf, boot_size);
}

// Cavo link (come libretro.c): all'inizio di ogni bit si memorizza cosa si invia,
// alla fine si scambiano i bit con l'altra console.
static void serial_start(GB_gameboy_t *g, bool bit) { of(g)->send_bit = bit; }
static bool serial_end(GB_gameboy_t *g)
{
    GB_gameboy_t *o = other(g)->gb;
    bool ret = GB_serial_get_data_bit(o);
    GB_serial_set_data_bit(o, of(g)->send_bit);
    return ret;
}

static void apply_link(void)
{
    for (int i = 0; i < 2; i++) {
        if (!con[i].gb) continue;
        GB_set_serial_transfer_bit_start_callback(con[i].gb, linked ? serial_start : NULL);
        GB_set_serial_transfer_bit_end_callback(con[i].gb, linked ? serial_end : NULL);
    }
}

EMSCRIPTEN_KEEPALIVE uint8_t *pl_alloc(size_t size) { return malloc(size); }
EMSCRIPTEN_KEEPALIVE void pl_free(void *p) { free(p); }

// Boot ROM condivisa: il buffer passa al core.
EMSCRIPTEN_KEEPALIVE void pl_set_boot(uint8_t *boot, size_t size)
{
    free(boot_buf);
    boot_buf = boot; boot_size = size;
}

// Accende la console i con la ROM data (il buffer resta del chiamante).
EMSCRIPTEN_KEEPALIVE int pl_init(int i, const uint8_t *rom, size_t rsize, unsigned sample_rate)
{
    console_t *c = &con[i];
    if (c->gb) { GB_free(c->gb); GB_dealloc(c->gb); }
    memset(c, 0, sizeof(*c));
    c->gb = GB_alloc();
    GB_init(c->gb, GB_MODEL_CGB_E);
    GB_set_user_data(c->gb, c);
    GB_set_boot_rom_load_callback(c->gb, on_boot_rom);
    GB_set_pixels_output(c->gb, c->work);
    GB_set_rgb_encode_callback(c->gb, rgb_encode);
    GB_set_vblank_callback(c->gb, on_vblank);
    GB_set_color_correction_mode(c->gb, GB_COLOR_CORRECTION_MODERN_BALANCED);
    GB_set_border_mode(c->gb, GB_BORDER_NEVER);
    GB_set_sample_rate(c->gb, sample_rate);
    GB_set_highpass_filter_mode(c->gb, GB_HIGHPASS_ACCURATE);
    GB_apu_set_sample_callback(c->gb, on_sample);
    GB_set_rtc_mode(c->gb, GB_RTC_MODE_SYNC_TO_HOST);
    GB_load_boot_rom_from_buffer(c->gb, boot_buf, boot_size);
    GB_load_rom_from_buffer(c->gb, rom, rsize);
    GB_reset(c->gb);
    apply_link();
    return 0;
}

EMSCRIPTEN_KEEPALIVE void pl_close(int i)
{
    console_t *c = &con[i];
    if (!c->gb) return;
    GB_free(c->gb); GB_dealloc(c->gb);
    c->gb = NULL;
}

EMSCRIPTEN_KEEPALIVE void pl_set_link(int on)
{
    linked = on;
    apply_link();
}

EMSCRIPTEN_KEEPALIVE void pl_set_keys(int i, unsigned mask)
{
    // bit: 0 destra, 1 sinistra, 2 su, 3 giù, 4 A, 5 B, 6 select, 7 start (ordine GB_key_t)
    for (unsigned k = 0; k < 8; k++) GB_set_key_state(con[i].gb, (GB_key_t)k, (mask >> k) & 1);
}

// Avanza di un frame a durata fissa. Con due console accese le fa avanzare
// a turno, tenendole allineate entro un'istruzione (come libretro.c).
EMSCRIPTEN_KEEPALIVE void pl_run_frame(void)
{
    frame_no++;
    console_t *a = &con[0], *b = &con[1];
    if (!b->gb) {
        while (a->ticks < FRAME_TICKS) a->ticks += GB_run(a->gb);
        a->ticks -= FRAME_TICKS;
        return;
    }
    if (!a->gb) {
        while (b->ticks < FRAME_TICKS) b->ticks += GB_run(b->gb);
        b->ticks -= FRAME_TICKS;
        return;
    }
    while (a->ticks < FRAME_TICKS || b->ticks < FRAME_TICKS) {
        if (a->ticks <= b->ticks) a->ticks += GB_run(a->gb);
        else b->ticks += GB_run(b->gb);
    }
    a->ticks -= FRAME_TICKS;
    b->ticks -= FRAME_TICKS;
}

EMSCRIPTEN_KEEPALIVE uint32_t *pl_pixels(int i) { return con[i].front; }
EMSCRIPTEN_KEEPALIVE int16_t *pl_audio(int i) { return con[i].audio; }
EMSCRIPTEN_KEEPALIVE unsigned pl_audio_len(int i) { return con[i].audio_len; }
EMSCRIPTEN_KEEPALIVE void pl_audio_clear(int i) { con[i].audio_len = 0; }

EMSCRIPTEN_KEEPALIVE int pl_save_size(int i) { return GB_save_battery_size(con[i].gb); }
EMSCRIPTEN_KEEPALIVE int pl_save_write(int i, uint8_t *buf, size_t size) { return GB_save_battery_to_buffer(con[i].gb, buf, size); }
EMSCRIPTEN_KEEPALIVE void pl_save_load(int i, uint8_t *buf, size_t size) { GB_load_battery_from_buffer(con[i].gb, buf, size); }
EMSCRIPTEN_KEEPALIVE int pl_save_dirty(int i) { return GB_get_battery_dirty(con[i].gb); }
EMSCRIPTEN_KEEPALIVE void pl_save_clean(int i) { GB_clear_battery_dirty(con[i].gb); }

// Stati salvati (istantanee complete della console)
EMSCRIPTEN_KEEPALIVE size_t pl_state_size(int i) { return GB_get_save_state_size(con[i].gb); }
EMSCRIPTEN_KEEPALIVE void pl_state_save(int i, uint8_t *buf) { GB_save_state_to_buffer(con[i].gb, buf); }
EMSCRIPTEN_KEEPALIVE int pl_state_load(int i, const uint8_t *buf, size_t size) { return GB_load_state_from_buffer(con[i].gb, buf, size); }

// Online: orologio virtuale (base < 0 torna all'ora reale) e seme casuale comune.
EMSCRIPTEN_KEEPALIVE void pl_set_virtual_time(double base) { virt_base = base; frame_no = 0; }
EMSCRIPTEN_KEEPALIVE void pl_seed(double seed) { GB_random_seed((uint64_t)seed); }

// Impronta dello stato (WRAM + HRAM) per accorgersi se i due telefoni divergono.
EMSCRIPTEN_KEEPALIVE uint32_t pl_hash(int i)
{
    uint32_t h = 2166136261u;
    GB_direct_access_t areas[] = {GB_DIRECT_ACCESS_RAM, GB_DIRECT_ACCESS_HRAM};
    for (int a = 0; a < 2; a++) {
        size_t size; uint16_t bank;
        uint8_t *p = GB_get_direct_access(con[i].gb, areas[a], &size, &bank);
        for (size_t k = 0; k < size; k++) h = (h ^ p[k]) * 16777619u;
    }
    return h;
}
