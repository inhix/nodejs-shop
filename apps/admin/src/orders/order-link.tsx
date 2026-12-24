import type { AdminOrderSummary } from '@shop/contracts';
import Link from 'next/link';

/** An order's number, leading to its page. */
export function OrderLink({ order }: { order: Pick<AdminOrderSummary, 'id' | 'number'> }) {
  return (
    <Link
      href={`/orders/${order.id}`}
      className="font-semibold text-primary underline-offset-4 hover:underline"
    >
      №{order.number}
    </Link>
  );
}
