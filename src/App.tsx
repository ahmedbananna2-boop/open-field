import { useEffect } from 'react';
import { RouterProvider } from 'react-router-dom';
import { configureClient } from './api/client.ts';
import { subscribeEvents } from './api/sse.ts';
import { AuthGate } from './app/AuthGate.tsx';
import { JobTray } from './app/JobTray.tsx';
import { router } from './app/router.tsx';
import { Toaster } from './components/Toaster.tsx';
import { useBootstrap } from './lib/useBootstrap.ts';
import { useStudio } from './store/studio.ts';

export default function App() {
  const authState = useStudio((state) => state.authState);

  useEffect(() => {
    configureClient({
      onUnauthorized: () => {
        useStudio.getState().handleUnauthorized();
      },
    });
  }, []);

  useBootstrap();

  useEffect(() => {
    if (authState !== 'ready') {
      return;
    }
    useStudio.setState({ eventState: 'connecting' });
    const controller = new AbortController();
    void subscribeEvents(
      {
        onEvent: (event) => {
          useStudio.getState().handleServerEvent(event);
        },
        onOpen: () => {
          useStudio.setState((state) => ({
            eventState: 'live',
            resyncVersion: state.resyncVersion + 1,
          }));
          void useStudio.getState().refreshActiveGenerations();
        },
        onReconnecting: () => {
          useStudio.setState({ eventState: 'reconnecting' });
        },
        onAuthError: () => {
          useStudio.getState().handleUnauthorized();
        },
      },
      controller.signal,
    );
    return () => {
      controller.abort();
    };
  }, [authState]);

  return (
    <>
      <AuthGate>
        <RouterProvider router={router} />
        <JobTray />
      </AuthGate>
      <Toaster />
    </>
  );
}
