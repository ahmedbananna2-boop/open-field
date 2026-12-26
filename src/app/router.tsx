import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter, Navigate } from 'react-router-dom';
import { PageSkeleton } from '../components/Skeleton.tsx';
import { Shell } from './Shell.tsx';

const HomePage = lazy(() => import('./HomePage.tsx'));
const ConnectionsPage = lazy(() => import('../features/connections/ConnectionsPage.tsx'));
const ConnectionDetailPage = lazy(() => import('../features/connections/ConnectionDetailPage.tsx'));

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
        path: '*',
        element: <Navigate to="/" replace />,
      },
    ],
  },
]);
