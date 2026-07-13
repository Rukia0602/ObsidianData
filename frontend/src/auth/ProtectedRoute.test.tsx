import { StrictMode, useState, type ReactNode } from 'react';
import { fireEvent, screen, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '@/lib/brand';
import { saveActiveDatasetId } from '@/lib/sessionStorage';
import { useAppStore, type ActionPlan, type FileInfo } from '@/store/useAppStore';
import ProtectedRoute from './ProtectedRoute';

const auth = vi.hoisted(() => ({
  isLoaded: true,
  isSignedIn: false,
  userId: null as string | null,
}));

const sessionMocks = vi.hoisted(() => ({
  clearActiveSession: vi.fn(),
}));

vi.mock('@clerk/clerk-react', () => ({
  useAuth: () => auth,
}));

vi.mock('@/lib/sessionStorage', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/sessionStorage')>();
  return {
    ...actual,
    clearActiveSession: () => {
      sessionMocks.clearActiveSession();
      actual.clearActiveSession();
    },
  };
});

function SignInProbe() {
  const location = useLocation();
  return (
    <div>
      <span>sign-in</span>
      <span data-testid="return-to">{location.state?.returnTo ?? ''}</span>
    </div>
  );
}

function DashboardStateProbe() {
  const { fileInfo, insights, actions } = useAppStore();
  const [layout, setLayout] = useState<string | null>(null);

  return (
    <div>
      <span>protected-dashboard</span>
      <span>{fileInfo?.file_name}</span>
      <span>{insights?.privateMetric}</span>
      <span>{actions[0]?.title}</span>
      <span>{layout}</span>
      <button type="button" onClick={() => setLayout('layout-user-a')}>set layout</button>
    </div>
  );
}

function ProtectedRoutes({ initialEntry, element = <div>protected-dashboard</div> }: {
  initialEntry: string;
  element?: ReactNode;
}) {
  return (
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/sign-in" element={<SignInProbe />} />
        <Route element={<ProtectedRoute />}>
          <Route path="/dashboard" element={element} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

function renderProtectedRoute(initialEntry: string, element?: ReactNode) {
  const result = render(
    <StrictMode>
      <ProtectedRoutes initialEntry={initialEntry} element={element} />
    </StrictMode>,
  );
  return {
    ...result,
    rerenderAuth: () => result.rerender(
      <StrictMode>
        <ProtectedRoutes initialEntry={initialEntry} element={element} />
      </StrictMode>,
    ),
  };
}

const fileInfo: FileInfo = {
  file_id: 'dataset-user-a',
  file_name: 'user-a.csv',
  row_count: 1,
  col_count: 1,
  file_size: 12,
  columns: ['privateMetric'],
};

const action: ActionPlan = {
  id: 'action-user-a',
  category: 'private',
  title: 'action-user-a',
  description: 'private action',
  owner: 'user-a',
  deadline: '2026-07-20',
  measurable_kpi: 'privateMetric',
  priority: 'high',
  steps: [],
  created_at: '2026-07-13T00:00:00Z',
  status: 'pending',
  progress: 0,
  revision: 1,
};

describe('ProtectedRoute', () => {
  beforeEach(() => {
    auth.isLoaded = true;
    auth.isSignedIn = false;
    auth.userId = null;
    sessionStorage.clear();
    useAppStore.getState().reset();
    sessionMocks.clearActiveSession.mockReset();
  });

  it('redirects an unauthenticated deep link and preserves its return path', () => {
    renderProtectedRoute('/dashboard?tab=actions');

    expect(screen.getByText('sign-in')).toBeTruthy();
    expect(screen.getByTestId('return-to').textContent).toBe('/dashboard?tab=actions');
    expect(screen.queryByText('protected-dashboard')).toBeNull();
  });

  it('allows an authenticated user through', () => {
    auth.isSignedIn = true;
    auth.userId = 'user-a';

    renderProtectedRoute('/dashboard');

    expect(screen.getByText('protected-dashboard')).toBeTruthy();
    expect(screen.queryByText('sign-in')).toBeNull();
    expect(sessionMocks.clearActiveSession).not.toHaveBeenCalled();
  });

  it('establishes the first loaded user without clearing its active dataset', async () => {
    auth.isLoaded = false;
    auth.isSignedIn = false;
    saveActiveDatasetId(fileInfo.file_id);
    useAppStore.setState({ fileInfo });

    const result = renderProtectedRoute('/dashboard', <DashboardStateProbe />);
    expect(screen.queryByText('protected-dashboard')).toBeNull();

    auth.isLoaded = true;
    auth.isSignedIn = true;
    auth.userId = 'user-a';
    result.rerenderAuth();

    expect(await screen.findByText('user-a.csv')).toBeTruthy();
    expect(useAppStore.getState().fileInfo).toEqual(fileInfo);
    expect(sessionStorage.getItem(STORAGE_KEYS.activeDataset)).toBe(fileInfo.file_id);
    expect(sessionMocks.clearActiveSession).not.toHaveBeenCalled();
  });

  it('clears dashboard state and the active session when Clerk switches users in place', async () => {
    auth.isSignedIn = true;
    auth.userId = 'user-a';
    useAppStore.setState({
      fileInfo,
      insights: { privateMetric: 'insight-user-a' },
      actions: [action],
    });
    saveActiveDatasetId(fileInfo.file_id);
    sessionStorage.setItem(STORAGE_KEYS.activeSession, 'legacy-user-a-session');

    const result = renderProtectedRoute('/dashboard', <DashboardStateProbe />);
    fireEvent.click(screen.getByRole('button', { name: 'set layout' }));
    expect(screen.getByText('user-a.csv')).toBeTruthy();
    expect(screen.getByText('layout-user-a')).toBeTruthy();

    auth.userId = 'user-b';
    result.rerenderAuth();

    await waitFor(() => expect(screen.getByText('protected-dashboard')).toBeTruthy());
    expect(screen.queryByText('user-a.csv')).toBeNull();
    expect(screen.queryByText('insight-user-a')).toBeNull();
    expect(screen.queryByText('action-user-a')).toBeNull();
    expect(screen.queryByText('layout-user-a')).toBeNull();
    expect(useAppStore.getState().fileInfo).toBeNull();
    expect(useAppStore.getState().insights).toBeNull();
    expect(useAppStore.getState().actions).toEqual([]);
    expect(sessionStorage.getItem(STORAGE_KEYS.activeDataset)).toBeNull();
    expect(sessionStorage.getItem(STORAGE_KEYS.activeSession)).toBeNull();
    expect(sessionMocks.clearActiveSession).toHaveBeenCalledTimes(1);
  });
});
