import type { Metadata } from 'next';
import AdminPanel from './admin-panel';
import './admin.css';

export const metadata: Metadata = { title: 'Finser App | Tournament Admin' };
export const dynamic = 'force-dynamic';

export default function AdminPage() {
  const configured = Boolean(process.env.DATABASE_URL && process.env.APP_ORIGIN);
  return <AdminPanel configured={configured} />;
}
