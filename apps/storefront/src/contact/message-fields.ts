/** The fields of the form on the contacts page (#695). */
export const MESSAGE_FIELDS = ['name', 'email', 'orderNumber', 'message'] as const;

export type MessageField = (typeof MESSAGE_FIELDS)[number];

/** Hidden from people; simple bots fill in every field they find. */
export const TRAP_FIELD = 'website';
