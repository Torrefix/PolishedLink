'use strict';
// Fase 3: gioco online.
// Ogni telefono emula entrambe le console collegate dal cavo; i telefoni si scambiano
// solo i tasti premuti (passando dal server stanze). Con gli stessi input, lo stesso
// orologio virtuale e lo stesso seme casuale, le due emulazioni restano identiche.

const APP_VERSION = '3.0';
const SERVER = location.hostname === 'localhost'
  ? 'ws://127.0.0.1:8787'
  : 'wss://polished-link.SOTTODOMINIO.workers.dev';
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const HASH_EVERY = 120; // ogni quanti frame confrontare lo stato

let net = null;     // connessione al server
let romHash = null;

// ---------- utilità ----------
async function sha256(buf) {
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function toB64(buf) {
  let s = '';
  const u = new Uint8Array(buf);
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(str) {
  const s = atob(str), u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}
function newCode() {
  const r = crypto.getRandomValues(new Uint8Array(4));
  return [...r].map((x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
}
function send(obj) {
  if (net && net.ws.readyState === 1) net.ws.send(typeof obj === 'string' || obj instanceof ArrayBuffer ? obj : JSON.stringify(obj));
}

// ---------- pannello ----------
function opShow(step) {
  $('op-choose').hidden = step !== 'choose';
  $('op-wait').hidden = step !== 'wait';
}
function opStatus(text, bad) {
  $('op-status').textContent = text;
  $('op-status').classList.toggle('bad', !!bad);
}
function openOnlinePanel() {
  $('menu-main').hidden = true;
  $('online-panel').hidden = false;
  $('op-code').value = '';
  opShow('choose');
}
function closeOnlinePanel() {
  closeNet();
  $('online-panel').hidden = true;
  $('menu-main').hidden = false;
}
$('online-row').addEventListener('click', () => (online ? endOnline('Sei uscito dalla partita online') : openOnlinePanel()));
$('op-cancel').addEventListener('click', closeOnlinePanel);
$('op-create').addEventListener('click', () => connect(newCode()));
$('op-join').addEventListener('click', () => {
  const code = $('op-code').value.trim().toUpperCase();
  if (code.length !== 4) return opStatus('Il codice ha 4 caratteri', true);
  connect(code);
});
$('op-code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });

// ---------- connessione ----------
function closeNet() {
  if (!net) return;
  const ws = net.ws;
  net = null;
  ws.onclose = ws.onmessage = ws.onerror = null;
  try { ws.close(); } catch {}
}
async function connect(code) {
  closeNet();
  if (!romHash) romHash = await sha256(romData);
  opShow('wait');
  $('op-code-show').textContent = code;
  opStatus('Connessione al server…');
  const ws = new WebSocket(`${SERVER}/room/${code}`);
  ws.binaryType = 'arraybuffer';
  net = { ws, code, slot: null, mySave: null, theirHello: null, helloSent: false, pingAt: 0, rtts: [] };
  ws.onmessage = (e) => onMessage(e.data);
  ws.onclose = () => onClose();
  ws.onerror = () => {};
}
function onClose() {
  const wasOnline = !!online;
  net = null;
  if (wasOnline) endOnline('Connessione persa');
  else if (!$('online-panel').hidden) opStatus('Connessione persa. Riprova.', true);
}
function sendHello() {
  if (net.helloSent) return;
  net.helloSent = true;
  net.mySave = ready ? readSave(myCon()) : null; // la partita come è adesso nel gioco
  send({ t: 'hello', app: APP_VERSION, rom: romHash, save: net.mySave ? toB64(net.mySave) : null });
}
function onMessage(data) {
  if (data instanceof ArrayBuffer) return onInputs(data);
  const m = JSON.parse(data);
  switch (m.t) {
    case 'full': opStatus('Questa stanza è già piena', true); closeNet(); break;
    case 'joined':
      net.slot = m.slot;
      if (m.others > 0) { opStatus('Amico trovato, collegamento…'); sendHello(); }
      else opStatus('In attesa del tuo amico…');
      break;
    case 'peer-joined': opStatus('Amico trovato, collegamento…'); sendHello(); break;
    case 'hello':
      net.theirHello = m;
      sendHello();
      checkHellos();
      break;
    case 'ping': send({ t: 'pong', ts: m.ts }); break;
    case 'pong': onPong(m.ts); break;
    case 'start': beginSession(m); break;
    case 'hash': onHash(m); break;
    case 'peer-left':
      if (online) endOnline('Il tuo amico si è disconnesso');
      else { net.helloSent = false; net.theirHello = null; opStatus('Il tuo amico è uscito. In attesa…'); }
      break;
  }
}
function checkHellos() {
  const h = net.theirHello;
  if (h.app !== APP_VERSION) return fail('Versioni dell\'app diverse: chiudete e riaprite l\'app tutti e due.');
  if (h.rom !== romHash) return fail('Le ROM sono diverse: dovete usare lo stesso identico file .gbc.');
  if (net.slot === 0) { opStatus('Misuro la connessione…'); ping(); } // chi ha creato la stanza decide i parametri
}
function fail(text) {
  opStatus(text, true);
  closeNet();
}
function ping() {
  net.pingAt = performance.now();
  send({ t: 'ping', ts: net.pingAt });
}
function onPong(ts) {
  if (!net || ts !== net.pingAt) return;
  net.rtts.push(performance.now() - ts);
  if (net.rtts.length < 5) return ping();
  const rtt = net.rtts.sort((a, b) => a - b)[2]; // mediana
  // ritardo degli input: quanto serve perché arrivino in tempo, più un margine
  const delay = Math.min(15, Math.max(3, Math.ceil(rtt / 2 / (1000 / FPS)) + 2));
  const start = { t: 'start', time: Math.floor(Date.now() / 1000), seed: Math.floor(Math.random() * 2 ** 32), delay, rtt: Math.round(rtt) };
  send(start);
  beginSession(start);
}

// ---------- sessione ----------
async function beginSession(p) {
  const slot = net.slot;
  const theirs = net.theirHello.save ? fromB64(net.theirHello.save) : null;
  const mine = net.mySave ? new Uint8Array(net.mySave) : null;
  const saves = slot === 0 ? [mine, theirs] : [theirs, mine];

  if (ready) await flushSave(false);
  running = false; ready = false;
  M._pl_set_virtual_time(p.time);
  M._pl_seed(p.seed);
  const rp = copyIn(romData);
  for (let i = 0; i < 2; i++) {
    M._pl_init(i, rp, romData.length, audio.ctx.sampleRate);
    if (saves[i]) {
      const sp = copyIn(saves[i]);
      M._pl_save_load(i, sp, saves[i].length);
      M._pl_free(sp);
    }
    M._pl_save_clean(i);
  }
  M._pl_free(rp);
  M._pl_set_link(1);

  online = { slot, delay: p.delay, rtt: p.rtt, f: 0, local: new Map(), remote: new Map(), mine: new Map(), theirs: new Map(), waitingSince: 0 };
  for (let f = 0; f < p.delay; f++) { online.local.set(f, 0); online.remote.set(f, 0); }
  linkMode = false;
  speed = 1; $('speed-btn').textContent = '1×'; $('speed-btn').classList.remove('on');
  document.body.classList.remove('link');
  document.body.classList.add('online');
  setActive(slot);
  screens[0].ctx.clearRect(0, 0, 160, 144);
  $('online-panel').hidden = true; $('menu-main').hidden = false;
  $('sheet-wrap').classList.remove('open'); $('sheet-wrap').hidden = true;
  ready = true;
  netChip();
  resume();
  toast('Collegato!');
}

async function endOnline(text) {
  if (!online) return;
  running = false;
  await flushSave(false); // salva la tua console (quella del tuo slot)
  online = null;
  ready = false;          // così startGame non salva la console sbagliata
  closeNet();
  $('sheet-wrap').classList.remove('open'); $('sheet-wrap').hidden = true;
  $('online-panel').hidden = true; $('menu-main').hidden = false;
  await startGame(romData); // di nuovo una console sola, dal tuo salvataggio
  netChip();
  toast(text);
}

// Chiamata dal loop: esegue i frame per cui ci sono gli input di entrambi.
function onlineFrames() {
  const o = online;
  let n = 0;
  while (acc >= 1) {
    const ahead = o.f + o.delay;
    if (!o.local.has(ahead)) { // il tuo tasto di adesso vale tra 'delay' frame, su entrambi i telefoni
      o.local.set(ahead, keys);
      const b = new DataView(new ArrayBuffer(5));
      b.setUint32(0, ahead, true); b.setUint8(4, keys);
      send(b.buffer);
    }
    if (!o.remote.has(o.f)) { // manca ancora il tasto dell'amico per questo frame
      if (!o.waitingSince) o.waitingSince = performance.now();
      break;
    }
    o.waitingSince = 0;
    M._pl_set_keys(o.slot, o.local.get(o.f));
    M._pl_set_keys(1 - o.slot, o.remote.get(o.f));
    M._pl_run_frame();
    o.local.delete(o.f); o.remote.delete(o.f);
    o.f++; acc--; n++;
    if (o.f % HASH_EVERY === 0) {
      const h = [M._pl_hash(0), M._pl_hash(1)];
      o.mine.set(o.f, h);
      send({ t: 'hash', f: o.f, h });
      compareHash(o.f);
    }
  }
  netChip();
  return n;
}
function onInputs(buf) {
  if (!online) return;
  const v = new DataView(buf);
  online.remote.set(v.getUint32(0, true), v.getUint8(4));
}
function onHash(m) {
  if (!online) return;
  online.theirs.set(m.f, m.h);
  compareHash(m.f);
}
function compareHash(f) {
  const a = online.mine.get(f), b = online.theirs.get(f);
  if (!a || !b) return;
  online.mine.delete(f); online.theirs.delete(f);
  if (a[0] !== b[0] || a[1] !== b[1]) endOnline('Le due partite si sono disallineate: ricollegatevi');
}

// indicatore in alto
function netChip() {
  const c = $('net-chip');
  if (!online) { c.hidden = true; return; }
  c.hidden = false;
  const waiting = online.waitingSince && performance.now() - online.waitingSince > 400;
  c.classList.toggle('wait', !!waiting);
  c.textContent = waiting ? 'In attesa del tuo amico…' : `Online · ${online.rtt} ms`;
}
