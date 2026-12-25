'use client';

import { UnexpectedError } from '../../staff/unexpected-error';

/** Inside the staff pages' frame, so the menu stays. */
export default function StaffErrorPage({ retry }: { retry: () => void }) {
  return <UnexpectedError retry={retry} />;
}
