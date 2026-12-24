/** A phone number that dials on a phone. */
export function PhoneLink({ phone }: { phone: string }) {
  return (
    <a
      href={`tel:${phone}`}
      className="whitespace-nowrap text-muted-foreground tabular-nums underline underline-offset-4 hover:text-foreground"
    >
      {phone}
    </a>
  );
}
