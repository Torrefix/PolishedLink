// Simula due telefoni: ognuno emula entrambe le console con gli stessi input.
// Uso: node tests/determinism.cjs <rom.gbc> [frame]
// Devono restare identici frame per frame anche con frequenze audio diverse.
const fs = require('fs'), path = require('path');
const createCore = require(path.join(__dirname, '../docs/core.js'));
const rom = fs.readFileSync(process.argv[2]);
const FRAMES = +(process.argv[3] || 3000);
const boot = fs.readFileSync(path.join(__dirname, '../docs/cgb_boot.bin'));

async function phone(sampleRate) {
  const M = await createCore();
  const cp = (b) => { const p = M._pl_alloc(b.length); M.HEAPU8.set(b, p); return p; };
  M._pl_set_boot(cp(boot), boot.length);
  M._pl_set_virtual_time(1765600000);
  M._pl_seed(123456789);
  const rp = cp(rom);
  M._pl_init(0, rp, rom.length, sampleRate);
  M._pl_init(1, rp, rom.length, sampleRate);
  M._pl_free(rp);
  M._pl_set_link(1);
  return M;
}
// input pseudo-casuali ma uguali per entrambi i "telefoni"
let s = 1;
const rnd = () => (s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32;
const inputs = [];
for (let f = 0; f < FRAMES; f++) {
  const pick = () => (rnd() < 0.3 ? 1 << Math.floor(rnd() * 8) : 0);
  inputs.push([f > 400 ? pick() : 0, f > 400 ? pick() : 0]);
}
(async () => {
  const A = await phone(48000), B = await phone(44100);
  for (let f = 0; f < FRAMES; f++) {
    for (const M of [A, B]) {
      M._pl_set_keys(0, inputs[f][0]); M._pl_set_keys(1, inputs[f][1]);
      M._pl_run_frame(); M._pl_audio_clear(0); M._pl_audio_clear(1);
    }
    for (const i of [0, 1]) {
      if (A._pl_hash(i) !== B._pl_hash(i)) { console.log(`DIVERGENZA al frame ${f}, console ${i + 1}`); process.exit(1); }
    }
  }
  console.log(`OK: ${FRAMES} frame identici sui due "telefoni"`);
})();
