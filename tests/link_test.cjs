// Prova del cavo: due console, una invia $42 e l'altra $99; ognuna deve ricevere il byte dell'altra.
const fs = require('fs'), path = require('path');
const createCore = require(path.join(__dirname, '../docs/core.js'));
const [romA, romB, link] = [process.argv[2], process.argv[3], process.argv[4] !== 'off'];
(async () => {
  const M = await createCore();
  const cp = (b) => { const p = M._pl_alloc(b.length); M.HEAPU8.set(b, p); return p; };
  const boot = fs.readFileSync(path.join(__dirname, '../docs/cgb_boot.bin'));
  M._pl_set_boot(cp(boot), boot.length);
  for (const [i, f] of [[0, romA], [1, romB]]) {
    const r = fs.readFileSync(f), p = cp(r);
    M._pl_init(i, p, r.length, 48000); M._pl_free(p);
  }
  M._pl_set_link(link ? 1 : 0);
  for (let f = 0; f < 600; f++) { M._pl_run_frame(); M._pl_audio_clear(0); M._pl_audio_clear(1); }
  const got = [0, 1].map((i) => {
    const n = M._pl_save_size(i), p = M._pl_alloc(n);
    M._pl_save_write(i, p, n);
    const v = [M.HEAPU8[p], M.HEAPU8[p + 1]]; M._pl_free(p);
    return v;
  });
  console.log(`cavo ${link ? 'ON ' : 'OFF'}: console1 ha ricevuto $${got[0][0].toString(16)} (fatto=${got[0][1] === 0xaa}), console2 ha ricevuto $${got[1][0].toString(16)} (fatto=${got[1][1] === 0xaa})`);
})();
