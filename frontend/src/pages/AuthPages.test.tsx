import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SignInPage from './SignInPage';
import SignUpPage from './SignUpPage';

const clerk = vi.hoisted(() => ({
  signIn: vi.fn(),
  signUp: vi.fn(),
}));

vi.mock('@clerk/clerk-react', () => ({
  SignIn: (props: unknown) => {
    clerk.signIn(props);
    return <div data-testid="sign-in-widget" />;
  },
  SignUp: (props: unknown) => {
    clerk.signUp(props);
    return <div data-testid="sign-up-widget" />;
  },
}));

describe('Clerk auth pages', () => {
  beforeEach(() => {
    clerk.signIn.mockReset();
    clerk.signUp.mockReset();
  });

  it('links sign-in to the invitation sign-up route', () => {
    render(
      <MemoryRouter>
        <SignInPage />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('sign-in-widget')).toBeTruthy();
    expect(clerk.signIn).toHaveBeenCalledWith(expect.objectContaining({
      routing: 'path',
      path: '/sign-in',
      signUpUrl: '/sign-up',
    }));
  });

  it('accepts invitation tickets on the sign-up route', () => {
    render(<SignUpPage />);

    expect(screen.getByTestId('sign-up-widget')).toBeTruthy();
    expect(clerk.signUp).toHaveBeenCalledWith(expect.objectContaining({
      routing: 'path',
      path: '/sign-up',
      signInUrl: '/sign-in',
      fallbackRedirectUrl: '/',
    }));
  });
});
