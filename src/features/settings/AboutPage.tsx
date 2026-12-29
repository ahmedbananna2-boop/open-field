import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { ChangelogRelease } from '../../../shared/changelog.ts';
import { api } from '../../api/client.ts';
import { ErrorState } from '../../components/ErrorState.tsx';
import { Skeleton } from '../../components/Skeleton.tsx';
import { useResource } from '../../lib/useResource.ts';
import { useStudio } from '../../store/studio.ts';

interface ChangelogResponse {
  releases: ChangelogRelease[];
}

export default function AboutPage() {
  const meta = useStudio((state) => state.meta);
  const resource = useResource(
    (signal) => api<ChangelogResponse>('/api/changelog', { signal }),
    [],
  );

  return (
    <div className="page about-page">
      <div className="asset-detail__crumb">
        <Link to="/settings" className="text-link">
          <ArrowLeft size={15} aria-hidden="true" />
          Settings
        </Link>
      </div>

      <header className="page-header">
        <div>
          <p className="eyebrow mono">WHAT&apos;S NEW &amp; ABOUT</p>
          <h1 className="page-title">Open Field</h1>
          <p className="page-subtitle">
            Local-first studio for images and video with your own models.
          </p>
        </div>
      </header>

      <div className="settings-stack">
        <section className="panel">
          <h2 className="section-title">What&apos;s New</h2>
          {resource.loading ? (
            <Skeleton className="skeleton__card" />
          ) : resource.error ? (
            <ErrorState
              compact
              title="Could not load changelog"
              error={resource.error}
              onRetry={resource.reload}
            />
          ) : (
            <div className="changelog-list">
              {(resource.data?.releases ?? []).map((release) => (
                <article key={release.version} className="changelog-entry">
                  <header className="changelog-entry__header">
                    <h3 className="changelog-entry__title">{release.title}</h3>
                    <span className="mono changelog-entry__meta">
                      v{release.version} · {release.date}
                    </span>
                  </header>
                  <ul className="changelog-entry__items">
                    {release.items.map((item, index) => (
                      <li key={index}>{item}</li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          )}
        </section>

        <section className="panel">
          <h2 className="section-title">About</h2>
          <dl className="meta-list">
            <div>
              <dt>Version</dt>
              <dd className="mono">{meta ? meta.version : '0.2.0'}</dd>
            </div>
            <div>
              <dt>License</dt>
              <dd>MIT</dd>
            </div>
          </dl>
          <p className="about-copy">
            Open Field is an independent project and is not affiliated with Higgsfield.
          </p>
          <p className="about-copy">
            Privacy: Open Field collects no telemetry or analytics. Requests go only to the
            connections you configure and media URLs those providers return. API keys stay in
            your local SQLite database with 0600 file permissions. Loopback binding is the
            default, with bearer token authentication required for network binding.
          </p>
        </section>
      </div>
    </div>
  );
}
