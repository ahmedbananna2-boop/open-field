import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  Download,
  Pencil,
  RotateCcw,
  Star,
  Trash2,
} from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { AssetView } from '../../../shared/types.ts';
import { ApiClientError, api } from '../../api/client.ts';
import { saveAssetFile } from '../../api/media.ts';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { EmptyState } from '../../components/EmptyState.tsx';
import { ErrorState } from '../../components/ErrorState.tsx';
import { Field } from '../../components/Field.tsx';
import { PageSkeleton } from '../../components/Skeleton.tsx';
import {
  costLabel,
  formatBytes,
  formatDateTime,
  formatDuration,
} from '../../lib/format.ts';
import { useAssetMedia } from '../../lib/useAssetMedia.ts';
import { useResource } from '../../lib/useResource.ts';
import { useStudio } from '../../store/studio.ts';

function MediaPreview({ asset }: { asset: AssetView }) {
  const media = useAssetMedia(asset.id);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  function handleRetry(): void {
    setFailed(false);
    setAttempt((value) => value + 1);
    media.retry();
  }

  if (media.loading) {
    return (
      <div className="asset-detail__media asset-detail__media--loading" role="status">
        <div className="skeleton skeleton--block" />
      </div>
    );
  }

  if (media.error || failed || !media.src) {
    return (
      <div className="asset-detail__media asset-detail__media--missing" role="alert">
        <p>Media file is missing.</p>
        <Button variant="secondary" size="sm" onClick={handleRetry}>
          <RotateCcw size={14} aria-hidden="true" />
          Retry
        </Button>
      </div>
    );
  }

  // Direct (token-free) URLs bypass the hook's error path, so a missing file
  // surfaces through the media element's error event. Retry busts any cached
  // 404 by changing the query; blob URLs stay untouched.
  const source =
    attempt > 0 && !media.src.startsWith('blob:')
      ? `${media.src}${media.src.includes('?') ? '&' : '?'}retry=${attempt}`
      : media.src;

  if (asset.kind === 'video') {
    return (
      <div className="asset-detail__media">
        <video
          key={attempt}
          controls
          playsInline
          preload="metadata"
          src={source}
          onError={() => setFailed(true)}
        />
      </div>
    );
  }

  if (asset.kind === 'audio') {
    return (
      <div className="asset-detail__media asset-detail__media--audio">
        <audio
          key={attempt}
          controls
          src={source}
          onError={() => setFailed(true)}
        />
      </div>
    );
  }

  return (
    <div className="asset-detail__media">
      <img
        key={attempt}
        src={source}
        alt={asset.name}
        onError={() => setFailed(true)}
      />
    </div>
  );
}

export default function AssetDetailPage() {
  const { assetId = '' } = useParams();
  const navigate = useNavigate();
  const folders = useStudio((state) => state.folders);
  const assetsVersion = useStudio((state) => state.assetsVersion);
  const toast = useStudio((state) => state.toast);

  const resource = useResource(
    (signal) =>
      api<{ asset: AssetView }>(`/api/assets/${encodeURIComponent(assetId)}`, { signal }),
    [assetId, assetsVersion],
  );

  const [assetOverride, setAssetOverride] = useState<AssetView | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [tagsDraft, setTagsDraft] = useState('');
  const [savingTags, setSavingTags] = useState(false);
  const [savingMeta, setSavingMeta] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const asset =
    assetOverride && assetOverride.id === assetId
      ? assetOverride
      : resource.data?.asset ?? null;

  useEffect(() => {
    setAssetOverride(null);
  }, [assetId, resource.data]);

  useEffect(() => {
    if (asset) {
      setTagsDraft(asset.tags.join(', '));
    }
  }, [asset?.id, asset?.tags.join(',')]);

  async function patchAsset(
    body: Record<string, unknown>,
    successMessage: string,
  ): Promise<AssetView | null> {
    if (!asset) {
      return null;
    }
    setSavingMeta(true);
    try {
      const response = await api<{ asset: AssetView }>(
        `/api/assets/${encodeURIComponent(asset.id)}`,
        { method: 'PATCH', body },
      );
      setAssetOverride(response.asset);
      toast(successMessage, 'success');
      return response.asset;
    } catch (caught) {
      toast(
        caught instanceof ApiClientError ? caught.message : 'Could not update asset.',
        'danger',
      );
      return null;
    } finally {
      setSavingMeta(false);
    }
  }

  async function handleRenameSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setRenameError('Name must not be empty.');
      return;
    }
    if (trimmed.length > 200) {
      setRenameError('Name must be at most 200 characters.');
      return;
    }
    setRenameError(null);
    const updated = await patchAsset({ name: trimmed }, 'Renamed asset.');
    if (updated) {
      setRenameOpen(false);
    }
  }

  async function handleTagsSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const parsed = tagsDraft
      .split(',')
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0);
    setSavingTags(true);
    try {
      await patchAsset({ tags: parsed }, 'Saved tags.');
    } finally {
      setSavingTags(false);
    }
  }

  async function handleDownload(): Promise<void> {
    if (!asset || downloading) {
      return;
    }
    setDownloading(true);
    try {
      await saveAssetFile(asset);
    } catch (caught) {
      toast(
        caught instanceof ApiClientError ? caught.message : 'Download failed.',
        'danger',
      );
    } finally {
      setDownloading(false);
    }
  }

  async function handleDelete(): Promise<void> {
    if (!asset || deleting) {
      return;
    }
    setDeleting(true);
    try {
      await api(`/api/assets/${encodeURIComponent(asset.id)}`, { method: 'DELETE' });
      toast('Asset deleted.', 'info');
      navigate('/library', { replace: true });
    } catch (caught) {
      toast(
        caught instanceof ApiClientError ? caught.message : 'Could not delete asset.',
        'danger',
      );
    } finally {
      setDeleting(false);
    }
  }

  if (resource.loading && !asset) {
    return <PageSkeleton />;
  }

  if (resource.error?.status === 404) {
    return (
      <div className="page">
        <EmptyState
          title="Asset not found"
          description="This media item may have been deleted."
        >
          <Link className="btn btn--primary" to="/library">
            Back to Library
          </Link>
        </EmptyState>
      </div>
    );
  }

  if (resource.error && !asset) {
    return (
      <div className="page">
        <ErrorState
          title="Could not load asset"
          error={resource.error}
          onRetry={resource.reload}
        />
      </div>
    );
  }

  if (!asset) {
    return null;
  }

  const folderName = asset.folderId
    ? folders.find((item) => item.id === asset.folderId)?.name ?? 'Unknown folder'
    : 'Unfiled';
  const generation = asset.generation;
  const regeneratePath = generation
    ? `/${generation.kind === 'video' ? 'video' : 'image'}?fromGeneration=${encodeURIComponent(generation.id)}`
    : null;
  const dimensions =
    asset.width && asset.height ? `${asset.width} × ${asset.height}` : 'Unknown';
  const duration =
    asset.durationMs !== null && asset.durationMs !== undefined
      ? formatDuration(asset.durationMs / 1000)
      : 'Unknown';
  const paramEntries = generation ? Object.entries(generation.params ?? {}) : [];

  return (
    <div className="page asset-detail-page">
      <div className="asset-detail__crumb">
        <Link to="/library" className="text-link">
          <ArrowLeft size={15} aria-hidden="true" />
          Library
        </Link>
      </div>

      <header className="page-header">
        <div>
          <p className="eyebrow mono">
            {asset.kind.toUpperCase()} · {asset.source.toUpperCase()}
          </p>
          <h1 className="page-title">{asset.name}</h1>
        </div>
        <div className="page-header__actions">
          <Button
            variant={asset.favorite ? 'primary' : 'secondary'}
            size="sm"
            disabled={savingMeta}
            onClick={() =>
              void patchAsset(
                { favorite: !asset.favorite },
                asset.favorite ? 'Removed from favorites.' : 'Added to favorites.',
              )
            }
          >
            <Star size={15} aria-hidden="true" fill={asset.favorite ? 'currentColor' : 'none'} />
            {asset.favorite ? 'Favorited' : 'Favorite'}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setRenameDraft(asset.name);
              setRenameError(null);
              setRenameOpen(true);
            }}
          >
            <Pencil size={15} aria-hidden="true" />
            Rename
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={downloading}
            onClick={() => void handleDownload()}
          >
            <Download size={15} aria-hidden="true" />
            {downloading ? 'Downloading…' : 'Download'}
          </Button>
          <Button variant="danger" size="sm" onClick={() => setDeleteOpen(true)}>
            <Trash2 size={15} aria-hidden="true" />
            Delete
          </Button>
        </div>
      </header>

      <div className="asset-detail-grid">
        <MediaPreview key={asset.id} asset={asset} />

        <aside className="asset-detail__sidebar">
          {regeneratePath ? (
            <section className="panel">
              <h2 className="section-title">Regenerate</h2>
              <Link className="btn btn--primary btn--block" to={regeneratePath}>
                Regenerate
              </Link>
              <p className="field__hint">
                Opens the composer prefilled. Nothing runs until you press Generate.
              </p>
            </section>
          ) : null}

          {asset.kind === 'image' ? (
            <section className="panel">
              <h2 className="section-title">Use as input</h2>
              <div className="asset-detail__use-actions">
                <Link
                  className="btn btn--secondary btn--sm"
                  to={`/image?asset=${encodeURIComponent(asset.id)}&role=reference`}
                >
                  Use in Image
                </Link>
                <Link
                  className="btn btn--secondary btn--sm"
                  to={`/video?asset=${encodeURIComponent(asset.id)}&role=first_frame`}
                >
                  Use as first frame
                </Link>
                <Link
                  className="btn btn--secondary btn--sm"
                  to={`/video?asset=${encodeURIComponent(asset.id)}&role=last_frame`}
                >
                  Use as last frame
                </Link>
                <Link
                  className="btn btn--secondary btn--sm"
                  to={`/video?asset=${encodeURIComponent(asset.id)}&role=reference`}
                >
                  Use as reference
                </Link>
              </div>
            </section>
          ) : null}

          <section className="panel">
            <h2 className="section-title">Organize</h2>
            <Field label="Folder" htmlFor="detail-folder-select">
              <select
                id="detail-folder-select"
                className="select-input"
                value={asset.folderId ?? ''}
                disabled={savingMeta}
                onChange={(event) =>
                  void patchAsset(
                    { folderId: event.target.value || null },
                    'Updated folder.',
                  )
                }
              >
                <option value="">Unfiled</option>
                {folders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.name}
                  </option>
                ))}
              </select>
            </Field>

            <form className="stack-form" onSubmit={(e) => void handleTagsSubmit(e)}>
              <Field
                label="Tags"
                htmlFor="detail-tags-input"
                hint="Comma-separated. Up to 20 tags, 32 characters each."
              >
                <input
                  id="detail-tags-input"
                  className="text-input"
                  type="text"
                  value={tagsDraft}
                  onChange={(event) => setTagsDraft(event.target.value)}
                  placeholder="portrait, studio, noir"
                />
              </Field>
              <Button variant="secondary" size="sm" type="submit" disabled={savingTags}>
                {savingTags ? 'Saving…' : 'Save tags'}
              </Button>
            </form>
          </section>

          <section className="panel">
            <h2 className="section-title">Details</h2>
            <dl className="meta-list">
              <div>
                <dt>Source</dt>
                <dd>{asset.source === 'upload' ? 'Upload' : 'Generated'}</dd>
              </div>
              <div>
                <dt>Format</dt>
                <dd className="mono">
                  {asset.mime} (.{asset.ext})
                </dd>
              </div>
              <div>
                <dt>Dimensions</dt>
                <dd>{dimensions}</dd>
              </div>
              <div>
                <dt>Duration</dt>
                <dd>{duration}</dd>
              </div>
              <div>
                <dt>Size</dt>
                <dd>{formatBytes(asset.bytes)}</dd>
              </div>
              <div>
                <dt>Folder</dt>
                <dd>{folderName}</dd>
              </div>
              <div>
                <dt>Created</dt>
                <dd>{formatDateTime(asset.createdAt)}</dd>
              </div>
              {asset.tags.length > 0 ? (
                <div>
                  <dt>Tags</dt>
                  <dd>{asset.tags.join(', ')}</dd>
                </div>
              ) : null}
            </dl>
          </section>

          {generation ? (
            <section className="panel">
              <h2 className="section-title">Generation</h2>
              <p className="asset-detail__prompt">{generation.prompt}</p>
              {generation.compiledPrompt ? (
                <details className="details-block">
                  <summary>Compiled prompt</summary>
                  <pre className="details-block__pre">{generation.compiledPrompt}</pre>
                </details>
              ) : null}
              <dl className="meta-list">
                <div>
                  <dt>Connection</dt>
                  <dd>{generation.connectionName ?? 'Deleted connection'}</dd>
                </div>
                <div>
                  <dt>Model</dt>
                  <dd className="mono">{generation.modelId ?? 'Unknown'}</dd>
                </div>
                <div>
                  <dt>Cost</dt>
                  <dd>
                    {costLabel(
                      generation.estimateBasis
                        ? {
                            usd: generation.costEstimateUsd,
                            basis: generation.estimateBasis,
                          }
                        : generation.costEstimateUsd,
                      generation.costActualUsd,
                      generation.adapter,
                    )}
                  </dd>
                </div>
                {paramEntries.map(([key, value]) => (
                  <div key={key}>
                    <dt>{key}</dt>
                    <dd className="mono">{String(value)}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}
        </aside>
      </div>

      <Dialog
        open={renameOpen}
        onClose={() => setRenameOpen(false)}
        title="Rename asset"
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenameOpen(false)} disabled={savingMeta}>
              Cancel
            </Button>
            <Button
              variant="primary"
              type="submit"
              form="rename-asset-form"
              disabled={savingMeta}
            >
              {savingMeta ? 'Saving…' : 'Save'}
            </Button>
          </>
        }
      >
        <form id="rename-asset-form" className="stack-form" onSubmit={(e) => void handleRenameSubmit(e)}>
          <Field label="Name" htmlFor="rename-asset-input" error={renameError}>
            <input
              id="rename-asset-input"
              className="text-input"
              type="text"
              value={renameDraft}
              maxLength={200}
              onChange={(event) => setRenameDraft(event.target.value)}
              autoFocus
            />
          </Field>
        </form>
      </Dialog>

      <Dialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title="Delete asset?"
        description="Deletes the file permanently. Generation history stays."
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteOpen(false)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void handleDelete()} disabled={deleting}>
              {deleting ? 'Deleting…' : 'Delete permanently'}
            </Button>
          </>
        }
      />
    </div>
  );
}
