'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  Info,
  Loader2,
} from 'lucide-react';
import { TermsModal } from './TermsModal';

interface SignupValues {
  fullName: string;
  email: string;
  password: string;
  confirmPassword: string;
  acceptedTerms: boolean;
}

interface SignupFormProps {
  onSubmitSignup: (values: {
    fullName: string;
    email: string;
    password: string;
    acceptedTerms: boolean;
  }) => Promise<{ requiresConfirmation: boolean }>;
  onConfirmSignup: (email: string, code: string, password: string) => Promise<void>;
  onResendCode: (email: string) => Promise<void>;
}

type Errors = Partial<Record<keyof SignupValues, string>>;
type Banner = { kind: 'info' | 'error' | 'success'; message: string };

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function validate(values: SignupValues): Errors {
  const errors: Errors = {};
  const name = values.fullName.trim();
  const email = values.email.trim();

  if (name.length < 2) errors.fullName = 'Enter your full name.';
  if (!emailPattern.test(email)) errors.email = 'Enter a valid email address.';
  if (values.password.length < 8) {
    errors.password = 'Use at least 8 characters.';
  } else if (
    !/[a-z]/.test(values.password) ||
    !/[A-Z]/.test(values.password) ||
    !/\d/.test(values.password)
  ) {
    errors.password = 'Include an uppercase letter, a lowercase letter, and a number.';
  }
  if (values.confirmPassword !== values.password) {
    errors.confirmPassword = 'Passwords do not match.';
  }
  if (!values.acceptedTerms) errors.acceptedTerms = 'Accept the terms to continue.';
  return errors;
}

export function SignupForm({
  onSubmitSignup,
  onConfirmSignup,
  onResendCode,
}: SignupFormProps) {
  const [values, setValues] = useState<SignupValues>({
    fullName: '',
    email: '',
    password: '',
    confirmPassword: '',
    acceptedTerms: false,
  });
  const [errors, setErrors] = useState<Errors>({});
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [confirmationCode, setConfirmationCode] = useState('');
  const [needsConfirmation, setNeedsConfirmation] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [termsOpen, setTermsOpen] = useState(false);

  const update = <K extends keyof SignupValues>(key: K, value: SignupValues[K]) => {
    const next = { ...values, [key]: value };
    setValues(next);
    setBanner(null);
    setErrors((current) => ({ ...current, [key]: validate(next)[key] }));
  };

  const handleSignup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextErrors = validate(values);
    setErrors(nextErrors);
    setBanner(null);
    if (Object.keys(nextErrors).length) return;

    setSubmitting(true);
    try {
      const result = await onSubmitSignup({
        fullName: values.fullName.trim(),
        email: values.email.trim(),
        password: values.password,
        acceptedTerms: values.acceptedTerms,
      });
      if (result.requiresConfirmation) {
        setNeedsConfirmation(true);
        setBanner({
          kind: 'info',
          message: `We sent a confirmation code to ${values.email.trim()}. Enter it below to finish creating your account.`,
        });
      } else {
        setBanner({ kind: 'success', message: 'Your account is ready.' });
      }
    } catch (error) {
      setBanner({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Unable to create your account. Please try again.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmation = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!confirmationCode.trim()) {
      setBanner({ kind: 'error', message: 'Enter the confirmation code from your email.' });
      return;
    }
    setSubmitting(true);
    setBanner(null);
    try {
      await onConfirmSignup(values.email.trim(), confirmationCode.trim(), values.password);
      setBanner({ kind: 'success', message: 'Email confirmed. Taking you to your guides…' });
    } catch (error) {
      setBanner({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Could not confirm your account. Check the code and try again.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendCode = async () => {
    setResending(true);
    setBanner(null);
    try {
      await onResendCode(values.email.trim());
      setBanner({ kind: 'info', message: `A new confirmation code was sent to ${values.email.trim()}.` });
    } catch (error) {
      setBanner({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Could not resend the code. Please try again.',
      });
    } finally {
      setResending(false);
    }
  };

  const inputClass =
    'w-full px-3.5 py-2.5 rounded-sm bg-light-surface-container-low text-light-on-surface border border-light-outline-variant focus:border-light-primary focus:outline-none focus-visible:outline-2 focus-visible:outline-light-primary font-body text-[15px] placeholder:text-light-on-surface-variant/75 transition-colors duration-150';
  const fieldLabelClass = 'font-label text-sm font-semibold text-light-on-surface';

  return (
    <section
      aria-labelledby="signup-heading"
      className="order-1 lg:order-2 lg:col-span-7 bg-light-surface p-gutter-xl md:p-12 flex flex-col justify-center gap-gutter-lg"
    >
      <div className="flex flex-col gap-gutter-xs">
        <span className="font-label text-xs uppercase tracking-wider text-light-accent-burgundy">
          Join ReelGuide
        </span>
        <h2 id="signup-heading" className="font-headline text-3xl leading-tight text-light-on-surface text-balance">
          {needsConfirmation ? 'Check your email' : 'Create your account'}
        </h2>
        <p className="font-body text-[15px] leading-6 text-light-on-surface-variant">
          {needsConfirmation
            ? `Enter the code sent to ${values.email.trim()} to verify your email.`
            : 'Save timestamped recipes, code breakdowns, and your own uploaded videos.'}
        </p>
      </div>

      <div className="flex items-center gap-gutter-md" aria-hidden="true">
        <div className="flex-1 h-px bg-light-outline-variant" />
        <span className="font-mono text-xs text-light-on-surface-variant uppercase whitespace-nowrap">
          {needsConfirmation ? 'Email verification' : 'Sign up with email'}
        </span>
        <div className="flex-1 h-px bg-light-outline-variant" />
      </div>

      <AnimatePresence mode="wait">
        {banner && (
          <motion.div
            key={`${banner.kind}-${banner.message}`}
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            role={banner.kind === 'error' ? 'alert' : 'status'}
            className={`rounded-sm border p-3.5 flex items-start gap-2.5 text-sm leading-5 ${
              banner.kind === 'error'
                ? 'bg-light-error-container border-light-error text-light-on-error-container'
                : banner.kind === 'success'
                  ? 'bg-light-success-container border-light-success text-light-on-success-container'
                  : 'bg-light-surface-butter/70 border-light-primary text-light-on-surface'
            }`}
          >
            {banner.kind === 'error' ? (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            ) : banner.kind === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <Info className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <p>{banner.message}</p>
          </motion.div>
        )}
      </AnimatePresence>

      {needsConfirmation ? (
        <form onSubmit={handleConfirmation} className="flex flex-col gap-gutter-md">
          <div className="flex flex-col gap-gutter-xs">
            <label htmlFor="confirmation-code" className={fieldLabelClass}>Email confirmation code</label>
            <input
              id="confirmation-code"
              name="confirmation_code"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={confirmationCode}
              onChange={(event) => setConfirmationCode(event.target.value)}
              disabled={submitting}
              required
              className={inputClass}
              placeholder="Enter the code from your email"
            />
          </div>
          <button
            type="submit"
            disabled={submitting || !confirmationCode.trim()}
            className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-6 py-3 rounded-sm bg-light-accent-orange text-light-on-accent-orange border border-light-primary hover:bg-light-surface-butter hover:text-light-on-surface-butter font-label text-sm font-semibold disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : null}
            Confirm email <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={handleResendCode}
            disabled={resending || submitting}
            className="self-center font-label text-sm font-semibold text-light-accent-burgundy underline underline-offset-4 disabled:opacity-60"
          >
            {resending ? 'Sending…' : 'Resend confirmation code'}
          </button>
        </form>
      ) : (
        <form onSubmit={handleSignup} noValidate className="flex flex-col gap-gutter-md">
          <div className="flex flex-col gap-gutter-xs">
            <label htmlFor="full-name" className={fieldLabelClass}>Full name</label>
            <input
              id="full-name"
              name="full_name"
              autoComplete="name"
              value={values.fullName}
              onChange={(event) => update('fullName', event.target.value)}
              disabled={submitting}
              aria-invalid={Boolean(errors.fullName)}
              className={`${inputClass} ${errors.fullName ? 'border-light-error' : ''}`}
              placeholder="Maya Lin"
            />
            {errors.fullName ? <FieldError message={errors.fullName} /> : null}
          </div>

          <div className="flex flex-col gap-gutter-xs">
            <label htmlFor="signup-email" className={fieldLabelClass}>Email address</label>
            <input
              id="signup-email"
              name="email"
              type="email"
              autoComplete="email"
              value={values.email}
              onChange={(event) => update('email', event.target.value)}
              disabled={submitting}
              aria-invalid={Boolean(errors.email)}
              className={`${inputClass} ${errors.email ? 'border-light-error' : ''}`}
              placeholder="you@example.com"
            />
            {errors.email ? <FieldError message={errors.email} /> : null}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
            <PasswordField
              id="signup-password"
              label="Password"
              value={values.password}
              visible={showPassword}
              disabled={submitting}
              error={errors.password}
              hint="At least 8 characters, with upper- and lowercase letters and a number."
              onChange={(value) => update('password', value)}
              onToggle={() => setShowPassword((shown) => !shown)}
            />
            <PasswordField
              id="signup-confirm-password"
              label="Confirm password"
              value={values.confirmPassword}
              visible={showConfirmPassword}
              disabled={submitting}
              error={errors.confirmPassword}
              onChange={(value) => update('confirmPassword', value)}
              onToggle={() => setShowConfirmPassword((shown) => !shown)}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="flex items-start gap-2.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={values.acceptedTerms}
                onChange={(event) => update('acceptedTerms', event.target.checked)}
                disabled={submitting}
                aria-invalid={Boolean(errors.acceptedTerms)}
                className="mt-1 h-4 w-4 accent-[#29251F] shrink-0"
              />
              <span className="font-body text-sm leading-5 text-light-on-surface-variant">
                I agree to the{' '}
                <button
                  type="button"
                  onClick={() => setTermsOpen(true)}
                  className="font-semibold text-light-accent-burgundy underline underline-offset-4"
                >
                  Terms &amp; Privacy Notice
                </button>{' '}
                for storing and sharing my ReelGuide archive.
              </span>
            </label>
            {errors.acceptedTerms ? <FieldError message={errors.acceptedTerms} /> : null}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="mt-1 w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-6 py-3 rounded-sm bg-light-accent-orange text-light-on-accent-orange border border-light-primary hover:bg-light-surface-butter hover:text-light-on-surface-butter font-label text-sm font-semibold disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : null}
            Create account <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </button>
        </form>
      )}

      <div className="pt-gutter-sm border-t border-light-outline-variant flex items-center justify-between gap-gutter-sm">
        <span className="font-body text-sm text-light-on-surface-variant">Already have an account?</span>
        <Link href="/signin" className="font-label text-sm font-semibold text-light-accent-burgundy hover:text-light-on-surface underline underline-offset-4 whitespace-nowrap">
          Sign in
        </Link>
      </div>
      <TermsModal open={termsOpen} onClose={() => setTermsOpen(false)} />
    </section>
  );
}

function FieldError({ message }: { message: string }) {
  return (
    <p role="alert" className="inline-flex items-center gap-1.5 text-[13px] font-medium text-light-error">
      <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>{message}</span>
    </p>
  );
}

function PasswordField({
  id,
  label,
  value,
  visible,
  disabled,
  error,
  hint,
  onChange,
  onToggle,
}: {
  id: string;
  label: string;
  value: string;
  visible: boolean;
  disabled: boolean;
  error?: string;
  hint?: string;
  onChange: (value: string) => void;
  onToggle: () => void;
}) {
  return (
    <div className="flex flex-col gap-gutter-xs">
      <label htmlFor={id} className="font-label text-sm font-semibold text-light-on-surface">{label}</label>
      <div className="relative">
        <input
          id={id}
          name={id}
          type={visible ? 'text' : 'password'}
          autoComplete="new-password"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          aria-invalid={Boolean(error)}
          className={`w-full px-3.5 py-2.5 pr-11 rounded-sm bg-light-surface-container-low text-light-on-surface border border-light-outline-variant focus:border-light-primary focus:outline-none font-body text-[15px] ${error ? 'border-light-error' : ''}`}
          placeholder={label === 'Password' ? 'Create a password' : 'Repeat password'}
        />
        <button
          type="button"
          onClick={onToggle}
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          aria-pressed={visible}
          className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-sm text-light-on-surface-variant hover:text-light-on-surface"
        >
          {visible ? <EyeOff className="w-4 h-4" aria-hidden="true" /> : <Eye className="w-4 h-4" aria-hidden="true" />}
        </button>
      </div>
      {error ? <FieldError message={error} /> : hint ? <p className="text-xs leading-4 text-light-on-surface-variant">{hint}</p> : null}
    </div>
  );
}
