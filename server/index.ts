import { createServer } from 'node:http';
import { createApp } from './app.ts';

const host = '127.0.0.1';
const rawPort = process.env.PORT?.trim();
const port = rawPort ? Number(rawPort) : 4780;

if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`Invalid PORT: ${rawPort}`);
  process.exit(1);
}

const server = createServer(createApp());

server.on('error', (error) => {
  console.error(`Open Field failed to start: ${error.message}`);
  process.exitCode = 1;
});

server.listen(port, host, () => {
  console.log(`Open Field listening at http://${host}:${port}`);
});
