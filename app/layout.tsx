import type { Metadata } from 'next';
import { Manrope } from 'next/font/google';
import type { ReactNode } from 'react';
import './ticketing.css';

const manrope = Manrope({ subsets: ['latin'], weight: ['500', '600', '700', '800'], variable: '--font-manrope' });

export const metadata: Metadata = {
  title: 'Finser App | Volleyball Championship',
  description: 'Explore daily tickets and season passes for the Volleyball Championship.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en" className={manrope.variable}><body>{children}</body></html>;
}
