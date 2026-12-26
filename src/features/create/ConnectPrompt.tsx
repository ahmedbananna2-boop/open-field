import { Link } from 'react-router-dom';

interface ConnectPromptProps {
  hasConnections: boolean;
}

export function ConnectPrompt({ hasConnections }: ConnectPromptProps) {
  return (
    <div className="panel connect-prompt">
      <p className="panel__empty">
        {hasConnections
          ? 'No enabled connections yet. Add or enable a model to start making images or videos.'
          : 'Set up a connection or open the onboarding to start making images or videos.'}
      </p>
      {hasConnections ? (
        <Link to="/connections" className="btn btn--secondary btn--sm">
          Open Connections
        </Link>
      ) : (
        <Link to="/" className="btn btn--secondary btn--sm">
          Finish setup on Home
        </Link>
      )}
    </div>
  );
}
