import type { Metadata } from 'next';
import { Fraunces, DM_Sans, JetBrains_Mono } from 'next/font/google';
import { AuthBootstrap } from '@/components/AuthBootstrap';
import './globals.css';

const fraunces = Fraunces({
  subsets: ['latin'],
  weight: ['600', '700'],
  style: ['normal', 'italic'],
  variable: '--font-fraunces',
  display: 'swap',
});

const dmSans = DM_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  style: ['normal', 'italic'],
  variable: '--font-dm-sans',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['500', '700'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'ReelGuide — Videos are great. Guides are better.',
  description:
    'Transform narrated cooking, programming, and general tutorial videos into structured editorial cookbooks, technical guides, and step-by-step field guides.',
  openGraph: {
    title: 'ReelGuide — Videos are great. Guides are better.',
    description:
      'Transform narrated cooking, programming, and general tutorial videos into structured editorial cookbooks, technical guides, and step-by-step field guides.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'ReelGuide — Videos are great. Guides are better.',
    description:
      'Transform narrated cooking, programming, and general tutorial videos into structured editorial cookbooks, technical guides, and step-by-step field guides.',
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${fraunces.variable} ${dmSans.variable} ${jetbrainsMono.variable}`}
    >
      <body
        suppressHydrationWarning
        className="bg-light-surface text-light-on-surface font-body min-h-screen flex flex-col antialiased"
      >
        <AuthBootstrap />
        {children}
      </body>
    </html>
  );
}
