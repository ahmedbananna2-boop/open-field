import { useEffect, useRef, useState } from 'react';
import { Search, Upload } from 'lucide-react';
import type { AssetView, GenerationKind, InputRole } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { uploadAsset } from '../../api/uploads.ts';
import { ErrorState } from '../../components/ErrorState.tsx';
import { useResource } from '../../lib/useResource.ts';
import type { ToastTone } from '../../store/studio.ts';
import { IMAGE_UPLOAD_ACCEPT } from './asset-query.ts';
import { AssetThumb } from './AssetThumb.tsx';

function roleLabel(role: InputRole): string {
  if (role === 'reference') {
    return 'Reference';
  }
  return role === 'first_frame' ? 'First frame' : 'Last frame';
}

export interface AssetPickerProps {
  kind: GenerationKind;
  roleOptions: InputRole[];
  onPick: (input: { assetId: string; role: InputRole }) => void;
  onPicked?: (asset: AssetView) => void;
  toast: (message: string, tone?: ToastTone) => void;
}

export function AssetPicker({
  kind,
  roleOptions,
  onPick,
  onPicked,
  toast,
}: AssetPickerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [search, setSearch] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(search.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [search]);

  const path = debouncedQuery
    ? `/api/assets?kind=image&limit=40&q=${encodeURIComponent(debouncedQuery)}`
    : '/api/assets?kind=image&limit=40';

  const resource = useResource(
    (signal) => api<{ assets: AssetView[] }>(path, { signal }),
    [path],
  );

  async function handleFileChange(): Promise<void> {
    const file = fileInputRef.current?.files?.[0];
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    if (!file) {
      return;
    }
    setUploading(true);
    try {
      await uploadAsset(file);
      toast('Uploaded image.', 'success');
      resource.reload();
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Upload failed.', 'danger');
    } finally {
      setUploading(false);
    }
  }

  const assets = resource.data?.assets ?? [];

  function pick(asset: AssetView, role: InputRole): void {
    onPicked?.(asset);
    onPick({ assetId: asset.id, role });
  }

  return (
    <div className="asset-picker">
      <div className="asset-picker__toolbar">
        <div className="search-field">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            className="text-input"
            placeholder="Search images…"
            aria-label="Search image assets"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <div className="asset-browser-upload">
          <input
            ref={fileInputRef}
            type="file"
            accept={IMAGE_UPLOAD_ACCEPT}
            hidden
            onChange={() => void handleFileChange()}
          />
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={14} aria-hidden="true" />
            {uploading ? 'Uploading…' : 'Upload image'}
          </button>
        </div>
      </div>

      {resource.loading ? (
        <div className="panel__empty" role="status">
          Loading assets…
        </div>
      ) : resource.error ? (
        <ErrorState
          compact
          title="Could not load library images"
          error={resource.error}
          onRetry={resource.reload}
        />
      ) : assets.length === 0 ? (
        <div className="panel__empty">
          {debouncedQuery ? 'No matching images found.' : 'No image assets available yet.'}
        </div>
      ) : (
        <ul className="asset-browser-list">
          {assets.map((asset) => (
            <li key={asset.id} className="asset-browser-row">
              <AssetThumb asset={asset} />
              <div className="asset-browser-copy">
                <span className="asset-browser-name">{asset.name}</span>
                {kind === 'image' ? (
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    onClick={() => pick(asset, 'reference')}
                  >
                    Add as reference
                  </button>
                ) : (
                  <RolePickControls
                    roleOptions={roleOptions}
                    asset={asset}
                    onPick={pick}
                  />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RolePickControls({
  roleOptions,
  asset,
  onPick,
}: {
  roleOptions: InputRole[];
  asset: AssetView;
  onPick: (asset: AssetView, role: InputRole) => void;
}) {
  const [role, setRole] = useState<InputRole>(roleOptions[0] ?? 'reference');
  return (
    <div className="asset-browser-actions">
      <select
        className="select-input"
        aria-label="Input role"
        value={role}
        onChange={(event) => setRole(event.target.value as InputRole)}
      >
        {roleOptions.map((option) => (
          <option key={option} value={option}>
            {roleLabel(option)}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="btn btn--secondary btn--sm"
        onClick={() => onPick(asset, role)}
      >
        Add
      </button>
    </div>
  );
}
