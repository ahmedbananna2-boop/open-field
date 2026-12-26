import { useState, type FormEvent, type ReactNode } from 'react';
import { Eye, EyeOff, Loader2, Lock } from 'lucide-react';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import { useStudio } from '../store/studio.ts';
import { BrandMark } from './BrandMark.tsx';

function authErrorMessage(authError: string | null): string {
  if (authError === 'This server needs a valid access token. Enter it to continue.') {
    return 'That access token was not accepted. Check the token and try again.';
  }
  return authError ?? '';
}

export function AuthGate({ children }: { children: ReactNode }) {
  const authState = useStudio((state) => state.authState);
  const authError = useStudio((state) => state.authError);
  const submitToken = useStudio((state) => state.submitToken);
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  if (authState === 'ready') {
    return <>{children}</>;
  }

  if (authState === 'checking') {
    return (
      <div className="auth-screen auth-screen--checking">
        <div className="auth-checking" role="status" aria-live="polite">
          <BrandMark size={54} />
          <div className="horizon-loader" aria-hidden="true">
            <span className="horizon-loader__sun" />
            <span className="horizon-loader__line" />
          </div>
          <p className="auth-checking__label mono">OPENING THE FIELD</p>
        </div>
      </div>
    );
  }

  const error = localError ?? authErrorMessage(authError);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) {
      return;
    }
    setLocalError(null);
    if (token.trim().length === 0) {
      setLocalError('Enter the access token to continue.');
      return;
    }
    setBusy(true);
    const ok = await submitToken(token);
    setBusy(false);
    if (ok) {
      setToken('');
    }
  }

  return (
    <div className="auth-screen">
      <div className="auth-screen__glow" aria-hidden="true" />
      <form className="auth-card" onSubmit={(event) => void handleSubmit(event)}>
        <div className="auth-card__brand">
          <BrandMark size={46} />
          <span className="brand__wordmark">Open Field</span>
        </div>
        <h1 className="auth-card__title">This Open Field server needs an access token</h1>
        <p className="auth-card__copy">
          Enter the token for this server to unlock the studio in this browser.
        </p>
        <Field
          label="Access token"
          htmlFor="auth-access-token"
          error={error.length > 0 ? error : null}
          hint={
            <>
              Use <code className="inline-code">OPENFIELD_TOKEN</code> or the generated token in the
              server terminal or the data directory&apos;s <code className="inline-code">access-token</code>{' '}
              file. See the README&apos;s security section for details.
            </>
          }
        >
          <div className="auth-token-row">
            <span className="auth-token-field">
              <Lock size={16} className="auth-token-field__icon" aria-hidden="true" />
              <input
                id="auth-access-token"
                className="input auth-token-input"
                type={showToken ? 'text' : 'password'}
                value={token}
                onChange={(event) => setToken(event.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={error.length > 0}
                aria-describedby={
                  error.length > 0
                    ? 'auth-access-token-error'
                    : 'auth-access-token-hint'
                }
                placeholder="Paste your access token"
                autoFocus
              />
            </span>
            <button
              type="button"
              className="icon-button auth-token-toggle"
              aria-label={showToken ? 'Hide access token' : 'Show access token'}
              aria-pressed={showToken}
              onClick={() => setShowToken((value) => !value)}
            >
              {showToken ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
            </button>
          </div>
        </Field>
        <Button type="submit" variant="primary" block disabled={busy} aria-busy={busy}>
          {busy ? (
            <>
              <Loader2 size={17} className="spin" aria-hidden="true" />
              Unlocking…
            </>
          ) : (
            'Unlock'
          )}
        </Button>
        <p className="auth-card__footnote">
          Loopback use on <code className="inline-code">127.0.0.1</code> does not need a token. The
          token stays in this browser and is never logged.
        </p>
      </form>
    </div>
  );
}
