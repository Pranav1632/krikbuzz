import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Plus_Jakarta_Sans, Space_Grotesk } from 'next/font/google';
import { PwaProvider } from '@/components/PwaProvider';
import { CookieConsent } from '@/components/CookieConsent';
import { SupabaseHashCatcher } from '@/components/SupabaseHashCatcher';
import './globals.css';

const sans = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700', '800'],
  variable: '--font-kb-sans',
  display: 'swap',
});

const display = Space_Grotesk({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-kb-display',
  display: 'swap',
});

function resolveMetadataBase(): URL | undefined {
  try {
    return new URL(process.env.PUBLIC_URL || 'http://localhost:3000');
  } catch {
    return undefined;
  }
}

export const metadata: Metadata = {
  metadataBase: resolveMetadataBase(),
  title: {
    default: 'Krikbuzz — Live Cricket Scores, News & Match Centre',
    template: '%s · Krikbuzz',
  },
  description:
    'Live cricket scores, real cricket news, and an interactive match centre with ball-by-ball updates, over predictions, fan chat, leaderboard, innings summaries and a grounded Ask-the-match assistant.',
  applicationName: 'Krikbuzz',
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    title: 'Krikbuzz',
    statusBarStyle: 'default',
  },
  icons: {
    icon: [
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  openGraph: {
    title: 'Krikbuzz — Live Cricket Scores, News & Match Centre',
    description:
      'Follow live scores, read the latest cricket news, and play along with over predictions, fan chat and innings summaries.',
    type: 'website',
    siteName: 'Krikbuzz',
  },
  twitter: {
    card: 'summary',
    title: 'Krikbuzz',
    description: 'Live cricket scores, news and an interactive match centre.',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#ffffff',
  colorScheme: 'light',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${display.variable}`}>
      <body className="min-h-dvh bg-paper font-sans text-[15px] leading-relaxed text-ink antialiased sm:text-[15.5px]">
        <SupabaseHashCatcher />
        <PwaProvider>{children}</PwaProvider>
        <CookieConsent />
      </body>
    </html>
  );
}
