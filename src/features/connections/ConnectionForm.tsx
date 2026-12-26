import { useId, useState, type FormEvent } from 'react';
import { Eye, EyeOff, Loader2, Plus, Trash2 } from 'lucide-react';
import { CONNECTION_TEMPLATES } from '../../../shared/connection-templates.ts';
import type { AdapterKind, Connection } from '../../../shared/types.ts';
import { ApiClientError, api } from '../../api/client.ts';
import { Button } from '../../components/Button.tsx';
import { Field } from '../../components/Field.tsx';
import { useStudio } from '../../store/studio.ts';
import {
  buildConnectionPayload,
  draftFromConnection,
  draftFromTemplate,
  keyLabel,
  type ConnectionDraft,
} from './connection-logic.ts';

export interface ConnectionFormProps {
  mode: 'create' | 'update';
  connection?: Connection;
  initialTemplateId?: string;
  onClose: () => void;
  onSaved: (connection: Connection, info: { created: boolean }) => void | Promise<void>;
}

const ADAPTER_DEFAULTS: Record<AdapterKind, { baseUrl: string; concurrency: number }> = {
  openai: { baseUrl: '', concurrency: 1 },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', concurrency: 2 },
  demo: { baseUrl: 'demo://local', concurrency: 1 },
};

function initialDraft(
  mode: 'create' | 'update',
  connection: Connection | undefined,
  templateId: string | undefined,
): ConnectionDraft {
  if (mode === 'update' && connection) {
    return draftFromConnection(connection);
  }
  return draftFromTemplate(templateId ?? 'custom');
}

export function ConnectionForm({
  mode,
  connection,
  initialTemplateId,
  onClose,
  onSaved,
}: ConnectionFormProps) {
  const baseId = useId();
  const fid = (name: string): string => `${baseId}-${name}`;
  const refreshConnections = useStudio((state) => state.refreshConnections);
  const toast = useStudio((state) => state.toast);
  const [draft, setDraft] = useState<ConnectionDraft>(() =>
    initialDraft(mode, connection, initialTemplateId),
  );
  const [isDirty, setIsDirty] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [status, setStatus] = useState('');

  function update(patch: Partial<ConnectionDraft>): void {
    setDraft((current) => ({ ...current, ...patch }));
    setIsDirty(true);
    setFormError(null);
  }

  function handleTemplateChange(templateId: string): void {
    if (templateId === draft.templateId) {
      return;
    }
    if (
      isDirty &&
      typeof window !== 'undefined' &&
      !window.confirm('Replace the current connection fields with this template?')
    ) {
      return;
    }
    setDraft(draftFromTemplate(templateId));
    setErrors({});
    setFormError(null);
    setIsDirty(false);
  }

  function handleAdapterChange(adapter: AdapterKind): void {
    setDraft((current) => {
      const next: ConnectionDraft = { ...current, adapter };
      if (adapter === 'demo') {
        next.baseUrl = 'demo://local';
        next.apiKey = '';
        next.removeKey = false;
        next.concurrency = 1;
      } else {
        if (current.adapter === 'demo' || current.baseUrl === '' || current.baseUrl.startsWith('demo://')) {
          next.baseUrl = ADAPTER_DEFAULTS[adapter].baseUrl;
        }
      }
      return next;
    });
    setIsDirty(true);
    setErrors({});
    setFormError(null);
  }

  function updateHeader(index: number, field: 'key' | 'value', value: string): void {
    setDraft((current) => ({
      ...current,
      headers: current.headers.map((row, rowIndex) =>
        rowIndex === index ? { ...row, [field]: value } : row,
      ),
    }));
    setIsDirty(true);
    setFormError(null);
  }

  function addHeader(): void {
    setDraft((current) => ({
      ...current,
      headers: [...current.headers, { key: '', value: '' }],
    }));
    setIsDirty(true);
  }

  function removeHeader(index: number): void {
    setDraft((current) => ({
      ...current,
      headers: current.headers.filter((_, rowIndex) => rowIndex !== index),
    }));
    setErrors((current) => {
      const next: Record<string, string> = {};
      for (const [key, message] of Object.entries(current)) {
        if (!key.startsWith('headers.')) {
          next[key] = message;
        }
      }
      return next;
    });
    setIsDirty(true);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting) {
      return;
    }
    const built = buildConnectionPayload(draft, mode);
    if (!built.ok) {
      setErrors(built.errors);
      setFormError('Fix the highlighted fields before saving.');
      return;
    }
    setErrors({});
    setFormError(null);
    setSubmitting(true);
    setStatus(mode === 'create' ? 'Saving connection…' : 'Saving changes…');
    try {
      let saved: Connection;
      if (mode === 'create') {
        const response = await api<{ connection: Connection }>('/api/connections', {
          method: 'POST',
          body: built.payload,
        });
        saved = response.connection;
      } else {
        if (!connection) {
          throw new Error('Connection is missing.');
        }
        const response = await api<{ connection: Connection }>(
          `/api/connections/${encodeURIComponent(connection.id)}`,
          {
            method: 'PATCH',
            body: built.payload,
          },
        );
        saved = response.connection;
      }
      setDraft((current) => ({ ...current, apiKey: '', removeKey: false }));
      if (mode === 'update') {
        await refreshConnections();
        toast('Connection saved.', 'success');
      }
      await onSaved(saved, { created: mode === 'create' });
      onClose();
    } catch (caught) {
      if (caught instanceof ApiClientError) {
        setFormError(caught.message);
      } else if (caught instanceof Error && caught.message.trim().length > 0) {
        setFormError(caught.message);
      } else {
        setFormError('Could not save the connection. Check that the Open Field server is running.');
      }
    } finally {
      setSubmitting(false);
      setStatus('');
    }
  }

  const savedKeyLabel =
    connection && connection.hasKey
      ? keyLabel(true, connection.keyLast4)
      : 'No key saved';

  return (
    <form className="connection-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
      {formError ? (
        <p className="inline-alert inline-alert--danger connection-form__alert" role="alert">
          {formError}
        </p>
      ) : null}

      {mode === 'create' ? (
        <Field
          label="Template"
          htmlFor={fid('template')}
          hint="Choosing a template fills the adapter, name, and default URL. Editing a field first asks before replacing it."
        >
          <select
            id={fid('template')}
            className="input select-input"
            value={draft.templateId ?? 'custom'}
            onChange={(event) => handleTemplateChange(event.target.value)}
            disabled={submitting}
          >
            {CONNECTION_TEMPLATES.map((template) => (
              <option key={template.id} value={template.id}>
                {template.name}
              </option>
            ))}
          </select>
        </Field>
      ) : null}

      <div className="connection-form__grid">
        <Field label="Name" htmlFor={fid('name')} error={errors.name} required>
          <input
            id={fid('name')}
            className="input"
            type="text"
            value={draft.name}
            onChange={(event) => update({ name: event.target.value })}
            maxLength={120}
            autoComplete="off"
            disabled={submitting}
            aria-invalid={Boolean(errors.name)}
          />
        </Field>

        <Field
          label="Adapter"
          htmlFor={fid('adapter')}
          hint="OpenAI-compatible local servers use the openai adapter."
          error={errors.adapter}
        >
          <select
            id={fid('adapter')}
            className="input select-input"
            value={draft.adapter}
            onChange={(event) => handleAdapterChange(event.target.value as AdapterKind)}
            disabled={submitting}
          >
            <option value="openai">openai — OpenAI-compatible server</option>
            <option value="openrouter">openrouter — OpenRouter</option>
            <option value="demo">demo — bundled sample media</option>
          </select>
        </Field>
      </div>

      <Field
        label="Base URL"
        htmlFor={fid('baseUrl')}
        error={errors.baseUrl}
        required={draft.adapter !== 'demo'}
        hint={
          draft.adapter === 'demo'
            ? 'Demo mode uses bundled sample media; its base URL is fixed to demo://local.'
            : 'Include the /v1 path when your server needs it. Do not put API keys or query strings here.'
        }
      >
        <input
          id={fid('baseUrl')}
          className="input mono"
          type="text"
          value={draft.baseUrl}
          onChange={(event) => update({ baseUrl: event.target.value })}
          placeholder={draft.adapter === 'demo' ? 'demo://local' : 'http://localhost:1234/v1'}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={submitting || draft.adapter === 'demo'}
          readOnly={draft.adapter === 'demo'}
          aria-invalid={Boolean(errors.baseUrl)}
        />
      </Field>

      {draft.adapter !== 'demo' ? (
        <div className="connection-form__key">
          <Field
            label="API key"
            htmlFor={fid('apiKey')}
            hint={
              mode === 'update'
                ? draft.removeKey
                  ? 'The saved key will be removed when you save.'
                  : 'Leave blank to keep the saved key. Enter a new key to replace it.'
                : 'Optional for local servers; required by hosted providers.'
            }
            error={errors.apiKey}
          >
            <div className="input-with-action">
              <input
                id={fid('apiKey')}
                className="input"
                type={showKey ? 'text' : 'password'}
                value={draft.apiKey}
                onChange={(event) => update({ apiKey: event.target.value })}
                placeholder={
                  mode === 'update' ? `${savedKeyLabel} — leave blank to keep` : 'Paste API key'
                }
                autoComplete="new-password"
                autoCapitalize="none"
                spellCheck={false}
                disabled={submitting || draft.removeKey}
                aria-invalid={Boolean(errors.apiKey)}
              />
              <button
                type="button"
                className="icon-button input-with-action__button"
                aria-label={showKey ? 'Hide API key' : 'Show API key'}
                aria-pressed={showKey}
                onClick={() => setShowKey((value) => !value)}
                disabled={submitting || draft.removeKey}
              >
                {showKey ? (
                  <EyeOff size={18} aria-hidden="true" />
                ) : (
                  <Eye size={18} aria-hidden="true" />
                )}
              </button>
            </div>
          </Field>
          {mode === 'update' && connection?.hasKey ? (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={draft.removeKey}
                onChange={(event) =>
                  update({ removeKey: event.target.checked, apiKey: '' })
                }
                disabled={submitting}
              />
              <span>Remove saved key</span>
            </label>
          ) : null}
        </div>
      ) : (
        <p className="form-note">
          Demo mode needs no API key and never makes network requests to a provider.
        </p>
      )}

      <div className="connection-form__grid">
        <Field
          label="Concurrency"
          htmlFor={fid('concurrency')}
          error={errors.concurrency}
          hint={
            draft.adapter === 'demo'
              ? 'Demo runs one request at a time.'
              : `How many jobs may run at once (1–4). Default for ${draft.adapter}: ${ADAPTER_DEFAULTS[draft.adapter].concurrency}.`
          }
        >
          <select
            id={fid('concurrency')}
            className="input select-input"
            value={draft.concurrency}
            onChange={(event) => update({ concurrency: Number(event.target.value) })}
            disabled={submitting || draft.adapter === 'demo'}
          >
            {[1, 2, 3, 4].map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </Field>

        <Field
          label="Routing priority"
          htmlFor={fid('routingPriority')}
          error={errors.routingPriority}
          hint="Whole number 0–9999; lower numbers are tried first."
        >
          <input
            id={fid('routingPriority')}
            className="input"
            type="number"
            min={0}
            max={9999}
            step={1}
            value={Number.isFinite(draft.routingPriority) ? draft.routingPriority : ''}
            onChange={(event) => update({ routingPriority: Number(event.target.value) })}
            disabled={submitting}
            aria-invalid={Boolean(errors.routingPriority)}
          />
        </Field>
      </div>

      <div className="connection-form__toggle-row">
        <label className="toggle-row">
          <input
            className="toggle-input"
            type="checkbox"
            checked={draft.enabled}
            onChange={(event) => update({ enabled: event.target.checked })}
            disabled={submitting}
          />
          <span className="toggle-track" aria-hidden="true">
            <span className="toggle-thumb" />
          </span>
          <span className="toggle-copy">
            <span className="toggle-copy__label">Enabled</span>
            <span className="toggle-copy__hint">Disabled connections stay saved but are skipped by routing.</span>
          </span>
        </label>
      </div>

      <fieldset className="connection-form__headers">
        <legend className="field__label">Custom headers</legend>
        <p className="field__hint">
          Optional HTTP headers sent with provider requests. Do not put Authorization or hop-by-hop
          headers here — use the API key field instead. Up to 20 headers.
        </p>
        {errors.headers ? (
          <p className="field__error" role="alert">
            {errors.headers}
          </p>
        ) : null}
        {draft.headers.length === 0 ? (
          <p className="form-note">No custom headers.</p>
        ) : (
          <div className="header-rows">
            {draft.headers.map((row, index) => {
              const keyError = errors[`headers.${index}.key`];
              const valueError = errors[`headers.${index}.value`];
              return (
                <div className="header-row" key={index}>
                  <div className="header-row__inputs">
                    <input
                      className="input mono"
                      type="text"
                      value={row.key}
                      onChange={(event) => updateHeader(index, 'key', event.target.value)}
                      placeholder="X-Custom-Header"
                      aria-label={`Header ${index + 1} name`}
                      aria-invalid={Boolean(keyError)}
                      autoComplete="off"
                      spellCheck={false}
                      disabled={submitting}
                    />
                    <input
                      className="input"
                      type="text"
                      value={row.value}
                      onChange={(event) => updateHeader(index, 'value', event.target.value)}
                      placeholder="Value"
                      aria-label={`Header ${index + 1} value`}
                      aria-invalid={Boolean(valueError)}
                      autoComplete="off"
                      spellCheck={false}
                      disabled={submitting}
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      className="header-row__remove"
                      aria-label={`Remove header ${index + 1}`}
                      onClick={() => removeHeader(index)}
                      disabled={submitting}
                    >
                      <Trash2 size={16} aria-hidden="true" />
                    </Button>
                  </div>
                  {keyError ? (
                    <p className="field__error" role="alert">
                      {keyError}
                    </p>
                  ) : null}
                  {valueError ? (
                    <p className="field__error" role="alert">
                      {valueError}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
        <div>
          <Button
            variant="secondary"
            size="sm"
            onClick={addHeader}
            disabled={submitting || draft.headers.length >= 20}
          >
            <Plus size={16} aria-hidden="true" />
            Add header
          </Button>
          {draft.headers.length > 0 ? (
            <span className="header-rows__count mono">
              {draft.headers.length} / 20
            </span>
          ) : null}
        </div>
      </fieldset>

      <div className="connection-form__footer">
        <p className="connection-form__status" role="status" aria-live="polite">
          {status}
        </p>
        <div className="connection-form__actions">
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={submitting} aria-busy={submitting}>
            {submitting ? (
              <>
                <Loader2 size={17} className="spin" aria-hidden="true" />
                Saving…
              </>
            ) : mode === 'create' ? (
              'Save connection'
            ) : (
              'Save changes'
            )}
          </Button>
        </div>
      </div>
    </form>
  );
}
