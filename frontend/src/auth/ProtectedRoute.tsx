import { useAuth } from '@clerk/clerk-react';
import { useEffect, useRef, useState } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { clearActiveSession } from '@/lib/sessionStorage';
import { useAppStore } from '@/store/useAppStore';

interface SessionIdentity {
  initialized: boolean;
  userId: string | null;
}

function useSessionIdentity(isLoaded: boolean, userId: string | null) {
  const identityRef = useRef<SessionIdentity>({ initialized: isLoaded, userId });
  const [readyUserId, setReadyUserId] = useState<string | null>(userId);

  useEffect(() => {
    if (!isLoaded) return;

    const identity = identityRef.current;
    if (!identity.initialized) {
      identity.initialized = true;
      identity.userId = userId;
      setReadyUserId(userId);
      return;
    }
    if (identity.userId === userId) return;

    const shouldClearSession = identity.userId !== null;
    identity.userId = userId;
    if (shouldClearSession) {
      useAppStore.getState().reset();
      clearActiveSession();
    }
    setReadyUserId(userId);
  }, [isLoaded, userId]);

  return readyUserId;
}

export default function ProtectedRoute() {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const location = useLocation();
  const authenticatedUserId = isLoaded && isSignedIn ? userId ?? null : null;
  const readyUserId = useSessionIdentity(isLoaded, authenticatedUserId);

  if (!isLoaded) {
    return (
      <div className="min-h-[100dvh] grid place-items-center bg-canvas">
        <div className="w-7 h-7 rounded-full border-2 border-accent/25 border-t-accent animate-spin" />
      </div>
    );
  }

  if (!isSignedIn) {
    const returnTo = `${location.pathname}${location.search}`;
    return <Navigate to="/sign-in" replace state={{ returnTo }} />;
  }

  if (!authenticatedUserId || readyUserId !== authenticatedUserId) {
    return (
      <div className="min-h-[100dvh] grid place-items-center bg-canvas">
        <div className="w-7 h-7 rounded-full border-2 border-accent/25 border-t-accent animate-spin" />
      </div>
    );
  }

  return <Outlet />;
}
