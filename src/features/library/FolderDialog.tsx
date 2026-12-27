import { useEffect, useState, type FormEvent } from 'react';
import type { AssetView, Folder } from '../../../shared/types.ts';
import { ApiClientError, api } from '../../api/client.ts';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { Field } from '../../components/Field.tsx';
import { useStudio } from '../../store/studio.ts';

interface FolderEditorDialogProps {
  open: boolean;
  onClose: () => void;
  folder?: Folder | null;
  folders: Folder[];
  defaultParentId?: string | null;
  onSaved?: (folder: Folder) => void;
}

export function FolderEditorDialog({
  open,
  onClose,
  folder = null,
  folders,
  defaultParentId = null,
  onSaved,
}: FolderEditorDialogProps) {
  const refreshFolders = useStudio((state) => state.refreshFolders);
  const toast = useStudio((state) => state.toast);
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) {
      return;
    }
    setName(folder?.name ?? '');
    setParentId(folder?.parentId ?? defaultParentId ?? '');
    setError(null);
  }, [open, folder, defaultParentId]);

  const disallowedIds = new Set<string>();
  if (folder) {
    disallowedIds.add(folder.id);
    // Avoid simple direct self-nesting cycles in dropdown options.
    let changed = true;
    while (changed) {
      changed = false;
      for (const candidate of folders) {
        if (candidate.parentId && disallowedIds.has(candidate.parentId) && !disallowedIds.has(candidate.id)) {
          disallowedIds.add(candidate.id);
          changed = true;
        }
      }
    }
  }
  const parentOptions = folders.filter((item) => !disallowedIds.has(item.id));

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Enter a folder name.');
      return;
    }
    if (trimmed.length > 200) {
      setError('Folder name must be 200 characters or fewer.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const body = {
        name: trimmed,
        parentId: parentId || null,
      };
      const result = folder
        ? await api<{ folder: Folder }>(`/api/folders/${encodeURIComponent(folder.id)}`, {
            method: 'PATCH',
            body,
          })
        : await api<{ folder: Folder }>('/api/folders', {
            method: 'POST',
            body,
          });
      await refreshFolders();
      toast(folder ? 'Folder updated.' : 'Folder created.', 'success');
      onSaved?.(result.folder);
      onClose();
    } catch (caught) {
      setError(
        caught instanceof ApiClientError ? caught.message : 'Could not save the folder.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={folder ? 'Rename folder' : 'New folder'}
      description="Organize your library media into folders."
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="folder-editor-form"
            disabled={saving}
          >
            {saving ? 'Saving…' : folder ? 'Save folder' : 'Create folder'}
          </Button>
        </>
      }
    >
      <form id="folder-editor-form" className="stack-form" onSubmit={(e) => void handleSubmit(e)}>
        <Field label="Folder name" htmlFor="folder-name-input" error={error}>
          <input
            id="folder-name-input"
            className="text-input"
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={200}
            autoFocus
            placeholder="e.g. Portraits"
          />
        </Field>
        <Field label="Parent folder" htmlFor="folder-parent-select">
          <select
            id="folder-parent-select"
            className="select-input"
            value={parentId}
            onChange={(event) => setParentId(event.target.value)}
          >
            <option value="">Top level</option>
            {parentOptions.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </Field>
      </form>
    </Dialog>
  );
}

interface DeleteFolderDialogProps {
  folder: Folder | null;
  onClose: () => void;
  onDeleted?: (folderId: string) => void;
}

export function DeleteFolderDialog({
  folder,
  onClose,
  onDeleted,
}: DeleteFolderDialogProps) {
  const refreshFolders = useStudio((state) => state.refreshFolders);
  const toast = useStudio((state) => state.toast);
  const [deleting, setDeleting] = useState(false);

  async function confirmDelete(): Promise<void> {
    if (!folder) {
      return;
    }
    setDeleting(true);
    try {
      await api(`/api/folders/${encodeURIComponent(folder.id)}`, { method: 'DELETE' });
      await refreshFolders();
      toast('Folder deleted. Media inside moved to Unfiled.', 'info');
      onDeleted?.(folder.id);
      onClose();
    } catch (caught) {
      toast(
        caught instanceof ApiClientError ? caught.message : 'Could not delete folder.',
        'danger',
      );
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Dialog
      open={Boolean(folder)}
      onClose={onClose}
      title="Delete folder?"
      description={
        folder
          ? `Delete "${folder.name}"? Media inside will stay in your Library as Unfiled.`
          : undefined
      }
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={deleting}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void confirmDelete()} disabled={deleting}>
            {deleting ? 'Deleting…' : 'Delete folder'}
          </Button>
        </>
      }
    />
  );
}

interface MoveAssetDialogProps {
  asset: AssetView | null;
  folders: Folder[];
  onClose: () => void;
  onMoved?: (asset: AssetView) => void;
}

export function MoveAssetDialog({
  asset,
  folders,
  onClose,
  onMoved,
}: MoveAssetDialogProps) {
  const toast = useStudio((state) => state.toast);
  const [folderId, setFolderId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!asset) {
      return;
    }
    setFolderId(asset.folderId ?? '');
    setError(null);
  }, [asset]);

  async function handleSave(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!asset) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const response = await api<{ asset: AssetView }>(
        `/api/assets/${encodeURIComponent(asset.id)}`,
        {
          method: 'PATCH',
          body: { folderId: folderId || null },
        },
      );
      toast('Moved asset.', 'success');
      onMoved?.(response.asset);
      onClose();
    } catch (caught) {
      setError(
        caught instanceof ApiClientError ? caught.message : 'Could not move asset.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={Boolean(asset)}
      onClose={onClose}
      title="Move to folder"
      description={asset ? `Choose a folder for "${asset.name}".` : undefined}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="move-asset-form"
            disabled={saving}
          >
            {saving ? 'Moving…' : 'Move'}
          </Button>
        </>
      }
    >
      <form id="move-asset-form" className="stack-form" onSubmit={(e) => void handleSave(e)}>
        <Field label="Folder" htmlFor="move-asset-folder-select" error={error}>
          <select
            id="move-asset-folder-select"
            className="select-input"
            value={folderId}
            onChange={(event) => setFolderId(event.target.value)}
            autoFocus
          >
            <option value="">Unfiled</option>
            {folders.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </Field>
      </form>
    </Dialog>
  );
}
