const REDACTED = '[REDACTED]';

const BEARER_TOKEN = /\bBearer\s+(?!\[REDACTED\])[A-Za-z0-9._~+/=-]+/gi;
const KEY_SHAPED_TOKEN = /\bsk-(?:or-|proj-|ant-|live-)?[A-Za-z0-9_-]{4,}\b/g;

export type SecretList = readonly (string | null | undefined)[];

export function redactSecrets(text: string, secrets: SecretList = []): string {
  let output = text;

  const uniqueSecrets = [
    ...new Set(
      secrets.filter((secret): secret is string => typeof secret === 'string' && secret.length > 0),
    ),
  ].sort((a, b) => b.length - a.length);

  for (const secret of uniqueSecrets) {
    output = output.split(secret).join(REDACTED);
  }

  output = output.replace(BEARER_TOKEN, `Bearer ${REDACTED}`);
  output = output.replace(KEY_SHAPED_TOKEN, REDACTED);
  return output;
}

export function keyLast4(key: string): string | null {
  if (!key) {
    return null;
  }
  return key.slice(-4);
}

export type LogSink = Pick<Console, 'info' | 'warn' | 'error'>;

export function createRedactedLogger(base: LogSink, secrets: () => SecretList): LogSink {
  const scrub = (args: unknown[]): Parameters<LogSink['info']> => {
    const list = secrets();
    return args.map((arg) => {
      if (typeof arg === 'string') {
        return redactSecrets(arg, list);
      }
      if (arg instanceof Error) {
        return redactSecrets(arg.stack ?? arg.message, list);
      }
      return arg;
    }) as Parameters<LogSink['info']>;
  };

  return {
    info: (...args: unknown[]) => base.info(...scrub(args)),
    warn: (...args: unknown[]) => base.warn(...scrub(args)),
    error: (...args: unknown[]) => base.error(...scrub(args)),
  };
}
