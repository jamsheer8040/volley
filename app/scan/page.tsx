import type { Metadata } from 'next';
import Scanner from './scanner';
import './scan.css';

export const metadata: Metadata = {
  title: 'Gate scanner | Finser App', robots: { index: false, follow: false },
  // The scanner installs as its own app, so gate staff open it directly.
  manifest: '/scan.webmanifest',
  icons: { icon: '/icons/scan-192.png', apple: '/icons/scan-180.png' },
  appleWebApp: { capable: true, title: 'Finser Scan' },
};
export const dynamic = 'force-dynamic';

export default function ScanPage() {
  return <Scanner />;
}
