import { useState } from 'react';
import { Pencil, Plus, Trash2, Users } from 'lucide-react';
import type { Character } from '../../../shared/types.ts';
import { LOOKS_BY_ID } from '../../../shared/presets.ts';
import { ApiClientError, api } from '../../api/client.ts';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { EmptyState } from '../../components/EmptyState.tsx';
import { ErrorState } from '../../components/ErrorState.tsx';
import { Skeleton } from '../../components/Skeleton.tsx';
import { useResource } from '../../lib/useResource.ts';
import { useStudio } from '../../store/studio.ts';
import { CharacterDialog } from './CharacterDialog.tsx';
import { CharacterReferenceThumb } from './CharacterReferenceThumb.tsx';

function referenceCountLabel(count: number): string {
  if (count === 0) {
    return 'No reference images — description only';
  }
  if (count === 1) {
    return '1 reference image';
  }
  return `${count} reference images`;
}

export default function CharactersPage() {
  const toast = useStudio((state) => state.toast);
  const resource = useResource(
    (signal) => api<{ characters: Character[] }>('/api/characters', { signal }),
    [],
  );
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Character | null>(null);
  const [deleting, setDeleting] = useState<Character | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const characters = resource.data?.characters ?? [];

  function openCreate(): void {
    setEditing(null);
    setDialogOpen(true);
  }

  function openEdit(character: Character): void {
    setEditing(character);
    setDialogOpen(true);
  }

  function openDelete(character: Character): void {
    setDeleteError(null);
    setDeleting(character);
  }

  async function confirmDelete(): Promise<void> {
    if (!deleting) {
      return;
    }
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await api(`/api/characters/${encodeURIComponent(deleting.id)}`, { method: 'DELETE' });
      toast('Character deleted.', 'success');
      setDeleting(null);
      resource.reload();
    } catch (caught) {
      const message =
        caught instanceof ApiClientError ? caught.message : 'Could not delete the character.';
      setDeleteError(message);
      toast(message, 'danger');
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <div className="page characters-page">
      <header className="page-header">
        <div>
          <p className="eyebrow mono">CHARACTERS</p>
          <h1 className="page-title">Characters</h1>
          <p className="page-subtitle">
            Save a subject once — traits, reference images, and an optional default look — and
            keep them consistent across image and video generations.
          </p>
        </div>
        <div className="page-header__actions">
          <Button variant="primary" onClick={openCreate}>
            <Plus size={16} aria-hidden="true" />
            New character
          </Button>
        </div>
      </header>

      {resource.loading ? (
        <div className="characters__grid" role="status" aria-label="Loading characters">
          {Array.from({ length: 3 }).map((_, index) => (
            <Skeleton key={index} className="skeleton__card" />
          ))}
        </div>
      ) : resource.error ? (
        <ErrorState
          title="Could not load characters"
          error={resource.error}
          onRetry={resource.reload}
        />
      ) : characters.length === 0 ? (
        <EmptyState
          icon={<Users size={26} aria-hidden="true" />}
          title="No characters yet."
          description="Save a subject's traits and reference images to reuse it in the Image and Video composers."
        >
          <Button variant="primary" onClick={openCreate}>
            <Plus size={16} aria-hidden="true" />
            New character
          </Button>
        </EmptyState>
      ) : (
        <ul className="characters__grid">
          {characters.map((character) => (
            <li key={character.id} className="characters__card">
              <div className="characters__card-media">
                {character.references[0] ? (
                  <CharacterReferenceThumb assetId={character.references[0].assetId} />
                ) : (
                  <div className="characters__thumb characters__thumb--placeholder" aria-hidden="true">
                    <Users size={28} />
                  </div>
                )}
              </div>
              <div className="characters__card-body">
                <h2 className="characters__card-name">{character.name}</h2>
                <p className="characters__card-description">{character.description}</p>
                <p className="characters__card-meta">
                  {referenceCountLabel(character.references.length)}
                </p>
                {character.defaultLookId && LOOKS_BY_ID[character.defaultLookId] ? (
                  <p className="characters__card-meta">
                    Default look: {LOOKS_BY_ID[character.defaultLookId]!.name}
                  </p>
                ) : null}
                <div className="characters__card-actions">
                  <Button variant="secondary" size="sm" onClick={() => openEdit(character)}>
                    <Pencil size={14} aria-hidden="true" />
                    Edit
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => openDelete(character)}>
                    <Trash2 size={14} aria-hidden="true" />
                    Delete
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      <CharacterDialog
        open={dialogOpen}
        character={editing}
        onClose={() => setDialogOpen(false)}
        onSaved={resource.reload}
      />

      <Dialog
        open={deleting !== null}
        onClose={() => {
          if (!deleteBusy) {
            setDeleting(null);
          }
        }}
        title="Delete character"
        size="sm"
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => setDeleting(null)}
              disabled={deleteBusy}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => void confirmDelete()}
              disabled={deleteBusy}
            >
              {deleteBusy ? 'Deleting…' : 'Delete'}
            </Button>
          </>
        }
      >
        {deleting ? (
          <div className="stack-form">
            <p>
              Delete &ldquo;{deleting.name}&rdquo;? Existing generations keep their media and
              prompts.
            </p>
            {deleteError ? (
              <p className="field__error" role="alert">
                {deleteError}
              </p>
            ) : null}
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
