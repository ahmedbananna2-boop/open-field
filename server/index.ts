import { createServer } from 'node:http';
import path from 'node:path';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { openDatabase } from './db.ts';
import { createEventHub } from './events.ts';

function orExit<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    console.error(`Open Field failed to start: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
    throw error;
  }
}

const config = orExit(() => loadConfig());
const db = orExit(() => openDatabase(path.join(config.dataDir, 'open-field.db')));
const events = createEventHub();
const app = createApp({ config, db, events });
const server = createServer(app);

let shuttingDown = false;

function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) {
    process.exit(1);
  }
  shuttingDown = true;
  console.log(`Open Field shutting down (${signal})...`);
  server.close(() => {
    try {
      db.close();
    } catch {
      // Ignore close failures during shutdown.
    }
    process.exit(0);
  });
  server.closeAllConnections();
  const force = setTimeout(() => {
    try {
      db.close();
    } catch {
      // Ignore close failures during shutdown.
    }
    process.exit(0);
  }, 1500);
  force.unref();
}

server.on('error', (error) => {
  console.error(`Open Field failed to start: ${error.message}`);
  try {
    db.close();
  } catch {
    // Ignore close failures during startup errors.
  }
  process.exit(1);
});

server.listen(config.port, config.host, () => {
  const address = server.address();
  const boundPort = typeof address === 'object' && address !== null ? address.port : config.port;
  const displayHost =
    config.host.includes(':') && !config.host.startsWith('[') ? `[${config.host}]` : config.host;
  const url = `http://${displayHost}:${boundPort}`;
  if (config.authRequired) {
    console.log(`Open Field listening at ${url}`);
    console.log('Authentication is required for /api routes (the UI prompts for the access token).');
    if (config.tokenGenerated && config.token) {
      console.log(
        `Generated access token (saved to ${path.join(config.dataDir, 'access-token')}, mode 0600): ${config.token}`,
      );
    }
  }
});

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
