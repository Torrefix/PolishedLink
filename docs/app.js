'use strict';
// Polished – una console (o due collegate col cavo link), touch, audio, salvataggi.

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
// Fase 2: con il "cavo link" accese ci sono due console nello stesso telefono.
// La console 2 parte da una copia del tuo salvataggio e non viene salvata.
let M, running = false, ready = false, linkMode = false, active = 0, romData = null;
let online = null; // sessione online in corso (vedi online.js)
const myCon = () => (online ? online.slot : 0); // la console che è tua (e che si salva)
const twoConsoles = () => linkMode || !!online;
const screens = [$('screen'), $('screen2')].map((c) => {
  const ctx = c.getContext('2d', { alpha: false });
  return { c, ctx, img: ctx.createImageData(160, 144) };
});

function copyIn(bytes) {
  const p = M._pl_alloc(bytes.length);
  M.HEAPU8.set(bytes, p);
  return p;
}

async function startGame(romBytes, link = false) {
  const audioReady = audioInit(); // il contesto audio va creato subito, dentro il tocco
  if (ready) await flushSave(false);
  running = false; ready = false;
  if (!M) {
    M = await createCore();
    const boot = new Uint8Array(await (await fetch('cgb_boot.bin')).arrayBuffer());
    M._pl_set_boot(copyIn(boot), boot.length);
  }
  await audioReady;
  romData = romBytes;
  online = null;
  document.body.classList.remove('online');
  M._pl_set_virtual_time(-1); // ora reale
  const save = await dbGet('save');
  const rp = copyIn(romBytes);
  for (let i = 0; i < (link ? 2 : 1); i++) {
    M._pl_init(i, rp, romBytes.length, audio.ctx.sampleRate);
    if (save) {
      const p = copyIn(new Uint8Array(save));
      M._pl_save_load(i, p, save.byteLength);
      M._pl_free(p);
    }
    M._pl_save_clean(i);
  }
  M._pl_free(rp);
  if (!link) M._pl_close(1);
  M._pl_set_link(link ? 1 : 0);
  linkMode = link;
  setActive(0);
  document.body.classList.toggle('link', link);
  for (const s of screens) s.ctx.clearRect(0, 0, 160, 144);
  ready = true;
  resume();
}
function setActive(i) {
  active = i;
  screens.forEach((s, j) => s.c.parentElement.classList.toggle('active', linkMode && j === i));
}

// ---------- Salvataggi (solo la tua console) ----------
let saving = false;
function readSave(i) {
  const n = M._pl_save_size(i);
  const p = M._pl_alloc(n);
  M._pl_save_write(i, p, n);
  const data = M.HEAPU8.slice(p, p + n).buffer;
  M._pl_free(p);
  return data;
}
async function flushSave(force) {
  if (!ready || saving) return;
  const i = myCon();
  if (!force && !M._pl_save_dirty(i)) return;
  saving = true;
  try {
    M._pl_save_clean(i);
    const n = M._pl_save_size(i);
    const p = M._pl_alloc(n);
    M._pl_save_write(i, p, n);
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
  // si sente solo la console che stai comandando
  if (twoConsoles()) M._pl_audio_clear(1 - active);
  const n = M._pl_audio_len(active);
  if (!n) return;
  const src = new Int16Array(M.HEAP16.buffer, M._pl_audio(active), n * 2);
  const m = Math.floor(n / speed), out = new Float32Array(m * 2);
  for (let i = 0; i < m; i++) { // a velocità alta l'audio viene accelerato
    out[i * 2] = src[i * speed * 2] / 32768; out[i * 2 + 1] = src[i * speed * 2 + 1] / 32768;
  }
  M._pl_audio_clear(active);
  audio.node.port.postMessage(out, [out.buffer]);
}

// ---------- Loop ----------
let keys = 0, last = 0, acc = 0;
function frame(t) {
  if (!running) return;
  requestAnimationFrame(frame);
  if (!last) last = t;
  acc += (t - last) / 1000 * FPS * speed;
  last = t;
  if (acc > 4 * speed) acc = 4 * speed; // dopo uno stallo non rincorrere
  let n = 0;
  if (online) n = onlineFrames(); // lockstep: avanza solo con gli input di entrambi
  else while (acc >= 1) {
    M._pl_set_keys(0, active === 0 ? keys : 0);
    if (linkMode) M._pl_set_keys(1, active === 1 ? keys : 0);
    M._pl_run_frame();
    acc -= 1; n++;
  }
  if (n) {
    pushAudio();
    if (online) draw(screens[0], online.slot);
    else for (let i = 0; i < (linkMode ? 2 : 1); i++) draw(screens[i], i);
  }
}
function draw(s, i) {
  s.img.data.set(new Uint8Array(M.HEAPU8.buffer, M._pl_pixels(i), 160 * 144 * 4));
  s.ctx.putImageData(s.img, 0, 0);
}
function resume() {
  if (!ready || running || document.hidden || !$('sheet-wrap').hidden) return;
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

// toccando uno schermo si comanda quella console
screens.forEach((s, i) => s.c.parentElement.addEventListener('pointerdown', (e) => {
  if (!linkMode) return;
  e.preventDefault();
  setActive(i);
}));

// ---------- Comandi touch ----------
// Ogni dito "appartiene" a un controllo dal momento in cui tocca:
// - croce: la direzione segue il dito anche se esce dal disegno (4 direzioni, con isteresi)
// - tasti: vale il tasto più vicino entro un margine largo, e si può scivolare da uno all'altro
const pad = $('pad'), dpad = $('dpad');
const btns = [...pad.querySelectorAll('[data-key]')];
const arms = [...dpad.querySelectorAll('[data-dir]')];
const DIR_BIT = [1, 8, 2, 4]; // 0° destra, 90° giù, 180° sinistra, 270° su
const touches = new Map();
let touchKeys = 0, kbKeys = 0;

function rectOf(el) {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, hw: r.width / 2, hh: r.height / 2 };
}
function dpadDir(t, x, y) {
  const c = rectOf(dpad);
  const dx = x - c.x, dy = y - c.y;
  if (Math.hypot(dx, dy) < c.hw * 0.16) return -1; // zona morta al centro
  const a = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
  if (t.dir >= 0) {
    const diff = Math.abs(((a - t.dir * 90 + 540) % 360) - 180);
    if (diff < 58) return t.dir; // non cambiare direzione per piccoli scostamenti
  }
  return Math.round(a / 90) % 4;
}
function buttonAt(x, y) {
  let best = null, bd = Infinity;
  for (const b of btns) {
    const c = rectOf(b), m = 16;
    const d = Math.hypot((x - c.x) / (c.hw + m), (y - c.y) / (c.hh + m));
    if (d < bd) { bd = d; best = b; }
  }
  return bd < 1.25 ? best : null;
}
function startsOnDpad(x, y) {
  const c = rectOf(dpad);
  return Math.hypot(x - c.x, y - c.y) < c.hw * 1.3 && x < innerWidth / 2;
}

// Vibrazione leggera: Android con vibrate, iPhone (iOS 18+) con il trucco dell'interruttore
const hapLabel = document.createElement('label');
const hapInput = document.createElement('input');
hapInput.type = 'checkbox'; hapInput.setAttribute('switch', '');
hapLabel.append(hapInput); hapLabel.style.display = 'none';
document.body.append(hapLabel);
function buzz() {
  if (navigator.vibrate) navigator.vibrate(8);
  else hapLabel.click();
}

function refresh() {
  let m = 0;
  for (const t of touches.values()) {
    if (t.kind === 'dpad' && t.dir >= 0) m |= DIR_BIT[t.dir];
    if (t.kind === 'btn' && t.btn) m |= 1 << +t.btn.dataset.key;
  }
  if (m & ~touchKeys) buzz();
  touchKeys = m;
  keys = touchKeys | kbKeys;
  for (const b of btns) b.classList.toggle('on', !!(m & (1 << +b.dataset.key)));
  for (const a of arms) a.classList.toggle('on', !!(m & DIR_BIT[+a.dataset.dir]));
}
function track(t, x, y) {
  if (t.kind === 'dpad') t.dir = dpadDir(t, x, y);
  else t.btn = buttonAt(x, y);
}
pad.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  audioUnlock();
  const t = startsOnDpad(e.clientX, e.clientY) ? { kind: 'dpad', dir: -1 } : { kind: 'btn', btn: null };
  track(t, e.clientX, e.clientY);
  touches.set(e.pointerId, t);
  refresh();
}, { passive: false });
addEventListener('pointermove', (e) => {
  const t = touches.get(e.pointerId);
  if (!t) return;
  track(t, e.clientX, e.clientY);
  refresh();
});
for (const ev of ['pointerup', 'pointercancel']) addEventListener(ev, (e) => {
  if (touches.delete(e.pointerId)) refresh();
});
document.addEventListener('touchmove', (e) => { if (!e.target.closest('#sheet')) e.preventDefault(); }, { passive: false });
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('contextmenu', (e) => e.preventDefault());

// Tastiera (per provare sul Mac)
const KB = { ArrowRight: 0, ArrowLeft: 1, ArrowUp: 2, ArrowDown: 3, KeyX: 4, KeyZ: 5, ShiftRight: 6, Backspace: 6, Enter: 7 };
function onKey(e) {
  if (!(e.code in KB) || e.target.tagName === 'INPUT') return;
  e.preventDefault();
  audioUnlock();
  const bit = 1 << KB[e.code];
  kbKeys = e.type === 'keydown' ? kbKeys | bit : kbKeys & ~bit;
  keys = touchKeys | kbKeys;
}
addEventListener('keydown', onKey); addEventListener('keyup', onKey);

// ---------- Velocità ----------
let speed = 1;
$('speed-btn').addEventListener('click', () => {
  if (online) return;
  speed = speed === 3 ? 1 : speed + 1;
  $('speed-btn').textContent = speed + '×';
  $('speed-btn').classList.toggle('on', speed > 1);
  audioUnlock();
});

// ---------- Avvisi ----------
let toastTimer;
function toast(text) {
  const t = $('toast');
  t.textContent = text; t.hidden = false;
  requestAnimationFrame(() => t.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.classList.remove('show'); setTimeout(() => (t.hidden = true), 250); }, 1600);
}

// ---------- Stati salvati ----------
const SLOTS = 4;
function when(ts) {
  const d = new Date(ts), now = new Date();
  const hm = d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return 'Oggi, ' + hm;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Ieri, ' + hm;
  return d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short' }) + ', ' + hm;
}
async function renderSlots() {
  const box = $('slots');
  box.innerHTML = '';
  $('slots-off').hidden = !twoConsoles();
  for (let i = 0; i < SLOTS; i++) {
    const s = await dbGet('state-' + i);
    const el = document.createElement('div');
    el.className = 'slot' + (s ? '' : ' empty') + (twoConsoles() ? ' off' : '');
    el.innerHTML = `<div class="thumb">${s ? `<img src="${s.thumb}" alt="">` : '<span>Vuoto</span>'}</div>
      <div class="meta"><b>Slot ${i + 1}</b><small>${s ? when(s.time) : '—'}</small></div>
      <div class="acts"><button data-act="save">Salva</button><button data-act="load" ${s ? '' : 'disabled'}>Carica</button></div>`;
    el.querySelector('[data-act=save]').onclick = () => saveState(i);
    el.querySelector('[data-act=load]').onclick = () => loadState(i);
    box.append(el);
  }
}
async function saveState(i) {
  if (!ready || twoConsoles()) return;
  const n = M._pl_state_size(0), p = M._pl_alloc(n);
  M._pl_state_save(0, p);
  const data = M.HEAPU8.slice(p, p + n).buffer;
  M._pl_free(p);
  await dbSet('state-' + i, { data, thumb: $('screen').toDataURL('image/png'), time: Date.now() });
  closeSheet();
  toast(`Salvato nello slot ${i + 1}`);
}
async function loadState(i) {
  if (!ready || twoConsoles()) return;
  const s = await dbGet('state-' + i);
  if (!s) return;
  const p = copyIn(new Uint8Array(s.data));
  const rc = M._pl_state_load(0, p, s.data.byteLength);
  M._pl_free(p);
  closeSheet();
  toast(rc === 0 ? `Caricato lo slot ${i + 1}` : 'Questo stato non è compatibile con la ROM');
}

// ---------- Menu a pannello ----------
function sheetOpen() { return !$('sheet-wrap').hidden; }
async function openSheet() {
  pause();
  $('link-label').textContent = linkMode ? 'Scollega il cavo link' : 'Cavo link';
  $('link-sub').textContent = linkMode
    ? 'Torna a una sola console'
    : 'Prova su questo telefono: una seconda console con una copia del tuo salvataggio (non viene salvata). Tocca uno schermo per comandarla.';
  $('online-label').textContent = online ? 'Esci dalla partita online' : 'Gioca online';
  $('online-sub').textContent = online
    ? 'Torni a giocare da solo. La tua partita resta salvata.'
    : 'Lotte e scambi con un amico, ognuno dal suo telefono.';
  $('link').hidden = !!online; $('rom-row').hidden = !!online;
  await renderSlots();
  $('sheet-wrap').hidden = false;
  requestAnimationFrame(() => $('sheet-wrap').classList.add('open'));
}
function closeSheet() {
  if (!online && !$('online-panel').hidden) closeOnlinePanel();
  $('sheet-wrap').classList.remove('open');
  setTimeout(() => { $('sheet-wrap').hidden = true; resume(); }, 220);
}
$('menu-btn').addEventListener('click', () => { audioUnlock(); openSheet(); });
$('sheet-close').addEventListener('click', closeSheet);
$('sheet-bg').addEventListener('click', closeSheet);
$('link').addEventListener('click', async () => {
  $('sheet-wrap').classList.remove('open'); $('sheet-wrap').hidden = true;
  await startGame(romData, !linkMode);
});

// ---------- ROM ----------
for (const input of document.querySelectorAll('.rom-input')) input.addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const bytes = new Uint8Array(await f.arrayBuffer());
  if (bytes.length < 0x8000 || !(bytes[0x143] & 0x80)) {
    if (sheetOpen()) { closeSheet(); toast('Questo file non è una ROM Game Boy Color'); }
    else $('start-msg').textContent = 'Questo file non sembra una ROM Game Boy Color. Riprova.';
    return;
  }
  await flushSave(false);
  await dbSet('rom', bytes.buffer);
  $('start').hidden = true;
  $('sheet-wrap').classList.remove('open'); $('sheet-wrap').hidden = true;
  await startGame(bytes);
});

// ---------- Avvio ----------
(async () => {
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  if ('serviceWorker' in navigator && location.hostname !== 'localhost') {
    // quando arriva una versione nuova dell'app, ricarica subito (solo se non si sta giocando)
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !ready) location.reload(); });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
  }
  const rom = await dbGet('rom');
  if (rom) await startGame(new Uint8Array(rom)); // l'audio parte al primo tocco
  else $('start').hidden = false;
})();
