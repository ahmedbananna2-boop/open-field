import type { GenerationIntent } from '../../../shared/types.ts';
import type { GenerationKind, ModelDescriptor } from '../../../shared/types.ts';
import type { ComposerState } from './composer-logic.ts';

interface SettingsPanelProps {
  kind: GenerationKind;
  state: ComposerState;
  descriptor: ModelDescriptor;
  onStateChange: (state: ComposerState) => void;
}

interface OptionRowProps {
  label: string;
  options: string[];
  value: string | undefined;
  onChange: (value: string) => void;
}

function OptionRow({ label, options, value, onChange }: OptionRowProps) {
  if (options.length === 0) {
    return null;
  }
  return (
    <div className="setting-row">
      <span className="setting-label">{label}</span>
      <select
        className="select-input"
        value={value ?? options[0]}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </div>
  );
}

function SeedRow({
  enabled,
  value,
  onChange,
}: {
  enabled: boolean;
  value: number | undefined;
  onChange: (value: number) => void;
}) {
  if (!enabled) {
    return null;
  }
  return (
    <div className="setting-row">
      <span className="setting-label">Seed</span>
      <input
        className="input"
        type="number"
        value={value ?? ''}
        placeholder="optional"
        onChange={(event) => {
          const raw = event.target.value.trim();
          if (raw !== '' && Number.isInteger(Number(raw))) {
            onChange(Number(raw));
          }
        }}
      />
    </div>
  );
}

export function SettingsPanel({ kind, state, descriptor, onStateChange }: SettingsPanelProps) {
  function update(patch: Partial<NonNullable<GenerationIntent['output']>>): void {
    onStateChange({
      ...state,
      output: { ...state.output, ...patch },
    });
  }

  if (kind === 'image') {
    const image = descriptor.image;
    if (!image) {
      return null;
    }
    return (
      <div className="settings-panel" aria-label="Image settings">
        <div className="setting-row">
          <span className="setting-label">Images per request (n)</span>
          <input
            className="input"
            type="number"
            min={1}
            max={image.maxN ?? 1}
            value={state.output.n ?? 1}
            onChange={(event) => {
              const value = Number(event.target.value);
              if (Number.isInteger(value) && value >= 1 && value <= (image.maxN ?? 1)) {
                update({ n: value });
              }
            }}
          />
        </div>
        <OptionRow
          label="Aspect ratio"
          options={image.aspectRatios ?? []}
          value={state.output.aspectRatio}
          onChange={(value) => update({ aspectRatio: value })}
        />
        <OptionRow
          label="Resolution"
          options={image.resolutions ?? []}
          value={state.output.resolution}
          onChange={(value) => update({ resolution: value })}
        />
        <OptionRow
          label="Quality"
          options={image.quality ?? []}
          value={state.output.quality}
          onChange={(value) => update({ quality: value })}
        />
        <OptionRow
          label="Output format"
          options={image.outputFormats ?? []}
          value={state.output.outputFormat}
          onChange={(value) => update({ outputFormat: value })}
        />
        <SeedRow
          enabled={image.seed === true}
          value={state.output.seed}
          onChange={(value) => update({ seed: value })}
        />
      </div>
    );
  }

  const video = descriptor.video;
  if (!video) {
    return null;
  }
  return (
    <div className="settings-panel" aria-label="Video settings">
      <OptionRow
        label="Duration (seconds)"
        options={(video.durationsSec ?? []).map((value) => String(value))}
        value={state.output.durationSec === undefined ? undefined : String(state.output.durationSec)}
        onChange={(value) => update({ durationSec: Number(value) })}
      />
      <OptionRow
        label="Aspect ratio"
        options={video.aspectRatios ?? []}
        value={state.output.aspectRatio}
        onChange={(value) => update({ aspectRatio: value })}
      />
      <OptionRow
        label="Resolution"
        options={video.resolutions ?? []}
        value={state.output.resolution}
        onChange={(value) => update({ resolution: value })}
      />
      {video.generateAudio === true ? (
        <div className="setting-row">
          <span className="setting-label">Generate audio</span>
          <label className="toggle-row">
            <input
              className="toggle-input"
              type="checkbox"
              checked={state.output.generateAudio === true}
              onChange={(event) => update({ generateAudio: event.target.checked })}
            />
            <span className="toggle-copy">
              <span className="toggle-copy__label">Generate audio</span>
            </span>
          </label>
        </div>
      ) : null}
      <SeedRow
        enabled={video.seed === true}
        value={state.output.seed}
        onChange={(value) => update({ seed: value })}
      />
    </div>
  );
}
