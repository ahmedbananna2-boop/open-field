import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { useStudio, type ToastTone } from '../store/studio.ts';

function ToastIcon({ tone }: { tone: ToastTone }) {
  switch (tone) {
    case 'success':
      return <CheckCircle2 size={18} aria-hidden="true" />;
    case 'danger':
      return <AlertCircle size={18} aria-hidden="true" />;
    case 'warning':
      return <AlertTriangle size={18} aria-hidden="true" />;
    default:
      return <Info size={18} aria-hidden="true" />;
  }
}

export function Toaster() {
  const toasts = useStudio((state) => state.toasts);
  const dismissToast = useStudio((state) => state.dismissToast);
  return (
    <div className="toaster" aria-live="polite" aria-atomic="false">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`toast toast--${toast.tone}`}
          role={toast.tone === 'danger' ? 'alert' : 'status'}
        >
          <span className="toast__icon">
            <ToastIcon tone={toast.tone} />
          </span>
          <p className="toast__message">{toast.message}</p>
          <button
            type="button"
            className="icon-button toast__dismiss"
            aria-label="Dismiss notification"
            onClick={() => dismissToast(toast.id)}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
