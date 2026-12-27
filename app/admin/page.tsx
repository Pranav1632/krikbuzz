import type { Metadata } from 'next';
import { AdminConsole } from '@/components/AdminConsole';
import { SiteFooter } from '@/components/SiteFooter';
import { SiteHeader } from '@/components/SiteHeader';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Operator Controls',
  robots: { index: false, follow: false },
};

export default function AdminPage() {
  return (
    <div className="flex min-h-dvh flex-col bg-paper">
      <SiteHeader />
      <main className="flex-1">
        <AdminConsole />
      </main>
      <SiteFooter />
    </div>
  );
}
