import { Link } from 'react-router-dom';
import type { Character, GenerationKind } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { ErrorState } from '../../components/ErrorState.tsx';
import { useResource } from '../../lib/useResource.ts';
import { CharacterReferenceThumb } from '../characters/CharacterReferenceThumb.tsx';
import { selectComposerCharacter, type ComposerState } from './composer-logic.ts';

interface CharacterPickerProps {
  kind: GenerationKind;
  state: ComposerState;
  onStateChange: (state: ComposerState) => void;
}

function referenceLabel(count: number): string {
  if (count === 0) {
    return 'No reference images — description only';
  }
  return count === 1 ? '1 reference image' : `${count} reference images`;
}

export function CharacterPicker({ kind, state, onStateChange }: CharacterPickerProps) {
  const resource = useResource(
    (signal) => api<{ characters: Character[] }>('/api/characters', { signal }),
    [],
  );

  if (resource.loading) {
    return (
      <div className="control-group characters__picker-group">
        <span className="setting-label">Character</span>
        <p className="panel__empty" role="status">
          Loading characters…
        </p>
      </div>
    );
  }

  if (resource.error) {
    return (
      <div className="control-group characters__picker-group">
        <span className="setting-label">Character</span>
        <ErrorState
          compact
          title="Could not load characters"
          error={resource.error}
          onRetry={resource.reload}
        />
      </div>
    );
  }

  const characters = resource.data?.characters ?? [];
  const selectedId = state.characterId;
  const selected = selectedId
    ? characters.find((character) => character.id === selectedId) ?? null
    : null;
  const missing = selectedId !== null && selected === null;

  if (characters.length === 0 && selectedId === null) {
    return (
      <div className="control-group characters__picker-group">
        <span className="setting-label">Character</span>
        <p className="field__hint">
          Save a character to reuse the same subject across generations.{' '}
          <Link className="text-link" to="/characters">
            Create a character
          </Link>
        </p>
      </div>
    );
  }

  return (
    <div className="control-group characters__picker-group">
      <label className="setting-label" htmlFor={`character-picker-${kind}`}>
        Character
      </label>
      <select
        id={`character-picker-${kind}`}
        className="select-input"
        value={selectedId ?? ''}
        onChange={(event) => {
          const value = event.target.value;
          const character = characters.find((item) => item.id === value) ?? null;
          onStateChange(selectComposerCharacter(state, character, kind));
        }}
      >
        <option value="">No character</option>
        {characters.map((character) => (
          <option key={character.id} value={character.id}>
            {character.name}
          </option>
        ))}
        {missing && selectedId ? (
          <option value={selectedId} disabled>
            Character not found.
          </option>
        ) : null}
      </select>

      {missing ? (
        <div className="inline-alert characters__picker-missing" role="alert">
          <span>Character not found.</span>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => onStateChange(selectComposerCharacter(state, null, kind))}
          >
            Clear
          </button>
        </div>
      ) : null}

      {selected ? (
        <div className="characters__picker-card">
          {selected.references[0] ? (
            <CharacterReferenceThumb
              assetId={selected.references[0].assetId}
              className="characters__picker-thumb"
            />
          ) : null}
          <div className="characters__picker-copy">
            <p className="characters__picker-description">{selected.description}</p>
            <p className="characters__picker-meta">{referenceLabel(selected.references.length)}</p>
            <p className="characters__picker-note">
              Reference images are attached when the selected model accepts them; otherwise the
              description is used.
            </p>
            <Link className="text-link" to="/characters">
              Manage characters
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}
