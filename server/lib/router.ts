import type { IncomingMessage, ServerResponse } from 'node:http';
import { ApiError } from '../../shared/errors.ts';

export interface RouteContext {
  url: URL;
  params: Record<string, string>;
}

export type RouteHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  ctx: RouteContext,
) => void | Promise<void>;

export type NextFunction = () => void;

export interface RouteMatch {
  pattern: string;
  handler: RouteHandler;
  params: Record<string, string>;
}

export interface Router {
  /** Register a handler for `method` at `pattern` (`/api/things/:id`). */
  add(method: string, pattern: string, handler: RouteHandler): Router;
  /** Find a matching route and decode its `:params` (throws 400 on bad encoding). */
  match(method: string, pathname: string): RouteMatch | null;
  /**
   * Run the matching route handler and resolve true. When nothing matches,
   * invoke `next` (if given) and resolve false. Handler errors propagate.
   */
  handle(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    next?: NextFunction,
  ): Promise<boolean>;
}

interface Route {
  method: string;
  pattern: string;
  regex: RegExp;
  paramNames: string[];
  handler: RouteHandler;
}

function compilePattern(pattern: string): { regex: RegExp; paramNames: string[] } {
  if (!pattern.startsWith('/')) {
    throw new Error(`Route pattern must start with "/": ${pattern}`);
  }
  const segments = pattern.split('/').slice(1);
  const paramNames: string[] = [];
  const parts: string[] = [];

  for (const segment of segments) {
    if (segment.startsWith(':')) {
      const name = segment.slice(1);
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        throw new Error(`Invalid route parameter in pattern: ${pattern}`);
      }
      if (paramNames.includes(name)) {
        throw new Error(`Duplicate route parameter "${name}" in pattern: ${pattern}`);
      }
      paramNames.push(name);
      parts.push('([^/]+)');
    } else if (segment.includes(':')) {
      throw new Error(`Route parameters must occupy a whole segment: ${pattern}`);
    } else {
      parts.push(segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    }
  }

  return { regex: new RegExp(`^/${parts.join('/')}$`), paramNames };
}

export function createRouter(): Router {
  const routes: Route[] = [];

  function find(method: string, pathname: string): RouteMatch | null {
    const upper = method.toUpperCase();
    for (const route of routes) {
      if (route.method !== upper) {
        continue;
      }
      const result = route.regex.exec(pathname);
      if (!result) {
        continue;
      }
      const params: Record<string, string> = {};
      for (let index = 0; index < route.paramNames.length; index += 1) {
        const name = route.paramNames[index];
        if (name === undefined) {
          continue;
        }
        const raw = result[index + 1] ?? '';
        try {
          params[name] = decodeURIComponent(raw);
        } catch {
          throw new ApiError(400, 'invalid_request', 'Malformed URL encoding in path parameter.');
        }
      }
      return { pattern: route.pattern, handler: route.handler, params };
    }
    return null;
  }

  return {
    add(method: string, pattern: string, handler: RouteHandler): Router {
      const { regex, paramNames } = compilePattern(pattern);
      routes.push({ method: method.toUpperCase(), pattern, regex, paramNames, handler });
      return this;
    },
    match(method: string, pathname: string): RouteMatch | null {
      return find(method, pathname);
    },
    async handle(
      req: IncomingMessage,
      res: ServerResponse,
      url: URL,
      next?: NextFunction,
    ): Promise<boolean> {
      const matched = find(req.method ?? 'GET', url.pathname);
      if (!matched) {
        next?.();
        return false;
      }
      await matched.handler(req, res, { url, params: matched.params });
      return true;
    },
  };
}
