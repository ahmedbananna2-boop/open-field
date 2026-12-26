export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export interface WaitForOptions {
  timeoutMs?: number;
  intervalMs?: number;
  label?: string;
}

/** Poll `predicate` until it returns a truthy value or the timeout expires. */
export async function waitFor<T>(
  predicate: () => T | Promise<T>,
  options: WaitForOptions = {},
): Promise<NonNullable<T>> {
  const timeoutMs = options.timeoutMs ?? 3000;
  const intervalMs = options.intervalMs ?? 10;
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() <= deadline) {
    try {
      const value = await predicate();
      if (value) {
        return value as NonNullable<T>;
      }
    } catch (error) {
      lastError = error;
    }
    await delay(intervalMs);
  }
  const suffix = options.label ? ` (${options.label})` : '';
  const cause =
    lastError instanceof Error
      ? ` Last error: ${lastError.message}`
      : lastError !== undefined
        ? ` Last error: ${String(lastError)}`
        : '';
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition${suffix}.${cause}`);
}

export interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
