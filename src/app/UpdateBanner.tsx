export function UpdateBanner({ onApply, onDismiss }: { onApply: () => void; onDismiss: () => void }) {
  return (
    <div className="update-banner" role="status">
      <p>A new version of Open Field is ready.</p>
      <div className="update-banner__actions">
        <button type="button" className="btn btn--primary btn--sm" onClick={onApply}>
          Reload now
        </button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onDismiss}>
          Later
        </button>
      </div>
    </div>
  );
}
