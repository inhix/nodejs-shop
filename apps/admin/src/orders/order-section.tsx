import type { ReactNode } from 'react';

interface OrderSectionProps {
  /** Unique on the page: the heading's ID, which names the section. */
  id: string;
  title: string;
  children: ReactNode;
}

/** One titled part of the order page. */
export function OrderSection({ id, title, children }: OrderSectionProps) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2 text-sm">
      <h2 id={id} className="text-lg font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}
