import { randomBytes } from 'node:crypto';

export type IdPrefix = 'con' | 'gen' | 'job' | 'ast' | 'fld' | 'char';

export function newId(prefix: IdPrefix): string {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(5).toString('hex')}`;
}
