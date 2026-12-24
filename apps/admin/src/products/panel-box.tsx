import type { ReactNode } from 'react';

/** The form opened under a row of a list. */
export function PanelBox({ children }: { children: ReactNode }) {
  return <div className="mt-1 border-l-2 border-foreground pl-4">{children}</div>;
}
