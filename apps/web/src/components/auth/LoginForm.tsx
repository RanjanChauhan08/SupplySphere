'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { Field, inputClassName } from '@/components/forms/Field';
import { FormAlert } from '@/components/forms/FormAlert';
import { SubmitButton } from '@/components/forms/SubmitButton';
import { postJson } from '@/lib/api-client';
import { loginSchema, otpSchema } from '@/lib/validation/schemas';

type LoginValues = z.infer<typeof loginSchema>;
type Challenge = { mfaRequired: true; challengeId: string; channel: string; devCode?: string };
type Done = { redirectTo: string };

/** Two-step sign-in: password, then (for operators) a one-time code from the sandbox email channel. */
/** Only same-site relative paths are followed after sign-in (no open redirects). */
export const safeNext = (next: string | null) => (next && /^\/(?!\/)[\w\-/?=&.%]*$/.test(next) ? next : null);

export function LoginForm() {
  const router = useRouter();
  const next = safeNext(useSearchParams().get('next'));
  const [error, setError] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const login = useForm<LoginValues>({ resolver: zodResolver(loginSchema), defaultValues: { email: '', password: '' } });
  const otp = useForm<{ code: string }>({ resolver: zodResolver(otpSchema), defaultValues: { code: '' } });

  async function onLogin(values: LoginValues) {
    setError(null);
    const res = await postJson<Challenge | Done>('/api/auth/login', values);
    if (!res.ok) {
      for (const [field, messages] of Object.entries(res.error.fields ?? {}))
        if (messages?.[0] && (field === 'email' || field === 'password')) login.setError(field, { message: messages[0] });
      setError(res.error.message);
      return;
    }
    if ('mfaRequired' in res.data) {
      setChallenge(res.data);
      return;
    }
    // No router.refresh() here: the new route is rendered fresh with the new cookies anyway, and a
    // refresh racing with the user's first click could cancel that navigation.
    router.replace(next && res.data.redirectTo === '/' ? next : res.data.redirectTo);
  }

  async function onOtp({ code }: { code: string }) {
    setError(null);
    const res = await postJson<Done>('/api/auth/mfa', { challengeId: challenge!.challengeId, code });
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    // No router.refresh() here: the new route is rendered fresh with the new cookies anyway, and a
    // refresh racing with the user's first click could cancel that navigation.
    router.replace(next && res.data.redirectTo === '/' ? next : res.data.redirectTo);
  }

  if (challenge) {
    return (
      <form onSubmit={otp.handleSubmit(onOtp)} noValidate className="space-y-4" aria-label="Verification code">
        <p className="text-sm text-slate-700">We sent a 6-digit code to your email (sandbox). Enter it to finish signing in.</p>
        {challenge.devCode && (
          <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Demo mode: your code is <strong data-testid="dev-code">{challenge.devCode}</strong>
          </p>
        )}
        <FormAlert message={error} />
        <Field id="code" label="Verification code" error={otp.formState.errors.code?.message} required>
          {(p) => (
            <input
              {...p}
              {...otp.register('code')}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              className={inputClassName}
            />
          )}
        </Field>
        <SubmitButton pending={otp.formState.isSubmitting} pendingLabel="Verifying…">
          Verify and sign in
        </SubmitButton>
        <button type="button" onClick={() => setChallenge(null)} className="w-full text-sm text-indigo-700 underline">
          Use a different account
        </button>
      </form>
    );
  }

  return (
    <form onSubmit={login.handleSubmit(onLogin)} noValidate className="space-y-4" aria-label="Sign in">
      <FormAlert message={error} />
      <Field id="email" label="Email" error={login.formState.errors.email?.message} required>
        {(p) => <input {...p} {...login.register('email')} type="email" autoComplete="username" className={inputClassName} />}
      </Field>
      <Field id="password" label="Password" error={login.formState.errors.password?.message} required>
        {(p) => <input {...p} {...login.register('password')} type="password" autoComplete="current-password" className={inputClassName} />}
      </Field>
      <SubmitButton pending={login.formState.isSubmitting} pendingLabel="Signing in…">
        Sign in
      </SubmitButton>
    </form>
  );
}
