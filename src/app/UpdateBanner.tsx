export function UpdateBanner({ onApply, onDismiss }: { onApply: () => void; onDismiss: () => void }) {
  return (
    <div className="update-banner" role="status">
      <p>A new version of Open Field is ready.</p>
      <button type="button" onClick={onApply}>
        Reload now
      </button>
      <button type="button" onClick={onDismiss}>
        Later
      </button>
    </div>
  );
}
