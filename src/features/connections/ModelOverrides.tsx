import { useId, useState } from 'react';
import { Loader2, Plus, RotateCcw, Trash2 } from 'lucide-react';
import type { ModelRecord } from '../../../shared/types.ts';
import { ApiClientError, api } from '../../api/client.ts';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { Field } from '../../components/Field.tsx';
import { useStudio } from '../../store/studio.ts';
import {
  buildOverridePayload,
  overrideDraftFromRecord,
  resetOverrideDraft,
  sourceLabel,
  type ChatOverrideDraft,
  type ImageOverrideDraft,
  type OverrideDraft,
  type PricingOverrideDraft,
  type VideoOverrideDraft,
} from './connection-logic.ts';

export interface ModelOverridesProps {
  record: ModelRecord;
  onClose: () => void;
  onSaved: (record: ModelRecord) => void;
}

type OverrideSection = keyof OverrideDraft;

function SectionSwitch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled: boolean;
}) {
  return (
    <label className="override-switch">
      <input
        className="toggle-input"
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        disabled={disabled}
        aria-label={label}
      />
      <span className="toggle-track" aria-hidden="true">
        <span className="toggle-thumb" />
      </span>
      <span className="override-switch__label">Override this section</span>
    </label>
  );
}

function CheckField({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="check-field">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}

export function ModelOverrides({ record, onClose, onSaved }: ModelOverridesProps) {
  const baseId = useId();
  const fid = (name: string): string => `${baseId}-${name}`;
  const toast = useStudio((state) => state.toast);
  const [draft, setDraft] = useState<OverrideDraft>(() => overrideDraftFromRecord(record));
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const built = buildOverridePayload(draft, record);
  const hasDirty = (Object.keys(draft) as OverrideSection[]).some(
    (section) => draft[section].dirty,
  );
  const busy = saving || resetting;
  const canSave = hasDirty && built.ok && !busy;

  function setSectionEnabled(section: OverrideSection, enabled: boolean): void {
    setDraft((current) => ({
      ...current,
      [section]: { ...current[section], enabled, dirty: true },
    }));
    setServerError(null);
  }

  function touchChat(patch: Partial<ChatOverrideDraft>): void {
    setDraft((current) => ({
      ...current,
      chat: { ...current.chat, ...patch, enabled: true, dirty: true },
    }));
    setServerError(null);
  }

  function touchImage(patch: Partial<ImageOverrideDraft>): void {
    setDraft((current) => ({
      ...current,
      image: { ...current.image, ...patch, enabled: true, dirty: true },
    }));
    setServerError(null);
  }

  function touchVideo(patch: Partial<VideoOverrideDraft>): void {
    setDraft((current) => ({
      ...current,
      video: { ...current.video, ...patch, enabled: true, dirty: true },
    }));
    setServerError(null);
  }

  function touchPricing(patch: Partial<PricingOverrideDraft>): void {
    setDraft((current) => ({
      ...current,
      pricing: { ...current.pricing, ...patch, enabled: true, dirty: true },
    }));
    setServerError(null);
  }

  function requestClose(): void {
    if (!busy) {
      onClose();
    }
  }

  async function save(): Promise<void> {
    if (!canSave || !built.ok) {
      return;
    }
    setSaving(true);
    setServerError(null);
    try {
      const response = await api<{ model: ModelRecord }>(
        `/api/connections/${encodeURIComponent(record.connectionId)}/models/${encodeURIComponent(record.modelId)}`,
        {
          method: 'PATCH',
          body: { overrides: built.overrides },
        },
      );
      setDraft(resetOverrideDraft(response.model));
      onSaved(response.model);
      toast('Capability overrides saved.', 'success');
      onClose();
    } catch (caught) {
      setServerError(
        caught instanceof ApiClientError
          ? caught.message
          : 'Could not save capability overrides. Check that the Open Field server is running.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function resetToDiscovered(): Promise<void> {
    if (busy) {
      return;
    }
    setResetting(true);
    setServerError(null);
    try {
      const response = await api<{ model: ModelRecord }>(
        `/api/connections/${encodeURIComponent(record.connectionId)}/models/${encodeURIComponent(record.modelId)}/reset`,
        { method: 'POST' },
      );
      setDraft(resetOverrideDraft(response.model));
      onSaved(response.model);
      toast('Reset to discovered capabilities.', 'success');
      onClose();
    } catch (caught) {
      setServerError(
        caught instanceof ApiClientError
          ? caught.message
          : 'Could not reset capability overrides. Check that the Open Field server is running.',
      );
    } finally {
      setResetting(false);
    }
  }

  return (
    <Dialog
      open
      onClose={requestClose}
      title={record.descriptor.displayName}
      description={
        <>
          Edit capabilities for <span className="mono">{record.modelId}</span> · {sourceLabel(record)}
        </>
      }
      size="lg"
      className="override-dialog"
      footer={
        <>
          {record.overrides !== null ? (
            <Button
              variant="ghost"
              className="override-reset"
              onClick={() => void resetToDiscovered()}
              disabled={busy}
              aria-busy={resetting}
            >
              {resetting ? (
                <Loader2 size={16} className="spin" aria-hidden="true" />
              ) : (
                <RotateCcw size={16} aria-hidden="true" />
              )}
              Reset to discovered
            </Button>
          ) : null}
          <Button variant="ghost" onClick={requestClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void save()}
            disabled={!canSave}
            aria-busy={saving}
          >
            {saving ? (
              <>
                <Loader2 size={17} className="spin" aria-hidden="true" />
                Saving…
              </>
            ) : (
              'Save changes'
            )}
          </Button>
        </>
      }
    >
      <div className="override-editor">
        <p className="override-notice">
          Manual overrides stay when you sync this connection. Untouched sections keep following
          discovered data.
        </p>
        {built.ok ? null : (
          <div className="override-errors" role="alert">
            <p className="override-errors__title">Fix these fields before saving:</p>
            <ul>
              {built.errors.map((message, index) => (
                <li key={`${index}-${message}`}>{message}</li>
              ))}
            </ul>
          </div>
        )}
        {serverError ? (
          <p className="inline-alert inline-alert--danger" role="alert">
            {serverError}
          </p>
        ) : null}
        <p className="sr-only" role="status" aria-live="polite">
          {saving ? 'Saving capability overrides…' : resetting ? 'Resetting to discovered capabilities…' : ''}
        </p>

        <section className="override-section" aria-labelledby={fid('chat-heading')}>
          <header className="override-section__header">
            <div>
              <h3 className="override-section__title" id={fid('chat-heading')}>
                Chat
              </h3>
              <p className="override-section__hint">
                Chat-capable models power Prompt Enhance and future text tools.
              </p>
            </div>
            <SectionSwitch
              checked={draft.chat.enabled}
              onChange={(checked) => setSectionEnabled('chat', checked)}
              label="Override chat capabilities"
              disabled={busy}
            />
          </header>
          <fieldset className="override-fieldset" disabled={!draft.chat.enabled || busy}>
            <legend className="sr-only">Chat override fields</legend>
            <div className="override-check-grid">
              <CheckField
                label="Vision"
                checked={draft.chat.vision}
                onChange={(vision) => touchChat({ vision })}
              />
              <CheckField
                label="Tools"
                checked={draft.chat.tools}
                onChange={(tools) => touchChat({ tools })}
              />
              <CheckField
                label="Streaming"
                checked={draft.chat.streaming}
                onChange={(streaming) => touchChat({ streaming })}
              />
            </div>
          </fieldset>
        </section>

        <section className="override-section" aria-labelledby={fid('image-heading')}>
          <header className="override-section__header">
            <div>
              <h3 className="override-section__title" id={fid('image-heading')}>
                Image
              </h3>
              <p className="override-section__hint">
                Text-to-image, reference edits, output choices, and loop controls.
              </p>
            </div>
            <SectionSwitch
              checked={draft.image.enabled}
              onChange={(checked) => setSectionEnabled('image', checked)}
              label="Override image capabilities"
              disabled={busy}
            />
          </header>
          <fieldset className="override-fieldset" disabled={!draft.image.enabled || busy}>
            <legend className="sr-only">Image override fields</legend>
            <div className="override-check-grid">
              <CheckField
                label="Generate from text"
                checked={draft.image.generate}
                onChange={(generate) => touchImage({ generate })}
              />
              <CheckField
                label="Reference edits"
                checked={draft.image.editEnabled}
                onChange={(editEnabled) => touchImage({ editEnabled })}
              />
              <CheckField
                label="Seed"
                checked={draft.image.seed}
                onChange={(seed) => touchImage({ seed })}
              />
              <CheckField
                label="Negative prompt"
                checked={draft.image.negativePrompt}
                onChange={(negativePrompt) => touchImage({ negativePrompt })}
              />
            </div>
            <div className="override-grid override-grid--three">
              {draft.image.editEnabled ? (
                <>
                  <Field label="Edit min refs" htmlFor={fid('image-edit-min')}>
                    <input
                      id={fid('image-edit-min')}
                      className="input"
                      type="number"
                      min={0}
                      step={1}
                      value={draft.image.editMin}
                      onChange={(event) => touchImage({ editMin: event.target.value })}
                    />
                  </Field>
                  <Field label="Edit max refs" htmlFor={fid('image-edit-max')}>
                    <input
                      id={fid('image-edit-max')}
                      className="input"
                      type="number"
                      min={0}
                      step={1}
                      value={draft.image.editMax}
                      onChange={(event) => touchImage({ editMax: event.target.value })}
                    />
                  </Field>
                </>
              ) : null}
              <Field label="Max images (n)" htmlFor={fid('image-max-n')}>
                <input
                  id={fid('image-max-n')}
                  className="input"
                  type="number"
                  min={1}
                  step={1}
                  value={draft.image.maxN}
                  onChange={(event) => touchImage({ maxN: event.target.value })}
                />
              </Field>
            </div>
            {draft.image.editEnabled ? (
              <div className="override-check-grid">
                <CheckField
                  label="Edit mask"
                  checked={draft.image.mask}
                  onChange={(mask) => touchImage({ mask })}
                />
                <CheckField
                  label="Edit strength"
                  checked={draft.image.strength}
                  onChange={(strength) => touchImage({ strength })}
                />
              </div>
            ) : null}
            <div className="override-grid">
              <Field label="Aspect ratios" htmlFor={fid('image-aspects')} hint="Comma-separated, e.g. 16:9, 1:1">
                <input
                  id={fid('image-aspects')}
                  className="input"
                  type="text"
                  value={draft.image.aspectRatios}
                  onChange={(event) => touchImage({ aspectRatios: event.target.value })}
                  placeholder="16:9, 1:1"
                />
              </Field>
              <Field label="Resolutions" htmlFor={fid('image-resolutions')} hint="Comma-separated, e.g. 1K, 2K">
                <input
                  id={fid('image-resolutions')}
                  className="input"
                  type="text"
                  value={draft.image.resolutions}
                  onChange={(event) => touchImage({ resolutions: event.target.value })}
                  placeholder="1K, 2K"
                />
              </Field>
              <Field label="Sizes" htmlFor={fid('image-sizes')} hint="Comma-separated, e.g. 1024x1024">
                <input
                  id={fid('image-sizes')}
                  className="input"
                  type="text"
                  value={draft.image.sizes}
                  onChange={(event) => touchImage({ sizes: event.target.value })}
                  placeholder="1024x1024"
                />
              </Field>
              <Field label="Quality" htmlFor={fid('image-quality')} hint="Comma-separated, e.g. standard, hd">
                <input
                  id={fid('image-quality')}
                  className="input"
                  type="text"
                  value={draft.image.quality}
                  onChange={(event) => touchImage({ quality: event.target.value })}
                  placeholder="standard"
                />
              </Field>
              <Field label="Output formats" htmlFor={fid('image-formats')} hint="Comma-separated, e.g. png, webp">
                <input
                  id={fid('image-formats')}
                  className="input"
                  type="text"
                  value={draft.image.outputFormats}
                  onChange={(event) => touchImage({ outputFormats: event.target.value })}
                  placeholder="png"
                />
              </Field>
            </div>
          </fieldset>
        </section>

        <section className="override-section" aria-labelledby={fid('video-heading')}>
          <header className="override-section__header">
            <div>
              <h3 className="override-section__title" id={fid('video-heading')}>
                Video
              </h3>
              <p className="override-section__hint">
                Frame inputs, reference images, tasks, durations, motion parameters, and audio.
              </p>
            </div>
            <SectionSwitch
              checked={draft.video.enabled}
              onChange={(checked) => setSectionEnabled('video', checked)}
              label="Override video capabilities"
              disabled={busy}
            />
          </header>
          <fieldset className="override-fieldset" disabled={!draft.video.enabled || busy}>
            <legend className="sr-only">Video override fields</legend>
            <div className="override-subhead">Modes</div>
            <div className="override-check-grid">
              <CheckField
                label="Text to video"
                checked={draft.video.textToVideo}
                onChange={(textToVideo) => touchVideo({ textToVideo })}
              />
              <CheckField
                label="Image to video"
                checked={draft.video.imageToVideo}
                onChange={(imageToVideo) => touchVideo({ imageToVideo })}
              />
              <CheckField
                label="Reference to video"
                checked={draft.video.referenceToVideo}
                onChange={(referenceToVideo) => touchVideo({ referenceToVideo })}
              />
              <CheckField
                label="Reference audio"
                checked={draft.video.referenceAudio}
                onChange={(referenceAudio) => touchVideo({ referenceAudio })}
              />
              <CheckField
                label="Generate audio"
                checked={draft.video.generateAudio}
                onChange={(generateAudio) => touchVideo({ generateAudio })}
              />
              <CheckField
                label="Seed"
                checked={draft.video.seed}
                onChange={(seed) => touchVideo({ seed })}
              />
            </div>
            <div className="override-subhead">Frame inputs</div>
            <div className="override-check-grid">
              <CheckField
                label="First frame"
                checked={draft.video.frameInputs.first_frame}
                onChange={(checked) =>
                  touchVideo({ frameInputs: { ...draft.video.frameInputs, first_frame: checked } })
                }
              />
              <CheckField
                label="Last frame"
                checked={draft.video.frameInputs.last_frame}
                onChange={(checked) =>
                  touchVideo({ frameInputs: { ...draft.video.frameInputs, last_frame: checked } })
                }
              />
            </div>
            <div className="override-subhead">Tasks</div>
            <div className="override-check-grid">
              <CheckField
                label="Generate"
                checked={draft.video.tasks.generate}
                onChange={(checked) =>
                  touchVideo({ tasks: { ...draft.video.tasks, generate: checked } })
                }
              />
              <CheckField
                label="Edit"
                checked={draft.video.tasks.edit}
                onChange={(checked) =>
                  touchVideo({ tasks: { ...draft.video.tasks, edit: checked } })
                }
              />
              <CheckField
                label="Extend"
                checked={draft.video.tasks.extend}
                onChange={(checked) =>
                  touchVideo({ tasks: { ...draft.video.tasks, extend: checked } })
                }
              />
            </div>
            <div className="override-grid override-grid--three">
              <Field label="Max reference images" htmlFor={fid('video-max-ref-images')}>
                <input
                  id={fid('video-max-ref-images')}
                  className="input"
                  type="number"
                  min={0}
                  step={1}
                  value={draft.video.maxReferenceImages}
                  onChange={(event) => touchVideo({ maxReferenceImages: event.target.value })}
                />
              </Field>
              <Field label="Max reference videos" htmlFor={fid('video-max-ref-videos')}>
                <input
                  id={fid('video-max-ref-videos')}
                  className="input"
                  type="number"
                  min={0}
                  step={1}
                  value={draft.video.maxReferenceVideos}
                  onChange={(event) => touchVideo({ maxReferenceVideos: event.target.value })}
                />
              </Field>
              <Field label="Durations (seconds)" htmlFor={fid('video-durations')} hint="Comma-separated positive numbers">
                <input
                  id={fid('video-durations')}
                  className="input"
                  type="text"
                  value={draft.video.durationsSec}
                  onChange={(event) => touchVideo({ durationsSec: event.target.value })}
                  placeholder="4, 6, 8"
                />
              </Field>
              <Field label="Aspect ratios" htmlFor={fid('video-aspects')} hint="Comma-separated">
                <input
                  id={fid('video-aspects')}
                  className="input"
                  type="text"
                  value={draft.video.aspectRatios}
                  onChange={(event) => touchVideo({ aspectRatios: event.target.value })}
                  placeholder="16:9, 9:16"
                />
              </Field>
              <Field label="Resolutions" htmlFor={fid('video-resolutions')} hint="Comma-separated">
                <input
                  id={fid('video-resolutions')}
                  className="input"
                  type="text"
                  value={draft.video.resolutions}
                  onChange={(event) => touchVideo({ resolutions: event.target.value })}
                  placeholder="1K, 2K"
                />
              </Field>
            </div>
          </fieldset>
        </section>

        <section className="override-section" aria-labelledby={fid('pricing-heading')}>
          <header className="override-section__header">
            <div>
              <h3 className="override-section__title" id={fid('pricing-heading')}>
                Pricing
              </h3>
              <p className="override-section__hint">
                Optional USD estimates. Leave fields blank to keep discovered pricing behavior.
              </p>
            </div>
            <SectionSwitch
              checked={draft.pricing.enabled}
              onChange={(checked) => setSectionEnabled('pricing', checked)}
              label="Override pricing capabilities"
              disabled={busy}
            />
          </header>
          <fieldset className="override-fieldset" disabled={!draft.pricing.enabled || busy}>
            <legend className="sr-only">Pricing override fields</legend>
            <div className="override-grid">
              <Field label="Price per image (USD)" htmlFor={fid('price-image')}>
                <input
                  id={fid('price-image')}
                  className="input"
                  type="number"
                  min={0}
                  step="any"
                  value={draft.pricing.imagePerImageUsd}
                  onChange={(event) => touchPricing({ imagePerImageUsd: event.target.value })}
                  placeholder="0.04"
                />
              </Field>
              <Field label="Price per megapixel (USD)" htmlFor={fid('price-megapixel')}>
                <input
                  id={fid('price-megapixel')}
                  className="input"
                  type="number"
                  min={0}
                  step="any"
                  value={draft.pricing.imagePerMegapixelUsd}
                  onChange={(event) => touchPricing({ imagePerMegapixelUsd: event.target.value })}
                  placeholder="0.01"
                />
              </Field>
              <Field label="Chat input per 1M tokens (USD)" htmlFor={fid('price-chat-input')}>
                <input
                  id={fid('price-chat-input')}
                  className="input"
                  type="number"
                  min={0}
                  step="any"
                  value={draft.pricing.chatInputPerMTokUsd}
                  onChange={(event) => touchPricing({ chatInputPerMTokUsd: event.target.value })}
                  placeholder="0.15"
                />
              </Field>
              <Field label="Chat output per 1M tokens (USD)" htmlFor={fid('price-chat-output')}>
                <input
                  id={fid('price-chat-output')}
                  className="input"
                  type="number"
                  min={0}
                  step="any"
                  value={draft.pricing.chatOutputPerMTokUsd}
                  onChange={(event) => touchPricing({ chatOutputPerMTokUsd: event.target.value })}
                  placeholder="0.60"
                />
              </Field>
            </div>

            <div className="override-repeat">
              <div className="override-repeat__header">
                <span className="field__label">Image price by resolution</span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    touchPricing({
                      imageByResolution: [
                        ...draft.pricing.imageByResolution,
                        { resolution: '', usd: '' },
                      ],
                    })
                  }
                >
                  <Plus size={15} aria-hidden="true" />
                  Add resolution
                </Button>
              </div>
              <p className="field__hint">Resolution label (e.g. 1K) and non-negative USD amount.</p>
              {draft.pricing.imageByResolution.length === 0 ? (
                <p className="form-note">No resolution-specific image prices.</p>
              ) : (
                <div className="override-rows">
                  {draft.pricing.imageByResolution.map((row, index) => (
                    <div className="override-row" key={index}>
                      <input
                        className="input"
                        type="text"
                        value={row.resolution}
                        aria-label={`Image resolution ${index + 1}`}
                        placeholder="Resolution (e.g. 1K)"
                        onChange={(event) =>
                          touchPricing({
                            imageByResolution: draft.pricing.imageByResolution.map((item, itemIndex) =>
                              itemIndex === index
                                ? { ...item, resolution: event.target.value }
                                : item,
                            ),
                          })
                        }
                      />
                      <input
                        className="input"
                        type="number"
                        min={0}
                        step="any"
                        value={row.usd}
                        aria-label={`Image resolution ${index + 1} price in USD`}
                        placeholder="USD"
                        onChange={(event) =>
                          touchPricing({
                            imageByResolution: draft.pricing.imageByResolution.map((item, itemIndex) =>
                              itemIndex === index ? { ...item, usd: event.target.value } : item,
                            ),
                          })
                        }
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Remove image resolution ${index + 1}`}
                        onClick={() =>
                          touchPricing({
                            imageByResolution: draft.pricing.imageByResolution.filter(
                              (_, itemIndex) => itemIndex !== index,
                            ),
                          })
                        }
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="override-repeat">
              <div className="override-repeat__header">
                <span className="field__label">Video price per second</span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    touchPricing({
                      videoPerSecond: [
                        ...draft.pricing.videoPerSecond,
                        { resolutions: '', audio: false, usdPerSecond: '' },
                      ],
                    })
                  }
                >
                  <Plus size={15} aria-hidden="true" />
                  Add video price
                </Button>
              </div>
              <p className="field__hint">
                Optional comma-separated resolutions, audio flag, and non-negative USD per second.
              </p>
              {draft.pricing.videoPerSecond.length === 0 ? (
                <p className="form-note">No per-second video prices.</p>
              ) : (
                <div className="override-rows">
                  {draft.pricing.videoPerSecond.map((row, index) => (
                    <div className="override-row override-row--video" key={index}>
                      <input
                        className="input"
                        type="text"
                        value={row.resolutions}
                        aria-label={`Video price ${index + 1} resolutions`}
                        placeholder="Resolutions (optional)"
                        onChange={(event) =>
                          touchPricing({
                            videoPerSecond: draft.pricing.videoPerSecond.map((item, itemIndex) =>
                              itemIndex === index
                                ? { ...item, resolutions: event.target.value }
                                : item,
                            ),
                          })
                        }
                      />
                      <label className="check-field check-field--inline">
                        <input
                          type="checkbox"
                          checked={row.audio}
                          onChange={(event) =>
                            touchPricing({
                              videoPerSecond: draft.pricing.videoPerSecond.map((item, itemIndex) =>
                                itemIndex === index
                                  ? { ...item, audio: event.target.checked }
                                  : item,
                              ),
                            })
                          }
                        />
                        <span>Audio</span>
                      </label>
                      <input
                        className="input"
                        type="number"
                        min={0}
                        step="any"
                        value={row.usdPerSecond}
                        aria-label={`Video price ${index + 1} USD per second`}
                        placeholder="USD / sec"
                        onChange={(event) =>
                          touchPricing({
                            videoPerSecond: draft.pricing.videoPerSecond.map((item, itemIndex) =>
                              itemIndex === index
                                ? { ...item, usdPerSecond: event.target.value }
                                : item,
                            ),
                          })
                        }
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Remove video price ${index + 1}`}
                        onClick={() =>
                          touchPricing({
                            videoPerSecond: draft.pricing.videoPerSecond.filter(
                              (_, itemIndex) => itemIndex !== index,
                            ),
                          })
                        }
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </fieldset>
        </section>
      </div>
    </Dialog>
  );
}
