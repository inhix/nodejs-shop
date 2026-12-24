import { cn } from '@shop/ui';
import Link from 'next/link';

interface ListTabsProps {
  label: string;
  tabs: readonly { readonly href: string; readonly text: string; readonly current: boolean }[];
}

/** The views of a list page, as links: each has its own address. */
export function ListTabs({ label, tabs }: ListTabsProps) {
  return (
    <nav aria-label={label}>
      <ul className="flex flex-wrap gap-x-4 border-b">
        {tabs.map(({ href, text, current }) => (
          <li key={href}>
            <Link
              href={href}
              aria-current={current ? 'page' : undefined}
              className={cn(
                '-mb-px block border-b-2 border-transparent py-2 text-sm hover:text-primary',
                current && 'border-primary font-semibold',
              )}
            >
              {text}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
