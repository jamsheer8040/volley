import type { Metadata, Viewport } from 'next';
import { Manrope } from 'next/font/google';
import type { ReactNode } from 'react';
import ServiceWorker from './service-worker';
import './ticketing.css';

const manrope = Manrope({ subsets: ['latin'], weight: ['500', '600', '700', '800'], variable: '--font-manrope' });

export const metadata: Metadata = {
  title: 'Finser App | Volleyball Championship',
  description: 'Explore daily tickets and season passes for the Volleyball Championship.',
  manifest: '/app.webmanifest',
  icons: { icon: '/icons/app-192.png', apple: '/icons/app-180.png' },
  appleWebApp: { capable: true, title: 'Finser App' },
};
export const viewport: Viewport = { themeColor: '#3d1263' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en" className={manrope.variable}><body>{children}<ServiceWorker /></body></html>;
}
