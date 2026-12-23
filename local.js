// Local / single-host server: serves web + API and (on local FileStore) embeds the 24/7 worker.
// For Vercel serverless, api/index.js is used instead and the worker runs separately (worker.js).
import http from 'node:http';
import { loadEnvFile, getConfig } from './lib/config.js';
import { storeFromEnv, FileStore } from './lib/store.js';
import { createApp } from './lib/app.js';
import { createVerifier } from './lib/verify.js';
import { startWorker } from './worker.js';

loadEnvFile();
const config = getConfig();
const log = (...a) => console.log(new Date().toISOString(), ...a);
const store = storeFromEnv();
const verifier = createVerifier({ config, log });
const app = createApp({ store, config, log, verifier });
const embedWorker = process.env.EMBED_WORKER ? process.env.EMBED_WORKER !== '0' : store instanceof FileStore;
const worker = embedWorker ? startWorker({ store, config, log, verifier }) : null;

const server = http.createServer((req, res) => app.handle(req, res));

server.listen(config.port, process.env.HOST || '0.0.0.0', () => {
  log(`Nevercry Studio listening on port ${config.port} (${store.kind} store${worker ? ', embedded worker' : ''})`);
  if (!config.configured) log('WARNING: DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET missing — Discord login disabled. See README.md / .env.example');
});

function shutdown() {
  if (worker) worker.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', e => log('unhandledRejection:', e && e.message));
