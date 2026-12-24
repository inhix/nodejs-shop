import { useFormatter } from 'next-intl';

/** Writes a moment as staff read it, in Kyiv time: "24.12.2026, 08:34". */
export function useOrderTime(): (at: string) => string {
  const format = useFormatter();
  return (at) =>
    format.dateTime(new Date(at), {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
}
