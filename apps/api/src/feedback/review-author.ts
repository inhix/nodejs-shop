/** Who sends a review, and what they proved. Never mixed up with what they only typed. */
export type ReviewAuthor =
  | {
      readonly kind: 'account';
      readonly userId: string;
      readonly email: string;
      /** Whether the account's address is confirmed, so its guest orders are theirs too. */
      readonly emailVerified: boolean;
    }
  /** Holds the sealed order of the order page or the email. */
  | { readonly kind: 'order'; readonly email: string }
  /** Typed an address anybody could type. */
  | { readonly kind: 'typed'; readonly email: string };

/**
 * One person, for "one review per product per person" (ADR 0059). A confirmed account and a guest
 * order with its address are one person. An address nobody confirmed stays apart from both:
 * whoever types it can neither replace the owner's review nor find out that there is one.
 */
export function authorKeyOf(author: ReviewAuthor): string {
  switch (author.kind) {
    case 'account':
      return author.emailVerified ? `proven:${author.email}` : `account:${author.userId}`;
    case 'order':
      return `proven:${author.email}`;
    case 'typed':
      return `typed:${author.email}`;
  }
}
