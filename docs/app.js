'use strict';
// Polished – fase 1: una console, touch, audio, salvataggi.

const FPS = 4194304 / 70224; // ~59.73
const $ = (id) => document.getElementById(id);

// ---------- IndexedDB ----------
const db = new Promise((ok, ko) => {
  const r = indexedDB.open('polished', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => ok(r.result);
  r.onerror = () => ko(r.error);
});
async function dbGet(k) {
  const d = await db;
  return new Promise((ok, ko) => {
    const r = d.transaction('kv').objectStore('kv').get(k);
    r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error);
  });
}
async function dbSet(k, v) {
  const d = await db;
  return new Promise((ok, ko) => {
    const t = d.transaction('kv', 'readwrite');
    t.objectStore('kv').put(v, k);
    t.oncomplete = () => ok(); t.onerror = () => ko(t.error);
  });
}

// ---------- Core ----------
let M, running = false, ready = false;
const canvas = $('screen');
const ctx2d = canvas.getContext('2d');
const img = ctx2d.createImageData(160, 144);

function copyIn(bytes) {
  const p = M._pl_alloc(bytes.length);
  M.HEAPU8.set(bytes, p);
  return p;
}

async function startGame(romBytes) {
  const audioReady = audioInit(); // il contesto audio va creato subito, dentro il tocco
  if (!M) M = await createCore();
  const boot = new Uint8Array(await (await fetch('cgb_boot.bin')).arrayBuffer());
  await audioReady;
  M._pl_init(copyIn(boot), boot.length, copyIn(romBytes), romBytes.length, audio.ctx.sampleRate);
  const save = await dbGet('save');
  if (save) {
    const p = copyIn(new Uint8Array(save));
    M._pl_save_load(p, save.byteLength);
    M._pl_free(p);
  }
  M._pl_save_clean();
  ready = true;
  resume();
}

// ---------- Salvataggi ----------
let saving = false;
async function flushSave(force) {
  if (!ready || saving) return;
  if (!force && !M._pl_save_dirty()) return;
  saving = true;
  try {
    M._pl_save_clean();
    const n = M._pl_save_size();
    const p = M._pl_alloc(n);
    M._pl_save_write(p, n);
    const data = M.HEAPU8.slice(p, p + n).buffer;
    M._pl_free(p);
    const old = await dbGet('save');
    if (old) await dbSet('save-prev', old);
    await dbSet('save', data);
  } finally { saving = false; }
}
setInterval(() => flushSave(false), 2000);

// ---------- Audio ----------
const audio = { ctx: null, node: null };
async function audioInit() {
  if (audio.ctx) return;
  if (navigator.audioSession) navigator.audioSession.type = 'playback'; // iOS: suona anche col silenzioso
  audio.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
  await audio.ctx.audioWorklet.addModule('audio-worklet.js');
  audio.node = new AudioWorkletNode(audio.ctx, 'gb-audio', { outputChannelCount: [2] });
  audio.node.connect(audio.ctx.destination);
}
function audioUnlock() {
  if (audio.ctx && audio.ctx.state !== 'running') audio.ctx.resume();
}
function pushAudio() {
  const n = M._pl_audio_len();
  if (!n) return;
  const src = new Int16Array(M.HEAP16.buffer, M._pl_audio(), n * 2);
  const out = new Float32Array(n * 2);
  for (let i = 0; i < out.length; i++) out[i] = src[i] / 32768;
  M._pl_audio_clear();
  audio.node.port.postMessage(out, [out.buffer]);
}

// ---------- Loop ----------
let keys = 0, last = 0, acc = 0;
function frame(t) {
  if (!running) return;
  requestAnimationFrame(frame);
  if (!last) last = t;
  acc += (t - last) / 1000 * FPS;
  last = t;
  if (acc > 4) acc = 4; // dopo uno stallo non rincorrere
  let n = 0;
  while (acc >= 1) {
    M._pl_set_keys(keys);
    M._pl_run_frame();
    acc -= 1; n++;
  }
  if (n) {
    pushAudio();
    img.data.set(new Uint8Array(M.HEAPU8.buffer, M._pl_pixels(), 160 * 144 * 4));
    ctx2d.putImageData(img, 0, 0);
  }
}
function resume() {
  if (!ready || running || document.hidden || !$('overlay').hidden) return;
  running = true; last = 0; acc = 0;
  audioUnlock();
  requestAnimationFrame(frame);
}
function pause() {
  running = false;
  flushSave(false);
}
document.addEventListener('visibilitychange', () => document.hidden ? pause() : resume());
window.addEventListener('pagehide', () => pause());

// ---------- Comandi touch ----------
const pad = $('pad');
const pointers = new Map();
function keysFromPoint(x, y) {
  const el = document.elementFromPoint(x, y);
  if (!el) return 0;
  const d = el.closest('[data-dpad]');
  if (d) {
    const r = d.getBoundingClientRect();
    const dx = x - (r.left + r.width / 2), dy = y - (r.top + r.height / 2);
    if (Math.hypot(dx, dy) < r.width * 0.12) return 0;
    const a = Math.atan2(dy, dx) * 180 / Math.PI; // 0 = destra, 90 = giù
    let m = 0;
    if (a > -67.5 && a < 67.5) m |= 1;            // destra
    if (a > 112.5 || a < -112.5) m |= 2;          // sinistra
    if (a > -157.5 && a < -22.5) m |= 4;          // su
    if (a > 22.5 && a < 157.5) m |= 8;            // giù
    return m;
  }
  const b = el.closest('[data-key]');
  return b ? 1 << +b.dataset.key : 0;
}
function updateTouchKeys() {
  let m = 0;
  for (const v of pointers.values()) m |= v;
  touchKeys = m;
  keys = touchKeys | kbKeys;
  for (const el of pad.querySelectorAll('[data-key]')) el.classList.toggle('on', !!(m & (1 << +el.dataset.key)));
  const s = pad.querySelectorAll('#dpad span');
  s[0].classList.toggle('on', !!(m & 4)); s[1].classList.toggle('on', !!(m & 8));
  s[2].classList.toggle('on', !!(m & 2)); s[3].classList.toggle('on', !!(m & 1));
}
let touchKeys = 0, kbKeys = 0;
function onPointer(e) {
  e.preventDefault();
  audioUnlock();
  if (e.type === 'pointerup' || e.type === 'pointercancel') pointers.delete(e.pointerId);
  else if (e.type === 'pointerdown' || pointers.has(e.pointerId)) pointers.set(e.pointerId, keysFromPoint(e.clientX, e.clientY));
  updateTouchKeys();
}
for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) pad.addEventListener(t, onPointer, { passive: false });
document.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
document.addEventListener('gesturestart', (e) => e.preventDefault());

// Tastiera (per provare sul Mac)
const KB = { ArrowRight: 0, ArrowLeft: 1, ArrowUp: 2, ArrowDown: 3, KeyX: 4, KeyZ: 5, ShiftRight: 6, Backspace: 6, Enter: 7 };
function onKey(e) {
  if (!(e.code in KB)) return;
  e.preventDefault();
  audioUnlock();
  const bit = 1 << KB[e.code];
  kbKeys = e.type === 'keydown' ? kbKeys | bit : kbKeys & ~bit;
  keys = touchKeys | kbKeys;
}
addEventListener('keydown', onKey); addEventListener('keyup', onKey);

// ---------- Menu / ROM ----------
function showOverlay(msg, canPlay, canClose) {
  pause();
  $('msg').textContent = msg;
  $('play').hidden = !canPlay;
  $('close').hidden = !canClose;
  $('overlay').hidden = false;
}
function hideOverlay() { $('overlay').hidden = true; resume(); }

$('rom-input').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const bytes = new Uint8Array(await f.arrayBuffer());
  if (bytes.length < 0x8000 || !(bytes[0x143] & 0x80)) {
    showOverlay('Questo file non sembra una ROM Game Boy Color.', false, ready);
    return;
  }
  await flushSave(false);
  await dbSet('rom', bytes.buffer);
  $('overlay').hidden = true;
  ready = false; running = false;
  await startGame(bytes);
});
$('play').addEventListener('click', async () => {
  $('overlay').hidden = true;
  if (ready) return resume();
  audioInit();
  const rom = await dbGet('rom');
  await startGame(new Uint8Array(rom));
});
$('close').addEventListener('click', hideOverlay);
$('menu-btn').addEventListener('click', () => showOverlay('Partita in pausa.', true, false));

// ---------- Avvio ----------
(async () => {
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
  const rom = await dbGet('rom');
  // serve un tocco per sbloccare l'audio, quindi mostriamo sempre "Gioca"
  showOverlay(rom ? 'Pronto.' : 'Carica la ROM .gbc di Polished Crystal dal telefono.', !!rom, false);
})();
