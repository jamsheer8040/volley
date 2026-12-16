import type { Metadata, Viewport } from 'next';
import Scanner from './scanner';
import './scan.css';

export const metadata: Metadata = { title: 'Gate scanner | Finser App', robots: { index: false, follow: false } };
export const viewport: Viewport = { themeColor: '#3d1263' };
export const dynamic = 'force-dynamic';

export default function ScanPage() {
  return <Scanner />;
}
