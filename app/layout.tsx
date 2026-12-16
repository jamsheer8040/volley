import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './ticketing.css';

export const metadata: Metadata = {
  title: 'VOLLEY. | Volleyball Championship',
  description: 'Explore daily tickets and season passes for the Volleyball Championship.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
