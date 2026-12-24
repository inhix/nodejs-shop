/** Nova Poshta's error codes staff can be told about in words (docs/vendor/nova-poshta/api.md). */
export const KNOWN_CARRIER_ERRORS = [
  '20000201110',
  '20000201111',
  '20000300434',
  '20000200032',
  '20000100533',
  '20000100527',
  '20000101698',
  '20000401501',
] as const;

export type KnownCarrierError = (typeof KNOWN_CARRIER_ERRORS)[number];

export const isKnownCarrierError = (code: string): code is KnownCarrierError =>
  KNOWN_CARRIER_ERRORS.some((known) => known === code);
