import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../api/client.ts';
import { DEFAULT_SETTINGS, useStudio } from '../../store/studio.ts';
import type {
  AssetView,
  GenerationView,
  InputRole,
  ModelDescriptor,
} from '../../../shared/types.ts';
import { hydrateComposer, type ComposerState } from './composer-logic.ts';
import { ConnectPrompt } from './ConnectPrompt';
import { GenerationComposer } from './GenerationComposer';
import { RecentResults } from './RecentResults';

interface WorkspacePageProps {
  kind: 'image' | 'video';
  direction: string;
}

interface HandoffInput {
  assetId: string;
  role: InputRole;
}

export function WorkspacePage({ kind, direction }: WorkspacePageProps) {
  const connections = useStudio((state) => state.connections);
  const settings = useStudio((state) => state.settings);
  const modelsByConnection = useStudio((state) => state.modelsByConnection);
  const toast = useStudio((state) => state.toast);
  const [searchParams, setSearchParams] = useSearchParams();
  const [handoffInput, setHandoffInput] = useState<HandoffInput | null>(null);
  const [handoffState, setHandoffState] = useState<ComposerState | null>(null);
  const consumedRef = useRef(false);

  useEffect(() => {
    if (consumedRef.current) {
      return;
    }
    consumedRef.current = true;
    const assetId = searchParams.get('asset');
    if (assetId) {
      void (async () => {
        try {
          const response = await api<{ asset: AssetView }>(
            `/api/assets/${encodeURIComponent(assetId)}`,
          );
          const role = searchParams.get('role') ?? 'reference';
          if (role === 'reference' || role === 'first_frame' || role === 'last_frame') {
            setHandoffInput({ assetId: response.asset.id, role: role });
          }
        } catch {
          toast('That asset could not be loaded.', 'danger');
        } finally {
          setSearchParams({}, { replace: true });
        }
      })();
      return;
    }
    const fromGeneration = searchParams.get('fromGeneration');
    if (fromGeneration) {
      void (async () => {
        try {
          const response = await api<{ generation: GenerationView }>(
            `/api/generations/${encodeURIComponent(fromGeneration)}`,
          );
          const generation = response.generation;
          if (generation.kind !== kind) {
            toast('That generation is not an ' + kind + '.', 'danger');
          } else {
            const target = generation.intent.target;
            let descriptor: ModelDescriptor | null = null;
            if (target.mode === 'pinned') {
              const records = modelsByConnection[target.connectionId] ?? [];
              const record = records.find((item) => item.modelId === target.modelId);
              if (record) {
                descriptor = record.descriptor;
              }
            }
            if (descriptor) {
              const hydrated = hydrateComposer(
                generation.intent,
                kind,
                settings ?? DEFAULT_SETTINGS,
                descriptor,
              );
              if (hydrated) {
                setHandoffState(hydrated);
              }
            }
          }
        } catch {
          toast('That generation could not be loaded.', 'danger');
        } finally {
          setSearchParams({}, { replace: true });
        }
      })();
    }
  }, [searchParams, kind, modelsByConnection, settings, toast, setSearchParams]);

  const hasEnabled = connections.some((connection) => connection.enabled);

  if (!hasEnabled) {
    return (
      <div className="workspace-page">
        <header className="page-header">
          <div>
            <p className="eyebrow mono">WORKSPACE / {kind.toUpperCase()}</p>
            <h1 className="page-title">{kind === 'image' ? 'Image' : 'Video'}.</h1>
            <p className="page-subtitle">{direction}</p>
          </div>
        </header>
        <ConnectPrompt hasConnections={connections.length > 0} />
      </div>
    );
  }

  return (
    <div className="workspace-page">
      <header className="page-header">
        <div>
          <p className="eyebrow mono">WORKSPACE / {kind.toUpperCase()}</p>
          <h1 className="page-title">{kind === 'image' ? 'Image' : 'Video'}.</h1>
          <p className="page-subtitle">{direction}</p>
        </div>
      </header>
      <GenerationComposer
        kind={kind}
        handoffInput={handoffInput}
        onHandoffInputConsumed={() => setHandoffInput(null)}
        handoffState={handoffState}
        onHandoffStateConsumed={() => setHandoffState(null)}
      />
      <RecentResults kind={kind} />
    </div>
  );
}
