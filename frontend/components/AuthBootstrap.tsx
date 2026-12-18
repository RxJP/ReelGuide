'use client';

import { useEffect } from 'react';
import { initializeAuth } from '@/lib/auth';

/** Restores the local/Cognito session once when the app mounts. */
export function AuthBootstrap() {
  useEffect(() => {
    void initializeAuth();
  }, []);
  return null;
}
