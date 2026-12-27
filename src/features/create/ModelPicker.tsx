import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Search,
  Star,
} from 'lucide-react';
import {
  favoriteKey,
  type Connection,
  type GenerationKind,
  type ModelRecord,
  type Target,
} from '../../../shared/types.ts';
import { useStudio } from '../../store/studio.ts';
import { groupModelOptions, type ModelOption } from '../connections/connection-logic.ts';
import { modelCountLabel, providerSubtitle } from './model-picker-logic.ts';

export interface ModelPickerProps {
  value: Target;
  onChange: (target: Target) => void;
  connections: Connection[];
  modelsByConnection: Record<string, ModelRecord[]>;
  allowAuto?: boolean;
  chatOnly?: boolean;
  kind?: GenerationKind;
  compatible?: (record: ModelRecord, connection: Connection) => string | null;
  includeDemo?: boolean;
  disabled?: boolean;
  autoHint?: string;
  ariaLabel?: string;
  className?: string;
}

interface PickerRow {
  key: string;
  option: ModelOption;
  connectionName: string;
}

type PickerScreen =
  | { kind: 'providers' }
  | { kind: 'favorites' }
  | { kind: 'connection'; connectionId: string };

type ProviderEntry =
  | { kind: 'auto'; key: 'auto'; hint?: string }
  | { kind: 'favorites'; key: 'favorites'; count: number }
  | { kind: 'connection'; key: string; connection: Connection; count: number };

function textMatches(haystack: string, query: string): boolean {
  return query.length === 0 || haystack.toLowerCase().includes(query);
}

function rowMatches(row: PickerRow, query: string): boolean {
  if (query.length === 0) {
    return true;
  }
  return textMatches(
    [
      row.option.record.descriptor.displayName,
      row.option.record.modelId,
      row.connectionName,
    ].join(' '),
    query,
  );
}

export function ModelPicker({
  value,
  onChange,
  connections,
  modelsByConnection,
  allowAuto = false,
  chatOnly = false,
  kind,
  compatible,
  includeDemo = true,
  disabled = false,
  autoHint,
  ariaLabel = 'Choose a model',
  className = '',
}: ModelPickerProps) {
  const listboxId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const favorites = useStudio((state) => state.settings?.favoriteModels ?? []);
  const updateSettings = useStudio((state) => state.updateSettings);
  const toast = useStudio((state) => state.toast);
  const [open, setOpen] = useState(false);
  const [screen, setScreen] = useState<PickerScreen>({ kind: 'providers' });
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const groups = useMemo(
    () =>
      groupModelOptions(connections, modelsByConnection, {
        chatOnly,
        kind,
        compatible,
        favorites,
        includeDisabled: false,
        includeDemo,
      }),
    [connections, modelsByConnection, chatOnly, kind, compatible, favorites, includeDemo],
  );

  const rows: PickerRow[] = useMemo(
    () =>
      groups.flatMap((group) =>
        group.models.map((option) => ({
          key: `${option.record.connectionId}::${option.record.modelId}`,
          option,
          connectionName: group.connection.name,
        })),
      ),
    [groups],
  );

  const favoriteRows = useMemo(() => rows.filter((row) => row.option.favorite), [rows]);

  const activeGroup =
    screen.kind === 'connection'
      ? groups.find((group) => group.connection.id === screen.connectionId)
      : undefined;
  const screenKind: PickerScreen['kind'] =
    screen.kind === 'connection' && !activeGroup ? 'providers' : screen.kind;
  const screenConnectionId =
    screenKind === 'connection' && screen.kind === 'connection' ? screen.connectionId : null;
  const screenKey = screenConnectionId ? `connection:${screenConnectionId}` : screenKind;
  const lastScreenKeyRef = useRef(screenKey);

  useEffect(() => {
    if (lastScreenKeyRef.current === screenKey) {
      return;
    }
    lastScreenKeyRef.current = screenKey;
    setQuery('');
    setActiveIndex(0);
  }, [screenKey]);

  const providerEntries = useMemo(() => {
    const out: ProviderEntry[] = [];
    if (allowAuto && !chatOnly) {
      out.push({ kind: 'auto', key: 'auto', hint: autoHint });
    }
    if (favoriteRows.length > 0) {
      out.push({ kind: 'favorites', key: 'favorites', count: favoriteRows.length });
    }
    for (const group of groups) {
      out.push({
        kind: 'connection',
        key: `connection:${group.connection.id}`,
        connection: group.connection,
        count: group.models.length,
      });
    }
    return out;
  }, [allowAuto, chatOnly, autoHint, groups, favoriteRows]);

  const screenRows: PickerRow[] = useMemo(() => {
    if (screenKind === 'favorites') {
      return favoriteRows;
    }
    if (screenKind === 'connection' && screenConnectionId) {
      return rows.filter((row) => row.option.record.connectionId === screenConnectionId);
    }
    return [];
  }, [screenKind, screenConnectionId, rows, favoriteRows]);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredModelRows = useMemo(
    () => screenRows.filter((row) => rowMatches(row, normalizedQuery)),
    [screenRows, normalizedQuery],
  );

  const selectableIndices = useMemo(() => {
    if (screenKind === 'providers') {
      return providerEntries.map((_, index) => index);
    }
    return filteredModelRows
      .map((row, index) => (row.option.disabledReason === null ? index : -1))
      .filter((index) => index >= 0);
  }, [screenKind, providerEntries, filteredModelRows]);

  const entryCount =
    screenKind === 'providers' ? providerEntries.length : filteredModelRows.length;
  const clampedActiveIndex = activeIndex < entryCount ? activeIndex : 0;
  const effectiveActiveIndex =
    screenKind === 'providers' || selectableIndices.includes(clampedActiveIndex)
      ? clampedActiveIndex
      : (selectableIndices[0] ?? clampedActiveIndex);

  const pinnedRow =
    value.mode === 'pinned'
      ? rows.find((row) => row.key === `${value.connectionId}::${value.modelId}`)
      : undefined;
  const pinnedConnection =
    value.mode === 'pinned'
      ? connections.find((connection) => connection.id === value.connectionId)
      : undefined;
  const favoritesSelected =
    value.mode === 'pinned' &&
    favoriteRows.some(
      (row) =>
        row.option.record.connectionId === value.connectionId &&
        row.option.record.modelId === value.modelId,
    );
  const noOptions = rows.length === 0 && !(allowAuto && !chatOnly);

  useEffect(() => {
    if (!open) {
      return;
    }
    const target = screenKey === 'providers' ? listRef.current : searchRef.current;
    const timer = window.setTimeout(() => target?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open, screenKey]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node | null;
      if (!target) {
        return;
      }
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  function openPicker(): void {
    setScreen({ kind: 'providers' });
    setQuery('');
    setActiveIndex(0);
    setOpen(true);
  }

  function closePicker(returnFocus: boolean): void {
    setOpen(false);
    if (returnFocus) {
      window.setTimeout(() => triggerRef.current?.focus(), 0);
    }
  }

  function goToScreen(next: PickerScreen): void {
    setScreen(next);
    setQuery('');
    setActiveIndex(0);
  }

  function activateProvider(entry: ProviderEntry): void {
    if (entry.kind === 'auto') {
      onChange({ mode: 'auto' });
      closePicker(true);
      return;
    }
    if (entry.kind === 'favorites') {
      goToScreen({ kind: 'favorites' });
      return;
    }
    goToScreen({ kind: 'connection', connectionId: entry.connection.id });
  }

  function chooseModel(row: PickerRow): void {
    if (row.option.disabledReason !== null) {
      return;
    }
    onChange({
      mode: 'pinned',
      connectionId: row.option.record.connectionId,
      modelId: row.option.record.modelId,
    });
    closePicker(true);
  }

  function moveActive(direction: 1 | -1): void {
    if (selectableIndices.length === 0) {
      return;
    }
    const currentPosition = selectableIndices.indexOf(activeIndex);
    const nextPosition =
      currentPosition < 0
        ? direction === 1
          ? 0
          : selectableIndices.length - 1
        : (currentPosition + direction + selectableIndices.length) % selectableIndices.length;
    setActiveIndex(selectableIndices[nextPosition]!);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveActive(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveActive(-1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(selectableIndices[0] ?? 0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(selectableIndices[selectableIndices.length - 1] ?? 0);
    } else if (event.key === 'Enter' || (event.key === ' ' && screenKind === 'providers')) {
      if (event.target instanceof Element && event.target.closest('.model-picker__back')) {
        return;
      }
      event.preventDefault();
      if (screenKind === 'providers') {
        const entry = providerEntries[effectiveActiveIndex];
        if (entry) {
          activateProvider(entry);
        }
      } else {
        const row = filteredModelRows[effectiveActiveIndex];
        if (row) {
          chooseModel(row);
        }
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (screenKind === 'providers') {
        closePicker(true);
      } else {
        goToScreen({ kind: 'providers' });
      }
    }
  }

  async function toggleFavorite(row: PickerRow): Promise<void> {
    const key = favoriteKey(row.option.record.connectionId, row.option.record.modelId);
    const current = useStudio.getState().settings?.favoriteModels ?? [];
    const next = current.includes(key)
      ? current.filter((item) => item !== key)
      : [...current, key];
    const ok = await updateSettings({ favoriteModels: next });
    if (!ok) {
      toast('Could not update favorites.', 'danger');
    }
  }

  const triggerLabel =
    value.mode === 'auto'
      ? 'Auto'
      : pinnedRow
        ? `${pinnedRow.connectionName} / ${pinnedRow.option.record.descriptor.displayName}`
        : pinnedConnection
          ? `${pinnedConnection.name} / ${value.modelId}`
          : value.modelId;
  const showDemoBadge = value.mode === 'pinned' && pinnedConnection?.adapter === 'demo';
  const triggerCaption =
    value.mode === 'auto'
      ? autoHint ?? (allowAuto ? 'Best available enabled model' : undefined)
      : pinnedRow
        ? pinnedRow.option.record.modelId
        : pinnedConnection
          ? pinnedConnection.baseUrl
          : undefined;

  const renderedProviders: ReactElement[] = providerEntries.map((entry, index) => {
    const active = effectiveActiveIndex === index;
    if (entry.kind === 'auto') {
      const selected = value.mode === 'auto';
      return (
        <button
          key={entry.key}
          type="button"
          role="option"
          aria-selected={selected}
          className={[
            'model-picker__option',
            'model-picker__option--auto',
            selected ? 'model-picker__option--selected' : '',
            active ? 'model-picker__option--active' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          tabIndex={-1}
          onMouseEnter={() => setActiveIndex(index)}
          onClick={() => activateProvider(entry)}
        >
          <span className="model-picker__option-copy">
            <span className="model-picker__option-name">Auto</span>
            {entry.hint ? (
              <span className="model-picker__option-sub">{entry.hint}</span>
            ) : null}
          </span>
          {selected ? (
            <Check size={16} aria-hidden="true" className="model-picker__check" />
          ) : null}
        </button>
      );
    }

    const connection = entry.kind === 'connection' ? entry.connection : null;
    const selected = connection
      ? value.mode === 'pinned' && value.connectionId === connection.id
      : favoritesSelected;
    return (
      <button
        key={entry.key}
        type="button"
        role="option"
        aria-selected={selected}
        className={[
          'model-picker__option',
          selected ? 'model-picker__option--selected' : '',
          active ? 'model-picker__option--active' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        tabIndex={-1}
        onMouseEnter={() => setActiveIndex(index)}
        onClick={() => activateProvider(entry)}
      >
        <span className="model-picker__option-copy">
          <span className="model-picker__option-name">
            {connection ? (
              <>
                {connection.name}
                {connection.adapter === 'demo' ? (
                  <span className="adapter-badge adapter-badge--demo">Demo</span>
                ) : null}
              </>
            ) : (
              <>
                <Star size={15} aria-hidden="true" className="model-picker__row-icon" />
                Favorites
              </>
            )}
          </span>
          <span className="model-picker__option-sub">
            {connection
              ? providerSubtitle(connection, entry.count, { chatOnly, kind })
              : modelCountLabel(entry.count, { chatOnly, kind })}
          </span>
        </span>
        <span className="model-picker__provider-end">
          {selected ? (
            <Check size={16} aria-hidden="true" className="model-picker__check" />
          ) : null}
          <ChevronRight size={16} aria-hidden="true" className="model-picker__row-chevron" />
        </span>
      </button>
    );
  });

  const renderedModels: ReactElement[] = filteredModelRows.map((row, index) => {
    const selected =
      value.mode === 'pinned' &&
      value.connectionId === row.option.record.connectionId &&
      value.modelId === row.option.record.modelId;
    const blocked = row.option.disabledReason !== null;
    return (
      <div
        key={row.key}
        className={[
          'model-picker__row',
          effectiveActiveIndex === index ? 'model-picker__row--active' : '',
          blocked ? 'model-picker__row--disabled' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        onMouseEnter={() => {
          if (!blocked) {
            setActiveIndex(index);
          }
        }}
      >
        <button
          type="button"
          role="option"
          aria-selected={selected}
          aria-disabled={blocked}
          disabled={blocked}
          tabIndex={-1}
          className={[
            'model-picker__option',
            selected ? 'model-picker__option--selected' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          onClick={() => chooseModel(row)}
        >
          <span className="model-picker__option-copy">
            <span className="model-picker__option-name">
              {row.option.record.descriptor.displayName}
            </span>
            <span className="model-picker__option-sub mono">
              {row.option.record.modelId}
            </span>
            {blocked ? (
              <span className="model-picker__option-reason">
                {row.option.disabledReason}
              </span>
            ) : null}
          </span>
          {selected ? (
            <Check size={16} aria-hidden="true" className="model-picker__check" />
          ) : null}
        </button>
        <button
          type="button"
          className={[
            'model-picker__star',
            row.option.favorite ? 'model-picker__star--active' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          aria-label={row.option.favorite ? 'Unpin favorite' : 'Pin favorite'}
          aria-pressed={row.option.favorite}
          tabIndex={-1}
          onClick={(event) => {
            event.stopPropagation();
            void toggleFavorite(row);
          }}
        >
          <Star
            size={15}
            aria-hidden="true"
            fill={row.option.favorite ? 'currentColor' : 'none'}
          />
        </button>
      </div>
    );
  });

  const screenTitle =
    screenKind === 'favorites' ? 'Favorites' : activeGroup?.connection.name ?? '';
  const screenDemo = screenKind === 'connection' && activeGroup?.connection.adapter === 'demo';
  const emptyModelMessage =
    screenKind === 'favorites' && screenRows.length === 0
      ? 'No favorite models.'
      : normalizedQuery.length > 0
        ? 'No models match your search.'
        : 'No models available yet. Sync a connection first.';

  return (
    <div
      className={['model-picker', open ? 'model-picker--open' : '', className]
        .filter(Boolean)
        .join(' ')}
    >
      <button
        ref={triggerRef}
        type="button"
        className="model-picker__trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={`${ariaLabel}: ${triggerLabel}`}
        onClick={() => (open ? closePicker(false) : openPicker())}
        disabled={disabled || noOptions}
      >
        <span className="model-picker__trigger-copy">
          <span className="model-picker__trigger-main">
            <span className="model-picker__trigger-label">{triggerLabel}</span>
            {showDemoBadge ? (
              <span className="adapter-badge adapter-badge--demo">Demo</span>
            ) : null}
          </span>
          {triggerCaption ? (
            <span className="model-picker__trigger-caption mono">{triggerCaption}</span>
          ) : null}
        </span>
        <ChevronDown size={17} aria-hidden="true" className="model-picker__chevron" />
      </button>

      {open ? (
        <div
          className="model-picker__popover"
          ref={popoverRef}
          onKeyDown={handleKeyDown}
        >
          {screenKind === 'providers' ? (
            <div
              className="model-picker__list"
              id={listboxId}
              role="listbox"
              aria-label={ariaLabel}
              tabIndex={-1}
              ref={listRef}
            >
              {providerEntries.length === 0 ? (
                <p className="model-picker__empty">
                  No models available yet. Sync a connection first.
                </p>
              ) : (
                renderedProviders
              )}
            </div>
          ) : (
            <>
              <div className="model-picker__header">
                <button
                  type="button"
                  className="model-picker__back"
                  aria-label="Back to providers"
                  onClick={() => goToScreen({ kind: 'providers' })}
                >
                  <ChevronLeft size={16} aria-hidden="true" />
                  Providers
                </button>
                <span className="model-picker__title">
                  {screenTitle}
                  {screenDemo ? (
                    <span className="adapter-badge adapter-badge--demo">Demo</span>
                  ) : null}
                </span>
                <span className="model-picker__subtitle">
                  {modelCountLabel(screenRows.length, { chatOnly, kind })}
                </span>
              </div>
              <div className="model-picker__search">
                <Search size={16} aria-hidden="true" />
                <input
                  ref={searchRef}
                  type="search"
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setActiveIndex(0);
                  }}
                  placeholder="Search models…"
                  aria-label="Search models"
                  aria-controls={listboxId}
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
              <div
                className="model-picker__list"
                id={listboxId}
                role="listbox"
                aria-label={ariaLabel}
                tabIndex={-1}
              >
                {filteredModelRows.length === 0 ? (
                  <p className="model-picker__empty">{emptyModelMessage}</p>
                ) : (
                  renderedModels
                )}
              </div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
