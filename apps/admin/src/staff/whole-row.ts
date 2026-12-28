/**
 * Makes a list's whole row open its page (#449), with one real link per row: the link's own
 * `::after` covers the row. Everything else in the row that can be pressed sits above it.
 */
export const WHOLE_ROW = {
  /**
   * On the row or card. The transform changes nothing to see: Safari does not let `relative` alone
   * hold a table row's links in, and every click would open the last row.
   */
  row: 'relative [transform:translate(0)] hover:bg-muted',
  /** On its link. */
  link: 'after:absolute after:inset-0',
  /** On other links and buttons in it. The padding is room for a finger; it moves nothing. */
  above: 'relative z-10 max-md:py-2.5',
} as const;
