'use client';

import { useEffect } from 'react';
import { X } from 'lucide-react';

interface TermsModalProps {
  open: boolean;
  onClose: () => void;
}

export function TermsModal({ open, onClose }: TermsModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-light-primary/50"
      role="dialog"
      aria-modal="true"
      aria-labelledby="terms-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-light-surface border border-light-primary rounded-lg overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4 px-6 py-4 bg-light-surface-butter border-b border-light-primary">
          <h3
            id="terms-modal-title"
            className="font-headline text-xl font-semibold text-light-on-surface-butter"
          >
            Terms &amp; Privacy
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close terms dialog"
            className="p-1.5 rounded-sm text-light-on-surface-butter hover:bg-light-surface border border-transparent hover:border-light-primary transition-colors duration-150"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="px-6 py-5 flex flex-col gap-4 max-h-[65vh] overflow-y-auto font-body text-sm leading-relaxed text-light-on-surface-variant">
          <div className="flex flex-col gap-1">
            <h4 className="font-label text-sm font-semibold text-light-on-surface">
              01. Your Guide Archive
            </h4>
            <p>
              Guides you generate from cooking, coding, or general tutorial
              walkthroughs remain yours. You decide whether each guide stays
              private in your studio or is shared to the open library.
            </p>
          </div>
          <div className="h-px bg-light-outline-variant" />
          <div className="flex flex-col gap-1">
            <h4 className="font-label text-sm font-semibold text-light-on-surface">
              02. Source Attribution
            </h4>
            <p>
              When publishing a structured guide publicly, ReelGuide preserves
              timestamps and credit back to the original narrated video source.
            </p>
          </div>
          <div className="h-px bg-light-outline-variant" />
          <div className="flex flex-col gap-1">
            <h4 className="font-label text-sm font-semibold text-light-on-surface">
              03. Account Security &amp; Data
            </h4>
            <p>
              Account credentials will be handled exclusively by your connected
              authentication provider. No passwords are stored in browser
              storage or sent without secure encryption.
            </p>
          </div>
        </div>

        <div className="px-6 py-4 border-t border-light-outline-variant bg-light-surface-container-low flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-sm bg-light-primary text-light-on-primary border border-light-primary hover:bg-light-accent-burgundy font-label text-sm font-semibold transition-colors duration-150"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
