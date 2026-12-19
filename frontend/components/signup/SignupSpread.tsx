'use client';

import { motion } from 'motion/react';
import type { ComponentProps } from 'react';
import { SignupVisual } from './SignupVisual';
import { SignupForm } from './SignupForm';

interface SignupSpreadProps {
  onSubmitSignup: ComponentProps<typeof SignupForm>['onSubmitSignup'];
  onConfirmSignup: ComponentProps<typeof SignupForm>['onConfirmSignup'];
  onResendCode: ComponentProps<typeof SignupForm>['onResendCode'];
}

export function SignupSpread(props: SignupSpreadProps) {
  return (
    <main className="flex-1 flex items-center justify-center px-gutter-md md:px-page-margin py-gutter-xl">
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
        className="w-full max-w-[1080px] bg-light-surface border border-light-primary rounded-lg overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch"
      >
        <SignupVisual />
        <SignupForm {...props} />
      </motion.div>
    </main>
  );
}
