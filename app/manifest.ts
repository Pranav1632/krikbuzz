import type { MetadataRoute } from 'next';

/**
 * PWA web app manifest (served by Next at /manifest.webmanifest).
 * Icons live in public/icons and are generated from app/icon.svg.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Krikbuzz — Live Cricket Scores & News',
    short_name: 'Krikbuzz',
    description:
      'Live cricket scores, real cricket news, and an interactive match centre with over predictions, fan chat, leaderboard and wicket alerts.',
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#ffffff',
    theme_color: '#ffffff',
    categories: ['sports', 'news'],
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
