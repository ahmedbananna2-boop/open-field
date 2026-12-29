import { useEffect, useId, useState, type FormEvent } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import {
  CHARACTER_DESCRIPTION_MAX,
  CHARACTER_NAME_MAX,
  CHARACTER_REFERENCE_MAX,
  addCharacterReference,
  characterFormError,
  normalizeCharacterDescription,
  normalizeCharacterName,
} from '../../../shared/characters.ts';
import { BUILT_IN_LOOKS } from '../../../shared/presets.ts';
import type { Character } from '../../../shared/types.ts';
import { ApiClientError, api } from '../../api/client.ts';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { Field } from '../../components/Field.tsx';
import { AssetPicker } from '../library/AssetPicker.tsx';
import { useStudio } from '../../store/studio.ts';
import { CharacterReferenceThumb } from './CharacterReferenceThumb.tsx';

interface CharacterDialogProps {
  open: boolean;
  character: Character | null;
  onClose: () => void;
  onSaved: () => void;
}

export function CharacterDialog({ open, character, onClose, onSaved }: CharacterDialogProps) {
  const toast = useStudio((state) => state.toast);
  const formId = useId();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [referenceAssetIds, setReferenceAssetIds] = useState<string[]>([]);
  const [defaultLookId, setDefaultLookId] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [capMessage, setCapMessage] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [showValidation, setShowValidation] = useState(false);

  useEffect(() => {
    if (!open) {
      return;
    }
    setName(character?.name ?? '');
    setDescription(character?.description ?? '');
    setReferenceAssetIds(character ? [...character.referenceAssetIds] : []);
    setDefaultLookId(character?.defaultLookId ?? null);
    setPickerOpen(false);
    setCapMessage(null);
    setDirty(false);
    setSaving(false);
    setServerError(null);
    setShowValidation(false);
  }, [open, character]);

  const formError = characterFormError({
    name,
    description,
    referenceAssetIds,
    defaultLookId,
  });
  const editingZeroReferences =
    character !== null && character.referenceAssetIds.length === 0;
  const validationMessage =
    formError !== null && (dirty || editingZeroReferences || showValidation)
      ? formError
      : null;

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setShowValidation(true);
    setServerError(null);
    if (formError !== null) {
      return;
    }
    setSaving(true);
    try {
      const body = {
        name: normalizeCharacterName(name),
        description: normalizeCharacterDescription(description),
        referenceAssetIds,
        defaultLookId,
      };
      if (character) {
        await api<{ character: Character }>(
          `/api/characters/${encodeURIComponent(character.id)}`,
          { method: 'PATCH', body },
        );
        toast('Character updated.', 'success');
      } else {
        await api<{ character: Character }>('/api/characters', {
          method: 'POST',
          body,
        });
        toast('Character created.', 'success');
      }
      onSaved();
      onClose();
    } catch (caught) {
      setServerError(
        caught instanceof ApiClientError ? caught.message : 'Could not save the character.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={character ? `Edit ${character.name}` : 'New character'}
      description="Save a subject once and reuse it across image and video generations."
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            disabled={formError !== null || saving}
          >
            {saving ? 'Saving…' : character ? 'Save changes' : 'Create character'}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="stack-form"
        onSubmit={(event) => void handleSubmit(event)}
      >
        <Field label="Name" htmlFor={`${formId}-name`}>
          <input
            id={`${formId}-name`}
            className="text-input"
            type="text"
            value={name}
            maxLength={CHARACTER_NAME_MAX}
            autoFocus
            placeholder="e.g. Mira"
            onChange={(event) => {
              setName(event.target.value);
              setDirty(true);
            }}
          />
        </Field>
        <Field
          label="Description"
          htmlFor={`${formId}-description`}
          hint="Describe age, hair, build, clothing, and distinguishing features — useful when a model cannot use reference images."
        >
          <textarea
            id={`${formId}-description`}
            className="text-input"
            rows={4}
            value={description}
            maxLength={CHARACTER_DESCRIPTION_MAX}
            placeholder="29, tall, dark hair, freckles…"
            onChange={(event) => {
              setDescription(event.target.value);
              setDirty(true);
            }}
          />
        </Field>

        <div className="characters__field">
          <div className="characters__field-header">
            <span className="field__label">
              Reference images{' '}
              <span className="characters__count mono">
                {referenceAssetIds.length} / {CHARACTER_REFERENCE_MAX}
              </span>
            </span>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setPickerOpen((openNow) => !openNow);
                setCapMessage(null);
              }}
            >
              <ImagePlus size={14} aria-hidden="true" />
              {pickerOpen ? 'Close picker' : 'Add reference'}
            </Button>
          </div>

          {referenceAssetIds.length > 0 ? (
            <ul className="characters__ref-list">
              {referenceAssetIds.map((assetId) => (
                <li key={assetId} className="characters__ref-item">
                  <CharacterReferenceThumb assetId={assetId} className="characters__thumb--sm" />
                  <button
                    type="button"
                    className="icon-button icon-button--sm"
                    aria-label="Remove reference image"
                    title="Remove reference image"
                    onClick={() => {
                      setReferenceAssetIds((ids) => ids.filter((id) => id !== assetId));
                      setCapMessage(null);
                      setDirty(true);
                    }}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="field__hint">No reference images yet.</p>
          )}

          {capMessage ? (
            <p className="field__error" role="alert">
              {capMessage}
            </p>
          ) : null}

          {pickerOpen ? (
            <div className="characters__picker">
              <AssetPicker
                kind="image"
                roleOptions={['reference']}
                toast={toast}
                onPick={() => {}}
                onPicked={(asset) => {
                  const next = addCharacterReference(referenceAssetIds, asset.id);
                  if (next.added) {
                    setReferenceAssetIds(next.ids);
                    setCapMessage(null);
                    setDirty(true);
                    setPickerOpen(false);
                    return;
                  }
                  if (next.capped) {
                    setCapMessage('You can add up to 10 reference images.');
                  }
                }}
              />
            </div>
          ) : null}
        </div>

        <Field label="Default look" htmlFor={`${formId}-look`}>
          <select
            id={`${formId}-look`}
            className="select-input"
            value={defaultLookId ?? ''}
            onChange={(event) => {
              setDefaultLookId(event.target.value === '' ? null : event.target.value);
              setDirty(true);
            }}
          >
            <option value="">None</option>
            {BUILT_IN_LOOKS.map((look) => (
              <option key={look.id} value={look.id}>
                {look.name}
              </option>
            ))}
          </select>
        </Field>

        {validationMessage ? (
          <p className="field__error" role="alert">
            {validationMessage}
          </p>
        ) : null}
        {serverError ? (
          <p className="field__error" role="alert">
            {serverError}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}
