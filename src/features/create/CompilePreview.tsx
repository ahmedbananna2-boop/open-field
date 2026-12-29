import { useEffect, useState } from 'react';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { api } from '../../api/client.ts';
import { costLabel } from '../../lib/format.ts';
import type { CompileReport, GenerationIntent } from '../../../shared/types.ts';

interface CompilePreviewProps {
  intent: GenerationIntent | null;
}

interface PreviewState {
  report: CompileReport | null;
  error: string | null;
  loading: boolean;
}

export function CompilePreview({ intent }: CompilePreviewProps) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<PreviewState>({ report: null, error: null, loading: false });

  useEffect(() => {
    if (!open || !intent) {
      return;
    }
    let cancelled = false;
    setState((current) => ({ ...current, loading: true, error: null }));
    api<{ report: CompileReport }>('/api/compile/preview', {
      method: 'POST',
      body: { intent },
    })
      .then((response) => {
        if (cancelled) {
          return;
        }
        setState({ report: response.report, error: null, loading: false });
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        setState({
          report: null,
          error:
            error instanceof Error ? error.message : 'Preview failed.',
          loading: false,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [open, intent]);

  return (
    <div className="compile-preview-trigger">
      <Button variant="ghost" onClick={() => setOpen(true)}>
        Preview request
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Preview request"
        description="The compiler preview for the current intent. Nothing is submitted."
        size="lg"
      >
        {state.loading ? (
          <p className="panel__empty" role="status">
            Compiling…
          </p>
        ) : state.error ? (
          <p className="inline-alert inline-alert--danger" role="alert">
            {state.error}
          </p>
        ) : !intent ? (
          <p className="panel__empty">
            The composer is not valid yet, so there is no preview request to show.
          </p>
        ) : state.report ? (
          <ReportView report={state.report} />
        ) : null}
      </Dialog>
    </div>
  );
}

function ReportView({ report }: { report: CompileReport }) {
  return (
    <div className="compile-preview">
      <section>
        <h3 className="setting-label">Final prompt</h3>
        <p className="compile-preview__final">{report.finalPrompt}</p>
      </section>
      {report.character ? (
        <section>
          <h3 className="setting-label">Character</h3>
          <p>
            {report.character.name}:{' '}
            {report.character.mode === 'references'
              ? `references (${report.character.referenceCount})`
              : 'description only'}
          </p>
        </section>
      ) : null}
      <section>
        <h3 className="setting-label">Prompt-guided</h3>
        <ul className="compile-preview__list">
          {report.promptGuided.length === 0
            ? ['None.']
            : report.promptGuided.map((item) => (
                <li key={item}>{item}</li>
              ))}
        </ul>
      </section>
      {report.negativePrompt ? (
        <section>
          <h3 className="setting-label">Negative prompt</h3>
          <p>{report.negativePrompt}</p>
        </section>
      ) : null}
      {report.warnings.length > 0 ? (
        <section>
          <h3 className="setting-label">Warnings</h3>
          <ul className="compile-preview__list">
            {report.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </section>
      ) : null}
      <section>
        <h3 className="setting-label">Native parameters</h3>
        <dl className="compile-preview__params">
          {Object.keys(report.nativeParams).map((key) => (
            <div key={key}>
              <dt className="mono">{key}</dt>
              <dd className="mono">{String(report.nativeParams[key])}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section>
        <h3 className="setting-label">Inputs</h3>
        <ul className="compile-preview__list">
          {report.inputs.map((input) => (
            <li key={`${input.assetId}:${input.role}`}>
              {input.assetId} ({input.role})
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h3 className="setting-label">Estimated cost</h3>
        <p>{costLabel(report.estimate, null, report.target.adapter)}</p>
      </section>
      <section>
        <h3 className="setting-label">Request</h3>
        <p className="mono">
          {report.request.method} {report.request.url}
        </p>
        <pre className="compile-preview__body">
          {JSON.stringify(report.request.body, null, 2)}
        </pre>
      </section>
    </div>
  );
}
