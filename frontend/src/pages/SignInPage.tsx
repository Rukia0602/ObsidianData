import { SignIn } from '@clerk/clerk-react';
import { CLERK_APPEARANCE } from '@/auth/clerkAppearance';
import { BRAND_NAME } from '@/lib/brand';
import { useLocation } from 'react-router-dom';

interface SignInLocationState {
  returnTo?: string;
}

export default function SignInPage() {
  const location = useLocation();
  const requestedPath = (location.state as SignInLocationState | null)?.returnTo;
  const returnTo = requestedPath?.startsWith('/') && !requestedPath.startsWith('//')
    ? requestedPath
    : '/';

  return (
    <main className="min-h-[100dvh] grid place-items-center bg-canvas px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-7 text-center">
          <h1 className="font-display text-3xl font-semibold text-primary">{BRAND_NAME}</h1>
          <p className="mt-2 font-body text-sm text-tertiary">登录以访问你的数据洞察工作区</p>
        </div>
        <div className="flex justify-center">
          <SignIn
            routing="path"
            path="/sign-in"
            signUpUrl="/sign-up"
            fallbackRedirectUrl={returnTo}
            appearance={CLERK_APPEARANCE}
          />
        </div>
      </div>
    </main>
  );
}
