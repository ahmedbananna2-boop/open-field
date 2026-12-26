import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import { Check, ChevronDown, Search, Star } from 'lucide-react';
import {
  favoriteKey,
  type Connection,
  type ModelRecord,
  type Target,
} from '../../../shared/types.ts';
import { useStudio } from '../../store/studio.ts';
import { groupModelOptions, type ModelOption } from '../connections/connection-logic.ts';

export interface ModelPickerProps {
  value: Target;
  onChange: (target: Target) => void;
  connections: Connection[];
  modelsByConnection: Record<string, ModelRecord[]>;
  allowAuto?: boolean;
  chatOnly?: boolean;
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
  connectionAdapter: Connection['adapter'];
}

type PickerEntry =
  | { kind: 'auto'; key: string; section: 'auto'; hint?: string }
  | {
      kind: 'model';
      key: string;
      section: 'favorites' | 'demo' | string;
      row: PickerRow;
    };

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

function sectionLabel(entry: PickerEntry, rowsByConnection: Map<string, PickerRow>): string {
  if (entry.kind === 'auto') {
    return '';
  }
  if (entry.section === 'favorites') {
    return 'Favorites';
  }
  if (entry.section === 'demo') {
    return 'Demo';
  }
  const row = entry.row;
  return rowsByConnection.get(row.option.record.connectionId)?.connectionName ?? row.connectionName;
}

export function ModelPicker({
  value,
  onChange,
  connections,
  modelsByConnection,
  allowAuto = false,
  chatOnly = false,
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
  const popoverRef = useRef<HTMLDivElement>(null);
  const favorites = useStudio((state) => state.settings?.favoriteModels ?? []);
  const updateSettings = useStudio((state) => state.updateSettings);
  const toast = useStudio((state) => state.toast);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const groups = useMemo(
    () =>
      groupModelOptions(connections, modelsByConnection, {
        chatOnly,
        compatible,
        favorites,
        includeDisabled: false,
        includeDemo,
      }),
    [connections, modelsByConnection, chatOnly, compatible, favorites, includeDemo],
  );

  const rows: PickerRow[] = useMemo(
    () =>
      groups.flatMap((group) =>
        group.models.map((option) => ({
          key: `${option.record.connectionId}::${option.record.modelId}`,
          option,
          connectionName: group.connection.name,
          connectionAdapter: group.connection.adapter,
        })),
      ),
    [groups],
  );

  const connectionNameById = useMemo(() => {
    const map = new Map<string, PickerRow>();
    for (const row of rows) {
      map.set(row.option.record.connectionId, row);
    }
    return map;
  }, [rows]);

  const normalizedQuery = query.trim().toLowerCase();

  const entries: PickerEntry[] = useMemo(() => {
    const out: PickerEntry[] = [];
    const autoAllowed = allowAuto && !chatOnly;
    if (
      autoAllowed &&
      (normalizedQuery.length === 0 ||
        textMatches('auto', normalizedQuery) ||
        textMatches(autoHint ?? '', normalizedQuery))
    ) {
      out.push({ kind: 'auto', key: 'auto', section: 'auto', hint: autoHint });
    }

    const favoritesRows = rows.filter((row) => row.option.favorite);
    for (const row of favoritesRows) {
      if (rowMatches(row, normalizedQuery)) {
        out.push({ kind: 'model', key: `favorites:${row.key}`, section: 'favorites', row });
      }
    }

    for (const group of groups) {
      const groupRows = rows.filter(
        (row) => row.option.record.connectionId === group.connection.id,
      );
      const section = group.connection.adapter === 'demo' ? 'demo' : group.connection.id;
      for (const row of groupRows) {
        if (rowMatches(row, normalizedQuery)) {
          out.push({ kind: 'model', key: `group:${row.key}`, section, row });
        }
      }
    }
    return out;
  }, [allowAuto, chatOnly, autoHint, groups, rows, normalizedQuery]);

  const selectableIndices = useMemo(
    () =>
      entries
        .map((entry, index) =>
          entry.kind === 'auto' || entry.row.option.disabledReason === null ? index : -1,
        )
        .filter((index) => index >= 0),
    [entries],
  );

  const pinnedRow =
    value.mode === 'pinned'
      ? rows.find((row) => row.key === `${value.connectionId}::${value.modelId}`)
      : undefined;
  const pinnedConnection =
    value.mode === 'pinned'
      ? connections.find((connection) => connection.id === value.connectionId)
      : undefined;
  const noOptions = rows.length === 0 && !(allowAuto && !chatOnly);

  const effectiveActiveIndex = entries[activeIndex] ? activeIndex : 0;

  useEffect(() => {
    if (!open) {
      return;
    }
    const timer = window.setTimeout(() => searchRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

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

  function chooseEntry(entry: PickerEntry): void {
    if (entry.kind === 'auto') {
      onChange({ mode: 'auto' });
      closePicker(true);
      return;
    }
    if (entry.row.option.disabledReason !== null) {
      return;
    }
    onChange({
      mode: 'pinned',
      connectionId: entry.row.option.record.connectionId,
      modelId: entry.row.option.record.modelId,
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
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const entry = entries[effectiveActiveIndex];
      if (entry) {
        chooseEntry(entry);
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closePicker(true);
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

  const renderedSections: ReactElement[] = [];
  entries.forEach((entry, index) => {
    const previous = index > 0 ? entries[index - 1] : undefined;
    if (!previous || previous.section !== entry.section) {
      const label = sectionLabel(entry, connectionNameById);
      if (label) {
        renderedSections.push(
          <div className="model-picker__section" key={`section-${entry.section}-${index}`}>
            {label}
          </div>,
        );
      }
    }
    if (entry.kind === 'auto') {
      renderedSections.push(
        <button
          key={entry.key}
          type="button"
          role="option"
          aria-selected={value.mode === 'auto'}
          className={[
            'model-picker__option',
            'model-picker__option--auto',
            value.mode === 'auto' ? 'model-picker__option--selected' : '',
            effectiveActiveIndex === index ? 'model-picker__option--active' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          tabIndex={-1}
          onMouseEnter={() => setActiveIndex(index)}
          onClick={() => chooseEntry(entry)}
        >
          <span className="model-picker__option-copy">
            <span className="model-picker__option-name">Auto</span>
            {entry.hint ? (
              <span className="model-picker__option-sub">{entry.hint}</span>
            ) : null}
          </span>
          {value.mode === 'auto' ? (
            <Check size={16} aria-hidden="true" className="model-picker__check" />
          ) : null}
        </button>,
      );
      return;
    }

    const selected =
      value.mode === 'pinned' &&
      value.connectionId === entry.row.option.record.connectionId &&
      value.modelId === entry.row.option.record.modelId;
    const blocked = entry.row.option.disabledReason !== null;
    renderedSections.push(
      <div
        key={entry.key}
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
          onClick={() => chooseEntry(entry)}
        >
          <span className="model-picker__option-copy">
            <span className="model-picker__option-name">
              {entry.row.option.record.descriptor.displayName}
              {entry.row.connectionAdapter === 'demo' ? (
                <span className="adapter-badge adapter-badge--demo">Demo</span>
              ) : null}
            </span>
            <span className="model-picker__option-sub mono">
              {entry.row.option.record.modelId}
            </span>
            {blocked ? (
              <span className="model-picker__option-reason">
                {entry.row.option.disabledReason}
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
            entry.row.option.favorite ? 'model-picker__star--active' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          aria-label={entry.row.option.favorite ? 'Unpin favorite' : 'Pin favorite'}
          aria-pressed={entry.row.option.favorite}
          tabIndex={-1}
          onClick={(event) => {
            event.stopPropagation();
            void toggleFavorite(entry.row);
          }}
        >
          <Star
            size={15}
            aria-hidden="true"
            fill={entry.row.option.favorite ? 'currentColor' : 'none'}
          />
        </button>
      </div>,
    );
  });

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
          <div className="model-picker__search">
            <Search size={16} aria-hidden="true" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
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
          >
            {entries.length === 0 ? (
              <p className="model-picker__empty">
                {rows.length === 0
                  ? 'No models available yet. Sync a connection first.'
                  : 'No models match your search.'}
              </p>
            ) : (
              renderedSections
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
