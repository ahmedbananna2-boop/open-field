import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter, Navigate } from 'react-router-dom';
import { PageSkeleton } from '../components/Skeleton.tsx';
import { Shell } from './Shell.tsx';

const HomePage = lazy(() => import('./HomePage.tsx'));
const ConnectionsPage = lazy(() => import('../features/connections/ConnectionsPage.tsx'));
const ConnectionDetailPage = lazy(() => import('../features/connections/ConnectionDetailPage.tsx'));
const ImagePage = lazy(() => import('../features/create/ImagePage.tsx'));
const VideoPage = lazy(() => import('../features/create/VideoPage.tsx'));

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
        path: '*',
        element: <Navigate to="/" replace />,
      },
    ],
  },
]);
