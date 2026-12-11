import { lazy, Suspense, useEffect } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useRealtimeSync } from './hooks/useRealtimeSync';
import { applyThemeClass, useAppStore } from './store/useAppStore';
import { AuthScreen } from './components/AuthScreen';
import { AdminLoginChoiceModal } from './components/AdminLoginChoiceModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { MessageAlertBanner } from './components/MessageAlertBanner';
import { MessagingShell } from './components/MessagingShell';
import { OfflineIndicator } from './components/OfflineIndicator';
import { ToastContainer } from './components/ToastContainer';

const AdminDashboard = lazy(() =>
  import('./components/AdminDashboard').then((m) => ({ default: m.AdminDashboard }))
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

function AppShell() {
  const authReady = useAppStore((s) => s.authReady);
  const user = useAppStore((s) => s.user);
  const isAdmin = useAppStore((s) => s.isAdmin);
  const activeMode = useAppStore((s) => s.activeMode);
  const theme = useAppStore((s) => s.theme);

  const { sendTyping } = useRealtimeSync();

  useEffect(() => {
    applyThemeClass(theme);
  }, [theme]);

  if (!authReady) {
    return (
      <div className="flex h-dvh items-center justify-center bg-white dark:bg-[#0B0E14]">
        <Loader2 className="h-6 w-6 animate-spin text-blue-600" />
      </div>
    );
  }

  return (
    <>
      {!user ? (
        <AuthScreen />
      ) : activeMode === 'admin' && isAdmin ? (
        <Suspense
          fallback={
            <div className="flex h-dvh items-center justify-center bg-white dark:bg-[#0B0E14]">
              <Loader2 className="h-6 w-6 animate-spin text-blue-600" />
            </div>
          }
        >
          <AdminDashboard />
        </Suspense>
      ) : (
        <MessagingShell sendTyping={sendTyping} />
      )}

      {user && isAdmin && <AdminLoginChoiceModal />}
      <MessageAlertBanner />
      <OfflineIndicator />
      <ToastContainer />
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AppShell />
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
