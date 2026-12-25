import { ApiError } from '../../shared/errors.ts';

const INVALID_BASE_URL = 'Base URL must be an http:// or https:// URL.';

export function normalizeBaseUrl(raw: string, adapter: string): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';

  if (adapter === 'demo') {
    if (trimmed === '' || /^demo:\/\/local\/?$/i.test(trimmed)) {
      return 'demo://local';
    }
    throw new ApiError(400, 'invalid_request', 'Demo connections use demo://local as their base URL.');
  }

  if (trimmed === '') {
    throw new ApiError(400, 'invalid_request', 'Base URL is required.');
  }
  const hasControlChar = [...trimmed].some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code <= 0x1f || code === 0x7f;
  });
  if (hasControlChar || /\s/.test(trimmed)) {
    throw new ApiError(400, 'invalid_request', 'Base URL must not contain whitespace or control characters.');
  }
  if (trimmed.includes('?') || trimmed.includes('#')) {
    throw new ApiError(400, 'invalid_request', 'Base URL must not include a query string or fragment.');
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new ApiError(400, 'invalid_request', INVALID_BASE_URL);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ApiError(400, 'invalid_request', INVALID_BASE_URL);
  }
  if (url.username !== '' || url.password !== '') {
    throw new ApiError(400, 'invalid_request', 'Base URL must not include credentials.');
  }
  if (!url.hostname) {
    throw new ApiError(400, 'invalid_request', INVALID_BASE_URL);
  }

  const pathname = url.pathname.replace(/\/+$/, '');
  return `${url.protocol}//${url.host}${pathname}`;
}

export function normalizeHostname(host: string): string {
  let value = host.trim().toLowerCase();
  if (value.startsWith('[') && value.endsWith(']')) {
    value = value.slice(1, -1);
  }
  while (value.endsWith('.')) {
    value = value.slice(0, -1);
  }
  return value;
}

export function isLoopbackHost(host: string): boolean {
  const value = normalizeHostname(host);
  return value === 'localhost' || value === '127.0.0.1' || value === '::1';
}

function parseIpv4(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const value = Number(part);
    if (value > 255) {
      return null;
    }
    octets.push(value);
  }
  return octets;
}

function isPrivateIpv4(octets: number[]): boolean {
  const [a, b] = octets as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a >= 224) return true; // multicast, reserved, broadcast
  return false;
}

function parseIpv6(raw: string): number[] | null {
  let value = raw.toLowerCase();
  const zoneIndex = value.indexOf('%');
  if (zoneIndex >= 0) {
    value = value.slice(0, zoneIndex);
  }
  if (value === '' || !value.includes(':')) {
    return null;
  }

  const halves = value.split('::');
  if (halves.length > 2) {
    return null;
  }

  const parseGroups = (part: string, allowEmbeddedIpv4: boolean): number[] | null => {
    if (part === '') {
      return [];
    }
    const pieces = part.split(':');
    const groups: number[] = [];
    for (let index = 0; index < pieces.length; index += 1) {
      const piece = pieces[index] ?? '';
      if (piece.includes('.')) {
        if (!allowEmbeddedIpv4 || index !== pieces.length - 1) {
          return null;
        }
        const octets = parseIpv4(piece);
        if (!octets) {
          return null;
        }
        groups.push(((octets[0] ?? 0) << 8) | (octets[1] ?? 0));
        groups.push(((octets[2] ?? 0) << 8) | (octets[3] ?? 0));
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(piece)) {
          return null;
        }
        groups.push(Number.parseInt(piece, 16));
      }
    }
    return groups;
  };

  if (halves.length === 1) {
    const groups = parseGroups(value, true);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseGroups(halves[0] ?? '', false);
  const right = parseGroups(halves[1] ?? '', true);
  if (!left || !right) {
    return null;
  }
  const missing = 8 - left.length - right.length;
  if (missing < 1) {
    return null;
  }
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isPrivateIpv6(groups: number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  const firstFiveZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;

  // :: (unspecified) and ::1 (loopback)
  if (firstFiveZero && g5 === 0 && g6 === 0 && g7 <= 1) {
    return true;
  }
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
  if (firstFiveZero && (g5 === 0xffff || g5 === 0)) {
    const octets = [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff];
    return isPrivateIpv4(octets);
  }
  if ((g0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfec0) return true; // deprecated site-local fec0::/10
  if ((g0 & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((g0 & 0xff00) === 0xff00) return true; // multicast ff00::/8
  return false;
}

export function isPrivateHost(host: string): boolean {
  const value = normalizeHostname(host);
  if (value === '') {
    return false;
  }
  if (value === 'localhost' || value.endsWith('.localhost') || value.endsWith('.local')) {
    return true;
  }

  const ipv4 = parseIpv4(value);
  if (ipv4) {
    return isPrivateIpv4(ipv4);
  }

  const ipv6 = parseIpv6(value);
  if (ipv6) {
    return isPrivateIpv6(ipv6);
  }

  return false;
}
