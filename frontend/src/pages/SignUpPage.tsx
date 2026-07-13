import { SignUp } from '@clerk/clerk-react';
import { CLERK_APPEARANCE } from '@/auth/clerkAppearance';
import { BRAND_NAME } from '@/lib/brand';

export default function SignUpPage() {
  return (
    <main className="min-h-[100dvh] grid place-items-center bg-canvas px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-7 text-center">
          <h1 className="font-display text-3xl font-semibold text-primary">{BRAND_NAME}</h1>
          <p className="mt-2 font-body text-sm text-tertiary">接受邀请并创建你的工作区账号</p>
        </div>
        <div className="flex justify-center">
          <SignUp
            routing="path"
            path="/sign-up"
            signInUrl="/sign-in"
            fallbackRedirectUrl="/"
            appearance={CLERK_APPEARANCE}
          />
        </div>
      </div>
    </main>
  );
}
