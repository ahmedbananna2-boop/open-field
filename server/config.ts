import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { ensureDataDirs, PRIVATE_FILE_MODE } from './lib/files.ts';
import { isLoopbackHost } from './lib/url.ts';

export const VERSION = '0.1.0';
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 4780;
export const DEFAULT_MAX_BYTES = 200 * 1024 * 1024;

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  staticDir: string;
  token: string | null;
  tokenGenerated: boolean;
  authRequired: boolean;
  maxUploadBytes: number;
  maxMediaBytes: number;
  version: string;
}

function parsePort(raw: string, source: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${source}: ${raw}`);
  }
  const port = Number(trimmed);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid ${source}: ${raw}`);
  }
  return port;
}

function parseByteLimit(raw: string | undefined, name: string): number {
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_MAX_BYTES;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${name}: ${raw}`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Invalid ${name}: ${raw}`);
  }
  return value;
}

function resolveDataDir(env: NodeJS.ProcessEnv): string {
  const raw = env.OPENFIELD_DATA_DIR?.trim();
  if (!raw) {
    return path.join(homedir(), '.open-field');
  }
  if (raw === '~') {
    return homedir();
  }
  if (raw.startsWith('~/')) {
    return path.join(homedir(), raw.slice(2));
  }
  return path.resolve(raw);
}

interface ParsedArgs {
  port?: string;
  host?: string;
}

function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (arg === '--port' || arg === '--host') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`${arg} requires a value`);
      }
      if (arg === '--port') {
        parsed.port = value;
      } else {
        parsed.host = value;
      }
      index += 1;
    } else if (arg.startsWith('--port=')) {
      parsed.port = arg.slice('--port='.length);
    } else if (arg.startsWith('--host=')) {
      parsed.host = arg.slice('--host='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return parsed;
}

function readAccessToken(tokenPath: string): string | null {
  if (!existsSync(tokenPath)) {
    return null;
  }
  const token = readFileSync(tokenPath, 'utf8').trim();
  if (!token) {
    return null;
  }
  chmodSync(tokenPath, PRIVATE_FILE_MODE);
  return token;
}

function writeAccessToken(tokenPath: string, token: string): void {
  writeFileSync(tokenPath, `${token}\n`, { mode: PRIVATE_FILE_MODE });
  chmodSync(tokenPath, PRIVATE_FILE_MODE);
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  argv: string[] = process.argv.slice(2),
): Config {
  const args = parseArgs(argv);

  const rawPort = args.port ?? (env.PORT?.trim() || undefined);
  const port = rawPort === undefined ? DEFAULT_PORT : parsePort(rawPort, 'port');

  const rawHost = args.host ?? (env.HOST?.trim() || undefined);
  const host = rawHost === undefined ? DEFAULT_HOST : rawHost.trim();
  if (!host || /[\s/]/.test(host) || host.includes('://')) {
    throw new Error(`Invalid host: ${rawHost ?? ''}`);
  }
  if (args.host !== undefined && args.host.trim() === '') {
    throw new Error('Invalid host: --host requires a value');
  }

  const dataDir = resolveDataDir(env);
  const { dataDir: resolvedDataDir } = ensureDataDirs(dataDir);
  const staticDir = path.resolve(import.meta.dirname, '..', 'dist');

  const envTokenRaw = env.OPENFIELD_TOKEN;
  const envToken =
    typeof envTokenRaw === 'string' && envTokenRaw.trim() !== '' ? envTokenRaw.trim() : null;

  const loopback = isLoopbackHost(host);
  const authRequired = !loopback;
  let token: string | null = envToken;
  let tokenGenerated = false;

  if (authRequired && !token) {
    const tokenPath = path.join(resolvedDataDir, 'access-token');
    token = readAccessToken(tokenPath);
    if (!token) {
      token = randomBytes(32).toString('hex');
      writeAccessToken(tokenPath, token);
      tokenGenerated = true;
    }
  }

  return {
    host,
    port,
    dataDir: resolvedDataDir,
    staticDir,
    token,
    tokenGenerated,
    authRequired,
    maxUploadBytes: parseByteLimit(env.OPENFIELD_MAX_UPLOAD_BYTES, 'OPENFIELD_MAX_UPLOAD_BYTES'),
    maxMediaBytes: parseByteLimit(env.OPENFIELD_MAX_MEDIA_BYTES, 'OPENFIELD_MAX_MEDIA_BYTES'),
    version: VERSION,
  };
}
