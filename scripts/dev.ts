import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

const children: ChildProcess[] = [];
let shuttingDown = false;

function shutdown(code: number, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  process.exitCode = code;
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill(signal);
    }
  }
  const forceKill = setTimeout(() => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
      }
    }
  }, 2000);
  forceKill.unref();
}

function start(name: string, args: string[]): void {
  const child = spawn(process.execPath, args, { cwd: root, stdio: 'inherit' });
  children.push(child);

  child.on('error', (error) => {
    console.error(`[dev] Failed to start ${name}: ${error.message}`);
    shutdown(1);
  });

  child.on('exit', (code, signal) => {
    if (shuttingDown) {
      return;
    }
    if (code === 0 && signal === null) {
      shutdown(0);
      return;
    }
    console.error(`[dev] ${name} exited (${signal ?? `code ${code ?? 1}`})`);
    shutdown(code ?? 1);
  });
}

process.on('SIGINT', () => shutdown(130, 'SIGINT'));
process.on('SIGTERM', () => shutdown(143, 'SIGTERM'));
process.on('exit', () => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
    }
  }
});

start('server', ['--watch', 'server/index.ts']);
start('vite', ['node_modules/vite/bin/vite.js']);
