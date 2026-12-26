import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { ReactElement } from 'react';
import type {
  AssetView,
  GenerationKind,
  InputRole,
  ModelDescriptor,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { uploadAsset } from '../../api/uploads.ts';
import { addComposerInput, inputLimits, type ComposerState } from './composer-logic.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { AssetThumb } from '../library/AssetThumb.tsx';
import { useResource } from '../../lib/useResource.ts';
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
      <InputDialog
        kind={kind}
        descriptor={descriptor}
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        add={add}
        toast={toast}
      />
    </div>
  );
}

interface InputDialogProps {
  kind: GenerationKind;
  descriptor: ModelDescriptor;
  open: boolean;
  onClose: () => void;
  add: (input: { assetId: string; role: InputRole }) => void;
  toast: (message: string, tone?: ToastTone) => void;
}

function InputDialog({
  kind,
  descriptor,
  open,
  onClose,
  add,
  toast,
}: InputDialogProps) {
  const limits = inputLimits(kind, descriptor);
  const roleOptions: InputRole[] =
    kind === 'image'
      ? ['reference']
      : [
          ...(limits.allowsFrames ? (['first_frame', 'last_frame'] as InputRole[]) : []),
          ...(limits.allowsReferences ? (['reference'] as InputRole[]) : []),
        ];
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add input"
      description="Pick an image from the library; the role must match the selected model."
      size="md"
    >
      <AssetBrowser
        kind={kind}
        roleOptions={roleOptions}
        add={add}
        toast={toast}
      />
    </Dialog>
  );
}

interface AssetBrowserProps {
  kind: GenerationKind;
  roleOptions: InputRole[];
  add: (input: { assetId: string; role: InputRole }) => void;
  toast: (message: string, tone?: ToastTone) => void;
}

function AssetBrowser({ kind, roleOptions, add, toast }: AssetBrowserProps): ReactElement | null {
  const resource = useResource(
    (signal) => api<{ assets: AssetView[] }>('/api/assets?kind=image&limit=40', { signal }),
    [],
  );
  const assets = resource.data?.assets ?? [];
  if (resource.loading) {
    return <div className="panel__empty">Loading assets…</div>;
  }
  if (assets.length === 0) {
    return <div className="panel__empty">No image assets available.</div>;
  }
  return (
    <>
      <UploadControl onUpload={() => void uploadFlow(resource.reload, toast)} />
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
                  onClick={() => add({ assetId: asset.id, role: 'reference' })}
                >
                  Add as reference
                </button>
              ) : (
                <AssetRowControls roleOptions={roleOptions} assetId={asset.id} add={add} />
              )}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

interface UploadControlProps {
  onUpload: () => void;
}

function UploadControl({ onUpload }: UploadControlProps) {
  return (
    <div className="asset-browser-upload">
      <input
        id="asset-upload-input"
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        hidden
        onChange={() => {
          const input = document.getElementById('asset-upload-input') as HTMLInputElement | null;
          if (input?.files && input.files.length > 0) {
            void onUpload();
            input.value = '';
          }
        }}
      />
      <label className="btn btn--secondary btn--sm" htmlFor="asset-upload-input">
        Upload image
      </label>
    </div>
  );
}

async function uploadFlow(
  reload: () => void,
  toast?: (message: string, tone?: ToastTone) => void,
): Promise<void> {
  const input = document.getElementById('asset-upload-input') as HTMLInputElement | null;
  const file = input?.files?.[0];
  if (!file) {
    return;
  }
  try {
    await uploadAsset(file);
    reload();
  } catch (error) {
    toast?.(
      error instanceof Error ? error.message : 'Upload failed.',
      'danger',
    );
  }
}

function AssetRowControls({
  roleOptions,
  assetId,
  add,
}: {
  roleOptions: InputRole[];
  assetId: string;
  add: (input: { assetId: string; role: InputRole }) => void;
}) {
  const [role, setRole] = useState<InputRole>(roleOptions[0] ?? 'reference');
  return (
    <>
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
        onClick={() => add({ assetId, role })}
      >
        Add
      </button>
    </>
  );
}
