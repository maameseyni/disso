'use strict';

// Lance un vrai serveur Disso (base en mémoire, dossier de données temporaire)
// et fournit de quoi créer des comptes et ouvrir des connexions en direct.

const { fork } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

async function startServer(extraEnv = {}) {
  const port = Number(extraEnv.PORT) || 40000 + Math.floor(Math.random() * 20000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'disso-test-'));
  const child = fork(path.join(__dirname, '..', 'server.js'), [], {
    silent: true,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DISSO_SANS_ENV: '1',
      BACKUP_PASSPHRASE: '',
      DB: 'memory',
      PORT: String(port),
      DATA_DIR: dataDir,
      PUSH_DRY_RUN: '1',
      ADMIN_PASSWORD: 'mot-de-passe-de-test-assez-long',
      CREATE_LIMIT: '1000',
      SUPABASE_URL: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
      ...extraEnv,
    },
  });
  let logs = '';
  child.stdout.on('data', (d) => (logs += d));
  child.stderr.on('data', (d) => (logs += d));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(base + '/api/health');
      if (r.ok) break;
    } catch {
      /* pas encore prêt */
    }
    await new Promise((r) => setTimeout(r, 100));
    if (i === 99) throw new Error('le serveur ne démarre pas :\n' + logs);
  }
  return {
    base,
    child,
    logs: () => logs,
    async stop() {
      child.kill();
      await new Promise((r) => child.once('exit', r));
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function post(srv, url, body, headers = {}) {
  const r = await fetch(srv.base + url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: srv.base, ...headers },
    body: JSON.stringify(body || {}),
  });
  let data = null;
  try {
    data = await r.json();
  } catch {
    /* réponse vide */
  }
  return { status: r.status, data };
}

/** Une connexion en direct avec une file des messages reçus. */
function connect(srv, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(srv.base.replace(/^http/, 'ws') + '/ws', { headers: { Origin: srv.base } });
    const inbox = [];
    const waiters = [];
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      const i = waiters.findIndex((w) => w.pred(m));
      if (i !== -1) waiters.splice(i, 1)[0].resolve(m);
      else inbox.push(m);
    });
    const client = {
      ws,
      send: (m) => ws.send(JSON.stringify(m)),
      next(pred, ms = 4000) {
        const i = inbox.findIndex(pred);
        if (i !== -1) return Promise.resolve(inbox.splice(i, 1)[0]);
        return new Promise((res, rej) => {
          const w = { pred, resolve: res };
          waiters.push(w);
          setTimeout(() => {
            const k = waiters.indexOf(w);
            if (k !== -1) {
              waiters.splice(k, 1);
              rej(new Error('message attendu non reçu'));
            }
          }, ms);
        });
      },
      close: () => ws.close(),
    };
    ws.on('error', reject);
    ws.on('open', async () => {
      client.send({ t: 'hello', token });
      try {
        await client.next((m) => m.t === 'welcome');
        resolve(client);
      } catch (e) {
        reject(e);
      }
    });
  });
}

async function newAccount(srv, { trained = false } = {}) {
  const r = await post(srv, '/api/account/create');
  if (r.status !== 200) throw new Error('compte : ' + r.status);
  if (trained) await post(srv, '/api/listener/trained', { token: r.data.token });
  return r.data;
}

/** Deux comptes mis en relation : l'un parle, l'autre écoute. */
async function pair(srv) {
  const a = await newAccount(srv);
  const b = await newAccount(srv, { trained: true });
  const speaker = await connect(srv, a.token);
  const listener = await connect(srv, b.token);
  speaker.send({ t: 'join', role: 'speak' });
  await speaker.next((m) => m.t === 'queued');
  listener.send({ t: 'join', role: 'listen' });
  await speaker.next((m) => m.t === 'matched');
  await listener.next((m) => m.t === 'matched');
  return { speaker, listener, a, b };
}

module.exports = { startServer, post, connect, newAccount, pair };
