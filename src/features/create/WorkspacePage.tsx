import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../api/client.ts';
import { DEFAULT_SETTINGS, useStudio } from '../../store/studio.ts';
import type {
  AssetView,
  GenerationView,
  InputRole,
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
  const loadModels = useStudio((state) => state.loadModels);
  const toast = useStudio((state) => state.toast);
  const [searchParams, setSearchParams] = useSearchParams();
  const [handoffInput, setHandoffInput] = useState<HandoffInput | null>(null);
  const [handoffState, setHandoffState] = useState<ComposerState | null>(null);
  const [pendingGeneration, setPendingGeneration] = useState<{
    generation: GenerationView;
    characterIds: string[] | null;
  } | null>(null);
  const consumedRef = useRef(false);

  // Deep links into a workspace (Regenerate, Use as input) need model
  // descriptors immediately, not only after visiting Connections/Settings.
  useEffect(() => {
    for (const connection of connections) {
      if (connection.enabled) {
        void loadModels(connection.id);
      }
    }
  }, [connections, loadModels]);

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
          const characterId = response.generation.intent.characterId;
          let characterIds: string[] | null = null;
          if (typeof characterId === 'string' && characterId.length > 0) {
            try {
              const list = await api<{ characters: Array<{ id: string }> }>('/api/characters');
              characterIds = list.characters.map((character) => character.id);
            } catch {
              characterIds = [];
            }
          }
          setPendingGeneration({ generation: response.generation, characterIds });
        } catch {
          toast('That generation could not be loaded.', 'danger');
        } finally {
          setSearchParams({}, { replace: true });
        }
      })();
    }
  }, [searchParams, toast, setSearchParams]);

  // Hydrate once the descriptor for the generation's model has loaded.
  useEffect(() => {
    if (!pendingGeneration) {
      return;
    }
    const { generation, characterIds } = pendingGeneration;
    if (generation.kind !== kind) {
      toast('That generation is not an ' + kind + '.', 'danger');
      setPendingGeneration(null);
      return;
    }
    const target = generation.intent.target;
    const connectionId =
      target.mode === 'pinned' ? target.connectionId : generation.connectionId;
    const modelId = target.mode === 'pinned' ? target.modelId : generation.modelId;
    const records = modelsByConnection[connectionId];
    if (!records) {
      void loadModels(connectionId);
      return;
    }
    const record = records.find((item) => item.modelId === modelId);
    if (!record) {
      toast('That generation could not be loaded.', 'danger');
      setPendingGeneration(null);
      return;
    }
    const hydrated = hydrateComposer(
      generation.intent,
      kind,
      settings ?? DEFAULT_SETTINGS,
      record.descriptor,
      characterIds,
    );
    if (hydrated) {
      setHandoffState(hydrated);
    }
    setPendingGeneration(null);
  }, [pendingGeneration, modelsByConnection, settings, kind, toast, loadModels]);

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
