import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter, Navigate } from 'react-router-dom';
import { PageSkeleton } from '../components/Skeleton.tsx';
import { Shell } from './Shell.tsx';

const HomePage = lazy(() => import('./HomePage.tsx'));
const ImagePage = lazy(() => import('../features/create/ImagePage.tsx'));
const VideoPage = lazy(() => import('../features/create/VideoPage.tsx'));
const LibraryPage = lazy(() => import('../features/library/LibraryPage.tsx'));
const CharactersPage = lazy(() => import('../features/characters/CharactersPage.tsx'));
const AssetDetailPage = lazy(() => import('../features/library/AssetDetailPage.tsx'));
const ActivityPage = lazy(() => import('../features/activity/ActivityPage.tsx'));
const ConnectionsPage = lazy(() => import('../features/connections/ConnectionsPage.tsx'));
const ConnectionDetailPage = lazy(() => import('../features/connections/ConnectionDetailPage.tsx'));
const SettingsPage = lazy(() => import('../features/settings/SettingsPage.tsx'));
const AboutPage = lazy(() => import('../features/settings/AboutPage.tsx'));

function SuspendedPage({ children }: { children: ReactNode }) {
  return <Suspense fallback={<PageSkeleton />}>{children}</Suspense>;
}

export const router = createBrowserRouter([
  {
    path: '/',
    element: <Shell />,
    children: [
      {
        index: true,
        element: (
          <SuspendedPage>
            <HomePage />
          </SuspendedPage>
        ),
      },
      {
        path: '/image',
        element: (
          <SuspendedPage>
            <ImagePage />
          </SuspendedPage>
        ),
      },
      {
        path: '/video',
        element: (
          <SuspendedPage>
            <VideoPage />
          </SuspendedPage>
        ),
      },
      {
        path: '/library',
        element: (
          <SuspendedPage>
            <LibraryPage />
          </SuspendedPage>
        ),
      },
      {
        path: '/library/:assetId',
        element: (
          <SuspendedPage>
            <AssetDetailPage />
          </SuspendedPage>
        ),
      },
      {
        path: '/characters',
        element: (
          <SuspendedPage>
            <CharactersPage />
          </SuspendedPage>
        ),
      },
      {
        path: '/activity',
        element: (
          <SuspendedPage>
            <ActivityPage />
          </SuspendedPage>
        ),
      },
      {
        path: '/connections',
        element: (
          <SuspendedPage>
            <ConnectionsPage />
          </SuspendedPage>
        ),
      },
      {
        path: '/connections/:id',
        element: (
          <SuspendedPage>
            <ConnectionDetailPage />
          </SuspendedPage>
        ),
      },
      {
        path: '/settings',
        element: (
          <SuspendedPage>
            <SettingsPage />
          </SuspendedPage>
        ),
      },
      {
        path: '/settings/about',
        element: (
          <SuspendedPage>
            <AboutPage />
          </SuspendedPage>
        ),
      },
      {
        path: '*',
        element: <Navigate to="/" replace />,
      },
    ],
  },
]);
