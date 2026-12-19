import path from 'node:path';
import { COMMANDS } from './commands.js';
import { ROOT_DIR, loadEnvFile, parseConfig } from './config.js';
import { createDispatcher } from './dispatcher.js';
import { createHttpServer } from './http-server.js';
import { FireTvTarget } from './targets/firetv/firetv-target.js';

const log = (msg) => console.log(`${new Date().toISOString().slice(11, 23)}  ${msg}`);

loadEnvFile();
let config;
try {
  config = parseConfig(process.env);
} catch (err) {
  console.error(`Configuration error:\n${err.message}`);
  process.exit(1);
}

const target = new FireTvTarget({
  tvAddress: config.tvAddress,
  adbPath: config.adbPath,
  injectMode: config.injectMode,
  commands: COMMANDS,
  log,
});
const dispatcher = createDispatcher({ target, log });
const http = createHttpServer({
  port: config.port,
  dispatcher,
  target,
  publicDir: path.join(ROOT_DIR, 'public'),
  log,
});

try {
  const port = await http.listen();
  log(`GestureTV remote: http://localhost:${port}`);
} catch (err) {
  console.error(err.code === 'EADDRINUSE' ? `Port ${config.port} is already in use. Set PORT in .env.` : err.message);
  process.exit(1);
}
target.start();

function shutdown() {
  log('Shutting down');
  target.stop();
  http.close().then(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
