import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { ClerkProviderWithRouter } from './routing/ClerkProviderWithRouter';

// Clerk is replaced with a controllable fake: tests never contact Clerk.
const clerk = vi.hoisted(() => ({
  isLoaded: true,
  isSignedIn: false,
  sessionId: 'first-session',
  getToken: async (): Promise<string | null> => 'session-token',
  provider: vi.fn(({ children }: { children: ReactNode }) => children),
}));

vi.mock('@clerk/react', () => ({
  ClerkProvider: clerk.provider,
  Show: ({ when, children }: { when: 'signed-in' | 'signed-out'; children: ReactNode }) =>
    clerk.isLoaded && (when === 'signed-in') === clerk.isSignedIn ? children : null,
  SignInButton: ({ children }: { children: ReactNode }) => children,
  UserButton: () => <button type="button">Open account menu</button>,
  useAuth: () => ({
    isLoaded: clerk.isLoaded,
    isSignedIn: clerk.isLoaded ? clerk.isSignedIn : undefined,
    getToken: clerk.getToken,
    sessionId: clerk.isSignedIn ? clerk.sessionId : null,
  }),
}));

function CurrentLocation() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

const savedTarget = {
  id: 'target-1',
  name: 'My coffee shop',
  platform: 'google_maps',
  sourceUrl: 'https://maps.google.com/?cid=123',
  createdAt: '2026-01-01T00:00:00.000Z',
};

function renderAt(path: string, hasSavedAnalysis = false) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const pathname = new URL(String(input)).pathname;
    let data: unknown = { authenticated: true };
    if (pathname.endsWith('/analysis-targets') || pathname.endsWith('/analysis-targets/recent')) {
      data = hasSavedAnalysis ? [savedTarget] : [];
    } else if (pathname.endsWith('/quick-questions')) {
      data = {
        questions: [],
        isSetUp: false,
        suggestions: [
          'What do reviewers like most?',
          'What do reviewers complain about most?',
          'How has sentiment changed recently?',
        ],
      };
    } else if (pathname.endsWith('/analysis-targets/target-1')) {
      data = savedTarget;
    } else if (pathname.endsWith('/analysis-targets/target-1/ingestion-runs/latest')) {
      data = null;
    } else if (pathname.endsWith('/analysis-targets/target-1/reviews/dataset')) {
      data = {
        target: { id: 'target-1', name: 'My coffee shop', platform: 'google_maps' },
        reviews: [],
        page: 1,
        pageSize: 20,
        totalCount: 0,
        totalPages: 0,
        filters: {},
        unfilteredCount: 0,
      };
    } else if (pathname.endsWith('/analysis-targets/target-1/reviews/summary')) {
      data = {
        target: { id: 'target-1', name: 'My coffee shop', platform: 'google_maps' },
        reviewCount: 3,
        averageRating: 4,
      };
    }
    return new Response(JSON.stringify({ data }), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <App apiBaseUrl="http://localhost:3000" />
      <CurrentLocation />
    </MemoryRouter>,
  );
  return { ...view, fetchMock };
}

const location = () => screen.getByTestId('location').textContent;

afterEach(() => {
  vi.unstubAllGlobals();
  clerk.isLoaded = true;
  clerk.isSignedIn = false;
  clerk.sessionId = 'first-session';
});

describe('protected pages', () => {
  it('reopens from the saved list and reloads the same URL after an authenticated session changes', async () => {
    clerk.isSignedIn = true;
    const view = renderAt('/', true);
    const main = screen.getByRole('main');
    fireEvent.click(await within(main).findByRole('link', { name: savedTarget.name }));
    expect(await within(main).findByText('4.0 out of 5')).toBeInTheDocument();
    expect(location()).toBe('/analysis-targets/target-1');
    expect(within(main).getByRole('link', { name: savedTarget.sourceUrl })).toBeInTheDocument();
    expect(within(main).getByRole('region', { name: 'Review ingestion' })).toHaveTextContent(
      'No ingestion attempt yet',
    );
    view.fetchMock.mockClear();
    clerk.sessionId = 'returning-session';
    view.rerender(
      <MemoryRouter>
        <App apiBaseUrl="http://localhost:3000" />
        <CurrentLocation />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('heading', { name: savedTarget.name })).not.toBeInTheDocument();
    expect(await screen.findByText('4.0 out of 5')).toBeInTheDocument();
    expect(view.fetchMock).toHaveBeenCalledWith(
      new URL('http://localhost:3000/api/analysis-targets/target-1/reviews/summary'),
      expect.objectContaining({ method: 'GET' }),
    );
  });
  it('redirects a signed-out user to sign in, remembering where they were going', () => {
    const { fetchMock } = renderAt('/analysis-targets');

    expect(location()).toBe('/?returnTo=%2Fanalysis-targets');
    expect(screen.queryByRole('heading', { name: 'Saved analyses' })).not.toBeInTheDocument();
    expect(screen.getByText('Sign in to continue to that page.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Create Target/ })).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows nothing protected while the session is still being checked', () => {
    clerk.isLoaded = false;
    const { fetchMock } = renderAt('/analysis-targets');

    expect(screen.getByRole('status')).toHaveTextContent('Checking your sign-in…');
    expect(screen.queryByRole('heading', { name: 'Saved analyses' })).not.toBeInTheDocument();
    expect(location()).toBe('/analysis-targets');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows a protected page to a signed-in user and calls the API with their token', async () => {
    clerk.isSignedIn = true;
    const { fetchMock } = renderAt('/analysis-targets');

    expect(screen.getByRole('heading', { name: 'Saved analyses' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Create Target/ })).toHaveAttribute(
      'href',
      '/analysis-targets/new',
    );
    expect(await screen.findByText('You haven’t created any targets yet.')).toBeInTheDocument();
    expect(await screen.findByText('Your targets will appear here.')).toBeInTheDocument();
    const [, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer session-token');
  });

  it('protects direct navigation to one target workspace', async () => {
    const signedOut = renderAt('/analysis-targets/target-1');

    expect(location()).toBe('/?returnTo=%2Fanalysis-targets%2Ftarget-1');
    expect(signedOut.fetchMock).not.toHaveBeenCalled();

    signedOut.unmount();
    clerk.isSignedIn = true;
    const signedIn = renderAt('/analysis-targets/target-1');

    expect(await screen.findByRole('heading', { name: 'My coffee shop' })).toBeInTheDocument();
    expect(await screen.findByText('4.0 out of 5')).toBeInTheDocument();
    expect(signedIn.fetchMock).toHaveBeenCalledWith(
      new URL('http://localhost:3000/api/analysis-targets/target-1'),
      expect.any(Object),
    );
  });

  it('places the secondary view-all action before create target in the signed-in sidebar', () => {
    clerk.isSignedIn = true;
    renderAt('/analysis-targets');

    const viewAll = screen.getByRole('link', { name: 'Saved analyses' });
    const create = screen.getByRole('link', { name: /Create Target/ });
    expect(viewAll.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(viewAll).toHaveClass('button-secondary');
  });

  it('shows the create-target form to a signed-in user', () => {
    clerk.isSignedIn = true;
    renderAt('/analysis-targets/new');

    expect(screen.getByRole('heading', { name: 'Create an analysis target' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Create Target/ })).toBeInTheDocument();
  });

  it('opens Quick Questions from the signed-in header', async () => {
    clerk.isSignedIn = true;
    renderAt('/');

    fireEvent.click(screen.getByRole('link', { name: 'Quick Questions' }));

    expect(await screen.findByRole('heading', { name: 'Quick Questions' })).toBeInTheDocument();
    expect(location()).toBe('/quick-questions');
    expect(screen.getByText('Not set up yet')).toBeInTheDocument();
  });

  it('removes protected content and redirects as soon as the user signs out', async () => {
    clerk.isSignedIn = true;
    const { rerender } = renderAt('/analysis-targets');
    await screen.findByText('You haven’t created any targets yet.');

    clerk.isSignedIn = false;
    rerender(
      <MemoryRouter initialEntries={['/analysis-targets']}>
        <App apiBaseUrl="http://localhost:3000" />
        <CurrentLocation />
      </MemoryRouter>,
    );

    expect(screen.queryByRole('heading', { name: 'Saved analyses' })).not.toBeInTheDocument();
    expect(location()).toBe('/?returnTo=%2Fanalysis-targets');
  });
});

describe('home page', () => {
  it('offers ReviewLens sign-in in the header and home page to a signed-out user', () => {
    renderAt('/');

    for (const area of ['banner', 'main']) {
      expect(
        within(screen.getByRole(area)).getByRole('button', { name: 'Sign in to ReviewLens' }),
      ).toBeInTheDocument();
    }
    expect(location()).toBe('/');
  });

  it('returns a signed-in user to the page they originally requested', () => {
    clerk.isSignedIn = true;
    renderAt('/?returnTo=%2Fanalysis-targets');

    expect(location()).toBe('/analysis-targets');
    expect(screen.getByRole('button', { name: 'Open account menu' })).toBeInTheDocument();
  });

  it('never redirects a signed-in user to another site', () => {
    clerk.isSignedIn = true;
    renderAt('/?returnTo=https%3A%2F%2Fevil.example%2Fphish');

    expect(location()).toBe('/analysis-targets');
  });
});

describe('sign-in appearance', () => {
  it.each([
    ['pk_test_example', 'reviewlens-sign-in-dev-footer'],
    ['pk_live_example', undefined],
  ])(
    'brands the sign-in dialog and scopes the attribution override for %s',
    (publishableKey, footer) => {
      render(
        <MemoryRouter>
          <ClerkProviderWithRouter publishableKey={publishableKey}>
            ReviewLens
          </ClerkProviderWithRouter>
        </MemoryRouter>,
      );

      expect(clerk.provider.mock.lastCall?.[0]).toEqual(
        expect.objectContaining({
          appearance: {
            signIn: expect.objectContaining({
              elements: { footer, header: 'reviewlens-sign-in-header' },
            }),
          },
        }),
      );
    },
  );
});

describe('errors', () => {
  it('shows the Roblox references on a missing page and lets the user return home', () => {
    const { fetchMock } = renderAt('/no-such-page');

    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByText(/Oof!.*\bobby\b/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: 'Go to ReviewLens home' }));

    expect(location()).toBe('/');
    expect(screen.queryByText(/\bobby\b/)).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('explains in plain language when the API rejects the session', async () => {
    clerk.isSignedIn = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'azp mismatch' } }),
            { status: 401 },
          ),
      ),
    );
    render(
      <MemoryRouter initialEntries={['/analysis-targets']}>
        <App apiBaseUrl="http://localhost:3000" />
      </MemoryRouter>,
    );

    const alerts = await screen.findAllByRole('alert');
    expect(alerts).toHaveLength(2);
    for (const alert of alerts) {
      expect(alert).toHaveTextContent('Your session has ended. Sign in again to continue.');
      expect(alert).not.toHaveTextContent('azp');
    }
  });
});
