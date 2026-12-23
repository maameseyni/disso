// Base lente (300 ms), comme Supabase vu du serveur
const Module = require('module'); const load = Module._load;
Module._load = function (id, ...a) { const m = load.call(this, id, ...a);
  if (/db-memory/.test(id) && !m.__lent) { m.__lent = true; for (const k of Object.keys(m)) if (typeof m[k] === 'function') { const f = m[k]; m[k] = (...x) => { const db = f(...x); if (db && db.userFromTokenHash) { const g = db.userFromTokenHash.bind(db); db.userFromTokenHash = async (h) => { await new Promise((r) => setTimeout(r, 300)); return g(h); }; } return db; }; } }
  return m; };
