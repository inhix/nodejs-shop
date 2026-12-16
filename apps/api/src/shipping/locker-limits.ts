/** Nova Poshta's locker limits (docs/vendor/nova-poshta/api.md, "To a Nova Poshta locker"). */
export const LOCKER_LIMITS = {
  /** 40 × 60 × 30 cm, compared sorted: a box may be turned. */
  sortedDimensionsCm: [30, 40, 60],
  weightGrams: 20_000,
  /** "Максимальне значення оціночної вартості … — 29 000 грн." */
  declaredValue: 2_900_000,
} as const;
