import { ApiError } from '../../shared/errors.ts';
import type { AdapterKind, Connection } from '../../shared/types.ts';
import type { Db } from '../db.ts';
import { newId } from '../lib/ids.ts';
import { keyLast4 } from '../lib/redact.ts';
import { normalizeBaseUrl } from '../lib/url.ts';

export type ConnectionSecret = Connection & { apiKey: string | null };

export interface CreateConnectionInput {
  name?: string;
  adapter: AdapterKind;
  baseUrl?: string;
  apiKey?: string | null;
  headers?: Record<string, string>;
  enabled?: boolean;
  routingPriority?: number;
  concurrency?: number;
}

export type UpdateConnectionPatch = {
  name?: string;
  adapter?: AdapterKind;
  baseUrl?: string;
  apiKey?: string | null;
  headers?: Record<string, string> | null;
  enabled?: boolean;
  routingPriority?: number;
  concurrency?: number;
};

interface ConnectionRow {
  id: string;
  name: string;
  adapter: string;
  base_url: string;
  api_key: string | null;
  headers_json: string;
  enabled: number;
  routing_priority: number;
  concurrency: number;
  created_at: string;
  last_sync_at: string | null;
}

const ADAPTERS: readonly AdapterKind[] = ['openai', 'openrouter', 'demo'];
const FORBIDDEN_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'authorization',
]);
// RFC 7230 token characters restricted to the documented safe subset.
const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/;

const DEFAULT_NAMES: Record<AdapterKind, string> = {
  openrouter: 'OpenRouter',
  openai: 'Local server',
  demo: 'Demo',
};

const DEFAULT_BASE_URLS: Partial<Record<AdapterKind, string>> = {
  openrouter: 'https://openrouter.ai/api/v1',
  demo: 'demo://local',
};

const DEFAULT_CONCURRENCY: Record<AdapterKind, number> = {
  openai: 1,
  openrouter: 2,
  demo: 1,
};

function invalid(message: string): ApiError {
  return new ApiError(400, 'invalid_request', message);
}

function parseAdapter(value: unknown): AdapterKind {
  if (typeof value !== 'string' || !ADAPTERS.includes(value as AdapterKind)) {
    throw invalid('adapter must be one of "openai", "openrouter", or "demo".');
  }
  return value as AdapterKind;
}

function parseName(value: unknown): string {
  if (typeof value !== 'string') {
    throw invalid('name must be a string.');
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 80) {
    throw invalid('name must be 1-80 characters after trimming.');
  }
  return trimmed;
}

function parseEnabled(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw invalid('enabled must be a boolean.');
  }
  return value;
}

function parseIntInRange(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw invalid(`${field} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function parseApiKey(value: unknown, field = 'apiKey'): string {
  if (typeof value !== 'string') {
    throw invalid(`${field} must be a non-empty string or null.`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw invalid(`${field} must be a non-empty string or null.`);
  }
  return trimmed;
}

function parseHeaders(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalid('headers must be an object of header name/value pairs.');
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > 20) {
    throw invalid('headers must have at most 20 entries.');
  }
  const result: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [rawName, rawValue] of entries) {
    const name = rawName.trim();
    if (name.length === 0) {
      throw invalid('Header name must not be empty.');
    }
    if (!HEADER_NAME_RE.test(name)) {
      throw invalid(`Header name "${name}" contains invalid characters.`);
    }
    const lower = name.toLowerCase();
    if (FORBIDDEN_HEADERS.has(lower)) {
      throw invalid(`Header "${name}" is not allowed; use the API key field for authorization.`);
    }
    if (seen.has(lower)) {
      throw invalid(`Header "${name}" is duplicated.`);
    }
    if (typeof rawValue !== 'string') {
      throw invalid(`Header "${name}" value must be a string.`);
    }
    if (/[\r\n]/.test(rawValue)) {
      throw invalid(`Header "${name}" value must not contain CR or LF.`);
    }
    seen.add(lower);
    result[name] = rawValue;
  }
  return result;
}

function parseBaseUrl(raw: unknown, adapter: AdapterKind): string {
  if (typeof raw !== 'string') {
    throw invalid('baseUrl must be a string.');
  }
  return normalizeBaseUrl(raw, adapter);
}

function resolveCreateBaseUrl(input: CreateConnectionInput, adapter: AdapterKind): string {
  if (adapter === 'demo') {
    if (input.baseUrl !== undefined && input.baseUrl !== null) {
      if (typeof input.baseUrl !== 'string') {
        throw invalid('baseUrl must be a string.');
      }
      return normalizeBaseUrl(input.baseUrl, 'demo');
    }
    return 'demo://local';
  }
  const raw = input.baseUrl ?? DEFAULT_BASE_URLS[adapter];
  if (raw === undefined) {
    throw invalid('baseUrl is required for this adapter.');
  }
  return parseBaseUrl(raw, adapter);
}

function headersFromJson(text: string): Record<string, string> {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string') {
        result[key] = value;
      }
    }
    return result;
  } catch {
    return {};
  }
}

function rowToPublic(row: ConnectionRow): Connection {
  return {
    id: row.id,
    name: row.name,
    adapter: row.adapter as AdapterKind,
    baseUrl: row.base_url,
    hasKey: row.api_key !== null && row.api_key !== '',
    keyLast4: row.api_key ? keyLast4(row.api_key) : null,
    headers: headersFromJson(row.headers_json),
    enabled: Boolean(row.enabled),
    routingPriority: row.routing_priority,
    concurrency: row.concurrency,
    createdAt: row.created_at,
    lastSyncAt: row.last_sync_at,
  };
}

function rowToSecret(row: ConnectionRow): ConnectionSecret {
  return { ...rowToPublic(row), apiKey: row.api_key };
}

function loadRow(db: Db, id: string): ConnectionRow | undefined {
  return db.get<ConnectionRow>('SELECT * FROM connections WHERE id = ?', id);
}

export function createConnection(db: Db, input: CreateConnectionInput): Connection {
  if (typeof input !== 'object' || input === null) {
    throw invalid('Connection body must be an object.');
  }
  const adapter = parseAdapter(input.adapter);
  const name =
    input.name === undefined || input.name === null
      ? DEFAULT_NAMES[adapter]
      : parseName(input.name);
  const baseUrl = resolveCreateBaseUrl(input, adapter);
  const enabled = input.enabled === undefined ? true : parseEnabled(input.enabled);
  const routingPriority =
    input.routingPriority === undefined
      ? 100
      : parseIntInRange(input.routingPriority, 'routingPriority', 0, 9999);
  const requestedConcurrency =
    input.concurrency === undefined
      ? DEFAULT_CONCURRENCY[adapter]
      : parseIntInRange(input.concurrency, 'concurrency', 1, 4);
  const concurrency = adapter === 'demo' ? 1 : requestedConcurrency;
  const headers = input.headers === undefined ? {} : parseHeaders(input.headers);

  let apiKey: string | null = null;
  if (adapter !== 'demo' && input.apiKey !== undefined && input.apiKey !== null) {
    apiKey = parseApiKey(input.apiKey);
  }

  const id = newId('con');
  const now = new Date().toISOString();
  db.run(
    `INSERT INTO connections
      (id, name, adapter, base_url, api_key, headers_json, enabled, routing_priority, concurrency, created_at, last_sync_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    name,
    adapter,
    baseUrl,
    apiKey,
    JSON.stringify(headers),
    enabled ? 1 : 0,
    routingPriority,
    concurrency,
    now,
    null,
  );
  return rowToPublic(loadRow(db, id)!);
}

export function listConnections(db: Db): Connection[] {
  return db
    .all<ConnectionRow>(
      'SELECT * FROM connections ORDER BY routing_priority ASC, created_at ASC, rowid ASC',
    )
    .map(rowToPublic);
}

export function getConnection(db: Db, id: string): Connection | null {
  const row = loadRow(db, id);
  return row ? rowToPublic(row) : null;
}

export function getConnectionSecret(db: Db, id: string): ConnectionSecret | null {
  const row = loadRow(db, id);
  return row ? rowToSecret(row) : null;
}

export function updateConnection(db: Db, id: string, patch: UpdateConnectionPatch): Connection {
  const existing = loadRow(db, id);
  if (!existing) {
    throw new ApiError(404, 'not_found', 'Connection not found.');
  }
  if (typeof patch !== 'object' || patch === null) {
    throw invalid('Connection patch must be an object.');
  }

  const existingAdapter = existing.adapter as AdapterKind;
  const existingPublic = rowToPublic(existing);

  const adapter =
    patch.adapter === undefined ? existingAdapter : parseAdapter(patch.adapter);
  const adapterChanged = adapter !== existingAdapter;

  // Name
  const name =
    patch.name === undefined
      ? existing.name
      : patch.name === null
        ? DEFAULT_NAMES[adapter]
        : parseName(patch.name);

  // Base URL (demo always forces demo://local; changing adapter requires a usable URL)
  let baseUrl: string;
  if (adapter === 'demo') {
    if (patch.baseUrl !== undefined) {
      if (typeof patch.baseUrl !== 'string') {
        throw invalid('baseUrl must be a string.');
      }
      normalizeBaseUrl(patch.baseUrl, 'demo');
    }
    baseUrl = 'demo://local';
  } else if (patch.baseUrl !== undefined) {
    baseUrl = parseBaseUrl(patch.baseUrl, adapter);
  } else if (adapterChanged) {
    if (adapter === 'openrouter') {
      baseUrl = DEFAULT_BASE_URLS.openrouter!;
    } else if (existing.base_url.startsWith('http://') || existing.base_url.startsWith('https://')) {
      baseUrl = normalizeBaseUrl(existing.base_url, adapter);
    } else {
      throw invalid('baseUrl is required when changing to the openai adapter.');
    }
  } else {
    baseUrl = existing.base_url;
  }
  const baseUrlChanged = baseUrl !== existing.base_url;

  // Enabled / priority / concurrency
  const enabled = patch.enabled === undefined ? existingPublic.enabled : parseEnabled(patch.enabled);
  const routingPriority =
    patch.routingPriority === undefined
      ? existing.routing_priority
      : parseIntInRange(patch.routingPriority, 'routingPriority', 0, 9999);
  const requestedConcurrency =
    patch.concurrency === undefined
      ? adapterChanged
        ? DEFAULT_CONCURRENCY[adapter]
        : existing.concurrency
      : parseIntInRange(patch.concurrency, 'concurrency', 1, 4);
  const concurrency = adapter === 'demo' ? 1 : requestedConcurrency;

  // Headers
  let headers: Record<string, string>;
  if (patch.headers === undefined) {
    headers = existingPublic.headers;
  } else if (patch.headers === null) {
    headers = {};
  } else {
    headers = parseHeaders(patch.headers);
  }

  // API key: omitted keeps, null clears, non-empty replaces; demo always clears.
  let apiKey: string | null;
  if (adapter === 'demo') {
    apiKey = null;
  } else if (patch.apiKey === undefined) {
    apiKey = existing.api_key;
  } else if (patch.apiKey === null) {
    apiKey = null;
  } else {
    apiKey = parseApiKey(patch.apiKey);
  }

  const syncReset = adapterChanged || baseUrlChanged;
  const lastSyncAt = syncReset ? null : existing.last_sync_at;
  const now = new Date().toISOString();

  db.transaction(() => {
    db.run(
      `UPDATE connections SET
         name = ?, adapter = ?, base_url = ?, api_key = ?, headers_json = ?,
         enabled = ?, routing_priority = ?, concurrency = ?, last_sync_at = ?
       WHERE id = ?`,
      name,
      adapter,
      baseUrl,
      apiKey,
      JSON.stringify(headers),
      enabled ? 1 : 0,
      routingPriority,
      concurrency,
      lastSyncAt,
      id,
    );
    if (syncReset) {
      db.run('DELETE FROM models WHERE connection_id = ?', id);
    }
  });

  return rowToPublic(loadRow(db, id)!);
}

export function ensureNoActiveJobs(db: Db, id: string): void {
  const active = db.get<{ id: string }>(
    `SELECT id FROM jobs
      WHERE connection_id = ? AND state IN ('queued', 'submitting', 'polling')
      LIMIT 1`,
    id,
  );
  if (active) {
    throw new ApiError(409, 'connection_busy', 'Connection has active jobs and cannot be deleted.');
  }
}

export function toPublicConnection(secret: ConnectionSecret): Connection {
  const { apiKey, ...rest } = secret;
  return {
    ...rest,
    hasKey: apiKey !== null && apiKey !== '',
    keyLast4: apiKey ? keyLast4(apiKey) : null,
  };
}

export function deleteConnection(db: Db, id: string): void {
  const existing = loadRow(db, id);
  if (!existing) {
    throw new ApiError(404, 'not_found', 'Connection not found.');
  }
  ensureNoActiveJobs(db, id);
  db.transaction(() => {
    db.run('DELETE FROM models WHERE connection_id = ?', id);
    db.run('DELETE FROM connections WHERE id = ?', id);
  });
}
