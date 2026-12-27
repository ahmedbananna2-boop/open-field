import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type {
  GenerationKind,
  InputRole,
  ModelDescriptor,
} from '../../../shared/types.ts';
import { addComposerInput, inputLimits, type ComposerState } from './composer-logic.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { AssetPicker } from '../library/AssetPicker.tsx';
import type { ToastTone } from '../../store/studio.ts';

interface InputPickerProps {
  kind: GenerationKind;
  state: ComposerState;
  descriptor: ModelDescriptor;
  onStateChange: (state: ComposerState) => void;
  toast: (message: string, tone?: ToastTone) => void;
}

function roleLabel(role: InputRole): string {
  if (role === 'reference') {
    return 'Reference';
  }
  return role === 'first_frame' ? 'First frame' : 'Last frame';
}

export function InputPicker({
  kind,
  state,
  descriptor,
  onStateChange,
  toast,
}: InputPickerProps) {
  const limits = inputLimits(kind, descriptor);
  const [dialogOpen, setDialogOpen] = useState(false);

  function add(input: { assetId: string; role: InputRole }): void {
    const result = addComposerInput(state, kind, descriptor, input.assetId, input.role);
    if (!result.ok) {
      toast(result.message, 'danger');
      return;
    }
    onStateChange(result.state);
    setDialogOpen(false);
  }

  function remove(assetId: string): void {
    onStateChange({
      ...state,
      inputs: state.inputs.filter((input) => input.assetId !== assetId),
    });
  }

  if (!limits.enabled) {
    return (
      <div className="composer-inputs">
        <p className="panel__empty">{limits.note}</p>
      </div>
    );
  }

  const roleOptions: InputRole[] =
    kind === 'image'
      ? ['reference']
      : [
          ...(limits.allowsFrames ? (['first_frame', 'last_frame'] as InputRole[]) : []),
          ...(limits.allowsReferences ? (['reference'] as InputRole[]) : []),
        ];

  return (
    <div className="composer-inputs">
      <div className="section-heading">
        <h2 className="section-title">Inputs</h2>
        <button
          type="button"
          className="btn btn--secondary btn--sm"
          onClick={() => setDialogOpen(true)}
        >
          <Plus size={15} aria-hidden="true" />
          Add input
        </button>
      </div>
      {state.inputs.length === 0 ? (
        <p className="panel__empty">No inputs yet.</p>
      ) : (
        <ul className="composer-input-list">
          {state.inputs.map((input) => (
            <li key={input.assetId} className="composer-input-chip">
              <span className="mono">{input.assetId}</span>
              <span>{roleLabel(input.role)}</span>
              <button
                type="button"
                className="icon-button icon-button--sm"
                aria-label={`Remove ${roleLabel(input.role)} input`}
                onClick={() => remove(input.assetId)}
              >
                <X size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {limits.note ? <p className="field__hint">{limits.note}</p> : null}
      <Dialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title="Add input"
        description="Pick an image from the library; the role must match the selected model."
        size="md"
      >
        <AssetPicker
          kind={kind}
          roleOptions={roleOptions}
          onPick={add}
          toast={toast}
        />
      </Dialog>
    </div>
  );
}
