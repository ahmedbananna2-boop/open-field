import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Folder as FolderIcon,
  FolderPlus,
  Grid,
  List,
  Pencil,
  Search,
  Star,
  Trash2,
  Upload,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import type { AssetKind, AssetSource, AssetView, Folder } from '../../../shared/types.ts';
import { ApiClientError, api } from '../../api/client.ts';
import { uploadAsset } from '../../api/uploads.ts';
import { Button } from '../../components/Button.tsx';
import { EmptyState } from '../../components/EmptyState.tsx';
import { ErrorState } from '../../components/ErrorState.tsx';
import { Skeleton } from '../../components/Skeleton.tsx';
import { useStudio } from '../../store/studio.ts';
import {
  DEFAULT_ASSET_QUERY,
  UPLOAD_ACCEPT,
  assetListPath,
  librarySearch,
  parseAssetQuery,
  type AssetQuery,
} from './asset-query.ts';
import { AssetCard } from './AssetCard.tsx';
import { DeleteFolderDialog, FolderEditorDialog, MoveAssetDialog } from './FolderDialog.tsx';

const PAGE_SIZE = 40;
const VIEW_MODE_KEY = 'open-field.libraryView';

interface AssetsResponse {
  assets: AssetView[];
  total: number;
  nextOffset: number | null;
}

function readViewMode(): 'grid' | 'list' {
  try {
    const value = window.localStorage.getItem(VIEW_MODE_KEY);
    return value === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

function writeViewMode(mode: 'grid' | 'list'): void {
  try {
    window.localStorage.setItem(VIEW_MODE_KEY, mode);
  } catch {
    // Ignore storage failures.
  }
}

function hasActiveFilters(query: AssetQuery): boolean {
  return (
    query.kind !== 'all' ||
    query.source !== 'all' ||
    query.folder !== 'all' ||
    query.favorite ||
    query.q.trim() !== '' ||
    query.sort !== 'newest'
  );
}

interface OrderedFolder {
  folder: Folder;
  depth: number;
}

function flattenFolders(folders: Folder[]): OrderedFolder[] {
  const byParent = new Map<string | null, Folder[]>();
  const idSet = new Set(folders.map((folder) => folder.id));
  for (const folder of folders) {
    const parentKey = folder.parentId && idSet.has(folder.parentId) ? folder.parentId : null;
    const list = byParent.get(parentKey) ?? [];
    list.push(folder);
    byParent.set(parentKey, list);
  }
  const result: OrderedFolder[] = [];
  const visited = new Set<string>();
  const visit = (parentId: string | null, depth: number): void => {
    const list = byParent.get(parentId) ?? [];
    for (const folder of list) {
      if (visited.has(folder.id)) {
        continue;
      }
      visited.add(folder.id);
      result.push({ folder, depth: Math.min(depth, 4) });
      visit(folder.id, depth + 1);
    }
  };
  visit(null, 0);
  for (const folder of folders) {
    if (!visited.has(folder.id)) {
      result.push({ folder, depth: 0 });
    }
  }
  return result;
}

function mergeUniqueAssets(existing: AssetView[], incoming: AssetView[]): AssetView[] {
  const seen = new Set(existing.map((item) => item.id));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

const KIND_TABS: Array<{ value: 'all' | AssetKind; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'image', label: 'Images' },
  { value: 'video', label: 'Videos' },
  { value: 'audio', label: 'Audio' },
];

export default function LibraryPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const query = useMemo(() => parseAssetQuery(searchParams), [searchParams]);
  const folders = useStudio((state) => state.folders);
  const assetsVersion = useStudio((state) => state.assetsVersion);
  const resyncVersion = useStudio((state) => state.resyncVersion);
  const toast = useStudio((state) => state.toast);

  const [searchDraft, setSearchDraft] = useState(query.q);
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() => readViewMode());
  const [assets, setAssets] = useState<AssetView[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [uploading, setUploading] = useState(false);
  const [busyFavorite, setBusyFavorite] = useState<Record<string, boolean>>({});
  const [refreshTick, setRefreshTick] = useState(0);

  const [folderDialogOpen, setFolderDialogOpen] = useState(false);
  const [editingFolder, setEditingFolder] = useState<Folder | null>(null);
  const [deletingFolder, setDeletingFolder] = useState<Folder | null>(null);
  const [movingAsset, setMovingAsset] = useState<AssetView | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const requestIdRef = useRef(0);

  const orderedFolders = useMemo(() => flattenFolders(folders), [folders]);

  const updateQuery = useCallback(
    (patch: Partial<AssetQuery>) => {
      const next: AssetQuery = { ...query, ...patch };
      const search = librarySearch(next);
      setSearchParams(search ? new URLSearchParams(search.slice(1)) : new URLSearchParams(), {
        replace: true,
      });
    },
    [query, setSearchParams],
  );

  // Sync URL query text into draft when navigating externally.
  useEffect(() => {
    setSearchDraft(query.q);
  }, [query.q]);

  // Debounce search input updates back into the URL.
  useEffect(() => {
    if (searchDraft === query.q) {
      return;
    }
    const timer = window.setTimeout(() => {
      updateQuery({ q: searchDraft });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchDraft, query.q, updateQuery]);

  const firstPagePath = useMemo(() => assetListPath(query, PAGE_SIZE, 0), [query]);

  // Fetch first page whenever query or live-update counters change.
  useEffect(() => {
    const controller = new AbortController();
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    api<AssetsResponse>(firstPagePath, { signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted || requestId !== requestIdRef.current) {
          return;
        }
        setAssets(response.assets);
        setTotal(response.total);
        setNextOffset(response.nextOffset);
        setLoading(false);
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted || requestId !== requestIdRef.current) {
          return;
        }
        if (caught instanceof Error && caught.name === 'AbortError') {
          return;
        }
        setError(
          caught instanceof ApiClientError
            ? caught
            : new ApiClientError(0, 'network_error', "Can't reach the Open Field server. Is it running?"),
        );
        setLoading(false);
      });
    return () => controller.abort();
  }, [firstPagePath, assetsVersion, resyncVersion, refreshTick]);

  const loadMore = useCallback(async () => {
    if (loading || loadingMore || nextOffset === null) {
      return;
    }
    setLoadingMore(true);
    const path = assetListPath(query, PAGE_SIZE, nextOffset);
    try {
      const response = await api<AssetsResponse>(path);
      setAssets((current) => mergeUniqueAssets(current, response.assets));
      setTotal(response.total);
      setNextOffset(response.nextOffset);
    } catch (caught) {
      toast(
        caught instanceof ApiClientError ? caught.message : 'Could not load more media.',
        'danger',
      );
    } finally {
      setLoadingMore(false);
    }
  }, [loading, loadingMore, nextOffset, query, toast]);

  // IntersectionObserver sentinel for infinite pagination.
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || nextOffset === null || loading || loadingMore || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void loadMore();
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [nextOffset, loading, loadingMore, loadMore]);

  function toggleViewMode(mode: 'grid' | 'list'): void {
    setViewMode(mode);
    writeViewMode(mode);
  }

  async function handleUploadFiles(): Promise<void> {
    const input = fileInputRef.current;
    const files = input?.files ? Array.from(input.files) : [];
    if (input) {
      input.value = '';
    }
    if (files.length === 0) {
      return;
    }
    setUploading(true);
    const folderId =
      query.folder !== 'all' && query.folder !== 'none' ? query.folder : null;
    let successCount = 0;
    try {
      for (const file of files) {
        try {
          await uploadAsset(file, { folderId });
          successCount += 1;
        } catch (caught) {
          const message =
            caught instanceof ApiClientError
              ? caught.message
              : `Could not upload ${file.name}.`;
          toast(`${file.name}: ${message}`, 'danger');
        }
      }
      if (successCount > 0) {
        toast(
          successCount === 1 ? 'Uploaded 1 file.' : `Uploaded ${successCount} files.`,
          'success',
        );
        setRefreshTick((tick) => tick + 1);
      }
    } finally {
      setUploading(false);
    }
  }

  async function handleToggleFavorite(asset: AssetView): Promise<void> {
    if (busyFavorite[asset.id]) {
      return;
    }
    setBusyFavorite((current) => ({ ...current, [asset.id]: true }));
    const nextFavorite = !asset.favorite;
    try {
      const response = await api<{ asset: AssetView }>(
        `/api/assets/${encodeURIComponent(asset.id)}`,
        {
          method: 'PATCH',
          body: { favorite: nextFavorite },
        },
      );
      setAssets((current) =>
        current.map((item) => (item.id === asset.id ? response.asset : item)),
      );
      if (query.favorite && !nextFavorite) {
        setAssets((current) => current.filter((item) => item.id !== asset.id));
      }
      toast(nextFavorite ? 'Added to favorites.' : 'Removed from favorites.', 'info');
    } catch (caught) {
      toast(
        caught instanceof ApiClientError ? caught.message : 'Could not update favorite.',
        'danger',
      );
    } finally {
      setBusyFavorite((current) => {
        const next = { ...current };
        delete next[asset.id];
        return next;
      });
    }
  }

  function handleClearFilters(): void {
    setSearchDraft('');
    updateQuery(DEFAULT_ASSET_QUERY);
  }

  function openNewFolder(): void {
    setEditingFolder(null);
    setFolderDialogOpen(true);
  }

  function openRenameFolder(folder: Folder): void {
    setEditingFolder(folder);
    setFolderDialogOpen(true);
  }

  const filtered = hasActiveFilters(query);

  return (
    <div className="page library-page">
      <header className="page-header">
        <div>
          <p className="eyebrow mono">LIBRARY</p>
          <h1 className="page-title">Media library</h1>
          <p className="page-subtitle">
            Generated results and uploaded references stored locally on this server.
          </p>
        </div>
        <div className="page-header__actions">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={UPLOAD_ACCEPT}
            hidden
            onChange={() => void handleUploadFiles()}
          />
          <Button
            variant="primary"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={16} aria-hidden="true" />
            {uploading ? 'Uploading…' : 'Upload'}
          </Button>
        </div>
      </header>

      <div className="library-layout">
        <aside className="library-rail" aria-label="Folders">
          <div className="library-rail__section">
            <button
              type="button"
              className={`rail-item${query.folder === 'all' && !query.favorite ? ' rail-item--active' : ''}`}
              onClick={() => updateQuery({ folder: 'all', favorite: false })}
            >
              <Grid size={16} aria-hidden="true" />
              <span>All media</span>
            </button>
            <button
              type="button"
              className={`rail-item${query.favorite ? ' rail-item--active' : ''}`}
              onClick={() => updateQuery({ favorite: !query.favorite })}
            >
              <Star size={16} aria-hidden="true" />
              <span>Favorites</span>
            </button>
            <button
              type="button"
              className={`rail-item${query.folder === 'none' && !query.favorite ? ' rail-item--active' : ''}`}
              onClick={() => updateQuery({ folder: 'none', favorite: false })}
            >
              <FolderIcon size={16} aria-hidden="true" />
              <span>Unfiled</span>
            </button>
          </div>

          <div className="library-rail__header">
            <span className="eyebrow mono">FOLDERS</span>
            <button
              type="button"
              className="icon-button icon-button--sm"
              aria-label="New folder"
              title="New folder"
              onClick={openNewFolder}
            >
              <FolderPlus size={16} aria-hidden="true" />
            </button>
          </div>

          {orderedFolders.length === 0 ? (
            <p className="library-rail__empty">No folders yet.</p>
          ) : (
            <ul className="library-rail__list">
              {orderedFolders.map(({ folder, depth }) => (
                <li key={folder.id} className="library-folder-row">
                  <button
                    type="button"
                    className={`rail-item rail-item--folder${query.folder === folder.id ? ' rail-item--active' : ''}`}
                    style={{ paddingLeft: `${12 + depth * 14}px` }}
                    onClick={() => updateQuery({ folder: folder.id, favorite: false })}
                  >
                    <FolderIcon size={15} aria-hidden="true" />
                    <span className="rail-item__label">{folder.name}</span>
                  </button>
                  <div className="library-folder-row__actions">
                    <button
                      type="button"
                      className="icon-button icon-button--sm"
                      aria-label={`Rename ${folder.name}`}
                      onClick={() => openRenameFolder(folder)}
                    >
                      <Pencil size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-button icon-button--sm"
                      aria-label={`Delete ${folder.name}`}
                      onClick={() => setDeletingFolder(folder)}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <section className="library-main">
          <div className="library-toolbar">
            <div className="library-search">
              <Search size={16} aria-hidden="true" />
              <input
                type="search"
                className="text-input"
                placeholder="Search name, prompt, or tags…"
                aria-label="Search library"
                value={searchDraft}
                onChange={(event) => setSearchDraft(event.target.value)}
              />
            </div>

            <div className="tab-strip" role="tablist" aria-label="Media type">
              {KIND_TABS.map((tab) => (
                <button
                  key={tab.value}
                  type="button"
                  role="tab"
                  aria-selected={query.kind === tab.value}
                  className={`tab-button${query.kind === tab.value ? ' tab-button--active' : ''}`}
                  onClick={() => updateQuery({ kind: tab.value })}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="library-toolbar__controls">
              <select
                className="select-input library-mobile-folder"
                aria-label="Folder filter"
                value={query.folder}
                onChange={(event) => updateQuery({ folder: event.target.value })}
              >
                <option value="all">All folders</option>
                <option value="none">Unfiled</option>
                {orderedFolders.map(({ folder }) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.name}
                  </option>
                ))}
              </select>

              <button
                type="button"
                className="icon-button icon-button--sm library-mobile-folder-add"
                aria-label="New folder"
                onClick={openNewFolder}
              >
                <FolderPlus size={16} aria-hidden="true" />
              </button>

              <select
                className="select-input"
                aria-label="Source filter"
                value={query.source}
                onChange={(event) =>
                  updateQuery({ source: event.target.value as 'all' | AssetSource })
                }
              >
                <option value="all">All sources</option>
                <option value="generated">Generated</option>
                <option value="upload">Uploads</option>
              </select>

              <select
                className="select-input"
                aria-label="Sort order"
                value={query.sort}
                onChange={(event) =>
                  updateQuery({ sort: event.target.value as AssetQuery['sort'] })
                }
              >
                <option value="newest">Newest</option>
                <option value="oldest">Oldest</option>
                <option value="cost">Highest cost</option>
              </select>

              <button
                type="button"
                className={`btn btn--sm ${query.favorite ? 'btn--primary' : 'btn--secondary'}`}
                aria-pressed={query.favorite}
                onClick={() => updateQuery({ favorite: !query.favorite })}
              >
                <Star size={14} aria-hidden="true" fill={query.favorite ? 'currentColor' : 'none'} />
                Favorites
              </button>

              <div className="view-toggle" role="group" aria-label="View mode">
                <button
                  type="button"
                  className={`icon-button icon-button--sm${viewMode === 'grid' ? ' icon-button--active' : ''}`}
                  aria-label="Grid view"
                  aria-pressed={viewMode === 'grid'}
                  onClick={() => toggleViewMode('grid')}
                >
                  <Grid size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={`icon-button icon-button--sm${viewMode === 'list' ? ' icon-button--active' : ''}`}
                  aria-label="List view"
                  aria-pressed={viewMode === 'list'}
                  onClick={() => toggleViewMode('list')}
                >
                  <List size={16} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>

          {error ? (
            <ErrorState
              title="Could not load library"
              error={error}
              onRetry={() => setRefreshTick((tick) => tick + 1)}
            />
          ) : loading ? (
            <div className="library-grid" role="status" aria-label="Loading library">
              {Array.from({ length: 6 }).map((_, index) => (
                <Skeleton key={index} className="skeleton__card" />
              ))}
            </div>
          ) : assets.length === 0 ? (
            filtered ? (
              <EmptyState
                title="No media matches these filters."
                description="Try clearing your search or switching folders."
              >
                <Button variant="secondary" onClick={handleClearFilters}>
                  Clear filters
                </Button>
              </EmptyState>
            ) : (
              <EmptyState
                title="Your library is empty."
                description="Your library is empty. Generate an image or video, or upload media."
              >
                <Link className="btn btn--primary" to="/image">
                  Open Image
                </Link>
                <Link className="btn btn--secondary" to="/video">
                  Open Video
                </Link>
                <Button
                  variant="secondary"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={15} aria-hidden="true" />
                  Upload
                </Button>
              </EmptyState>
            )
          ) : (
            <>
              <div className={viewMode === 'grid' ? 'library-grid' : 'library-list'}>
                {assets.map((asset) => (
                  <AssetCard
                    key={asset.id}
                    asset={asset}
                    viewMode={viewMode}
                    busyFavorite={Boolean(busyFavorite[asset.id])}
                    onToggleFavorite={(item) => void handleToggleFavorite(item)}
                    onRequestMove={(item) => setMovingAsset(item)}
                  />
                ))}
              </div>

              <div className="library-pagination">
                <p className="field__hint">
                  Showing {assets.length} of {total}
                </p>
                {nextOffset !== null ? (
                  <Button
                    variant="secondary"
                    disabled={loadingMore}
                    onClick={() => void loadMore()}
                  >
                    {loadingMore ? 'Loading…' : 'Load more'}
                  </Button>
                ) : null}
                <div ref={sentinelRef} className="library-sentinel" aria-hidden="true" />
              </div>
            </>
          )}
        </section>
      </div>

      <FolderEditorDialog
        open={folderDialogOpen}
        onClose={() => setFolderDialogOpen(false)}
        folder={editingFolder}
        folders={folders}
        defaultParentId={
          !editingFolder && query.folder !== 'all' && query.folder !== 'none'
            ? query.folder
            : null
        }
      />

      <DeleteFolderDialog
        folder={deletingFolder}
        onClose={() => setDeletingFolder(null)}
        onDeleted={(deletedId) => {
          if (query.folder === deletedId) {
            updateQuery({ folder: 'all' });
          }
          setRefreshTick((tick) => tick + 1);
        }}
      />

      <MoveAssetDialog
        asset={movingAsset}
        folders={folders}
        onClose={() => setMovingAsset(null)}
        onMoved={() => setRefreshTick((tick) => tick + 1)}
      />
    </div>
  );
}
