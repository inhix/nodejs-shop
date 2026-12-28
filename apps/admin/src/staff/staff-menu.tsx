'use client';

import type { Role } from '@shop/contracts';
import { Button, Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from '@shop/ui';
import { Menu } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import type { ReactNode } from 'react';

import { StaffNav } from './staff-nav';

interface StaffMenuProps {
  role: Role;
  /** Who is signed in. */
  account: ReactNode;
  /** The button that changes the admin's language. */
  language: ReactNode;
  signOut: ReactNode;
}

/**
 * The menu below 768 px, a full-screen panel like the shop's: the sections, then the account. A
 * navigation closes it: the links do, and it is keyed by the path for the browser's own buttons.
 */
export function StaffMenu(props: StaffMenuProps) {
  return <MenuDialog key={usePathname()} {...props} />;
}

function MenuDialog({ role, account, language, signOut }: StaffMenuProps) {
  const t = useTranslations('Shell');
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" className="px-2 md:hidden">
          <Menu aria-hidden="true" className="size-5" />
          <span className="sr-only">{t('menu')}</span>
        </Button>
      </DialogTrigger>
      <DialogContent
        closeLabel={t('closeMenu')}
        aria-describedby={undefined}
        className="top-0 left-0 flex h-dvh max-w-none translate-x-0 translate-y-0 flex-col gap-4 overflow-y-auto rounded-none p-4 text-base ring-0 sm:max-w-none"
      >
        <DialogTitle className="text-xl font-semibold">{t('menu')}</DialogTitle>
        <StaffNav
          role={role}
          onChoose={() => {
            setOpen(false);
          }}
        />
        <div className="mt-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t pt-4">
          <p className="w-full wrap-anywhere">{account}</p>
          <DialogClose asChild>
            <Link href="/security" className="py-2.5 underline underline-offset-4">
              {t('security')}
            </Link>
          </DialogClose>
          {language}
          {signOut}
        </div>
      </DialogContent>
    </Dialog>
  );
}
