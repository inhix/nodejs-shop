import { Alert, AlertDescription } from '@shop/ui';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';

import { getConfig } from '../../config';
import { requireStaff } from '../../staff/current-staff';
import { ImagesUrlProvider } from '../../staff/rich-text/staff-rich-text';
import { StaffShell } from '../../staff/staff-shell';

/** Every page but `/login` and `/no-access`: a staff session only (#324). */
export default async function StaffLayout({ children }: { children: ReactNode }) {
  const user = await requireStaff();
  if (user === null) {
    const t = await getTranslations('Shell');
    return (
      <main className="mx-auto max-w-xl px-4 py-16">
        <Alert variant="destructive">
          <AlertDescription>{t('unavailable')}</AlertDescription>
        </Alert>
      </main>
    );
  }
  return (
    <ImagesUrlProvider value={getConfig().ASSETS_BASE_URL}>
      <StaffShell user={user}>{children}</StaffShell>
    </ImagesUrlProvider>
  );
}
