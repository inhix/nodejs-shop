/**
 * The keyboard of a combobox, as the WAI-ARIA combobox pattern describes it: arrows move through
 * the suggestions (wrapping), Enter picks the active one, Escape closes the list. Used by the
 * delivery picker's city search (#326) and the header's search (#351). Pure, so it is tested without a
 * browser.
 */
export interface ComboboxState {
  readonly open: boolean;
  /** Index of the highlighted suggestion; -1 for none. */
  readonly active: number;
}

export type ComboboxAction =
  | { readonly kind: 'move'; readonly state: ComboboxState }
  | { readonly kind: 'pick'; readonly index: number }
  | { readonly kind: 'none' };

export function comboboxKey(key: string, state: ComboboxState, count: number): ComboboxAction {
  if (count === 0) return { kind: 'none' };
  switch (key) {
    case 'ArrowDown':
      return {
        kind: 'move',
        state: { open: true, active: state.open ? (state.active + 1) % count : 0 },
      };
    case 'ArrowUp':
      return {
        kind: 'move',
        state: {
          open: true,
          active: state.open && state.active > 0 ? state.active - 1 : count - 1,
        },
      };
    case 'Enter':
      return state.open && state.active >= 0
        ? { kind: 'pick', index: state.active }
        : { kind: 'none' };
    case 'Escape':
      return state.open ? { kind: 'move', state: { open: false, active: -1 } } : { kind: 'none' };
    default:
      return { kind: 'none' };
  }
}
