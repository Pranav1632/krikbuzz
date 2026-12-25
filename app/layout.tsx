import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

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
    default: 'Krikbuzz Live — Real-time Cricket Match Centre',
    template: '%s · Krikbuzz Live',
  },
  description:
    'Live cricket scorecard, ball-by-ball feed with AI commentary, over predictions, fan chat, leaderboard and a grounded Ask-the-match assistant.',
  applicationName: 'Krikbuzz Live',
  openGraph: {
    title: 'Krikbuzz Live — Real-time Cricket Match Centre',
    description:
      'Predict the next over, chat with the crowd, and follow every ball live with grounded AI commentary.',
    type: 'website',
    siteName: 'Krikbuzz Live',
  },
  twitter: {
    card: 'summary',
    title: 'Krikbuzz Live',
    description: 'Real-time cricket match centre with predictions, chat and grounded AI.',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#05070d',
  colorScheme: 'dark',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh bg-[#05070d] font-sans text-slate-100 antialiased">{children}</body>
    </html>
  );
}
