import type { Metadata } from 'next';
import { SiteHeader } from '@/components/SiteHeader';
import './globals.css';

export const metadata: Metadata = {
  title: 'Krikbuzz Live',
  description: 'Live ball-by-ball cricket scores, commentary feed, and scorecard.',
  manifest: '/manifest.webmanifest',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased overflow-x-hidden">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-full focus:bg-emerald-300 focus:px-4 focus:py-2 focus:text-sm focus:font-bold focus:text-emerald-950"
        >
          Skip to main content
        </a>
        <SiteHeader />
        <main id="main-content" className="mx-auto w-full max-w-3xl px-3 py-4 sm:px-5 sm:py-6">
          {children}
        </main>
      </body>
    </html>
  );
}
