import type { Connection, GenerationKind } from '../../../shared/types.ts';

export interface ProviderFilter {
  chatOnly?: boolean;
  kind?: GenerationKind;
}

export function providerHost(connection: Pick<Connection, 'baseUrl' | 'adapter'>): string {
  if (connection.adapter === 'demo') {
    return '';
  }
  try {
    return new URL(connection.baseUrl).host;
  } catch {
    return '';
  }
}

export function modelCountLabel(count: number, filter: ProviderFilter): string {
  let unit = '';
  if (filter.chatOnly) {
    unit = 'chat';
  } else if (filter.kind === 'image') {
    unit = 'image';
  } else if (filter.kind === 'video') {
    unit = 'video';
  }
  return `${count} ${unit ? `${unit} ` : ''}model${count === 1 ? '' : 's'}`;
}

export function providerSubtitle(
  connection: Pick<Connection, 'baseUrl' | 'adapter'>,
  modelCount: number,
  filter: ProviderFilter,
): string {
  return [providerHost(connection), modelCountLabel(modelCount, filter)]
    .filter((part) => part.length > 0)
    .join(' · ');
}
