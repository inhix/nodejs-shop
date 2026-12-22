import { JetBrains_Mono, Literata, Onest } from 'next/font/google';

/*
 * Design E1's fonts (ADR 0030). next/font downloads them at build time and serves them from this
 * app's own domain, so the page makes no requests to Google and `font-src 'self'` holds. All three
 * are variable fonts: one file per subset covers every weight. `@shop/ui/styles.css` maps the
 * variables to Tailwind's font-sans, font-heading and font-mono. `apps/storefront/src/site/fonts.ts` is the same: next/font
 * only works in an app's own code, not in a shared package.
 */
const onest = Onest({ subsets: ['cyrillic', 'latin'], variable: '--font-onest' });
const literata = Literata({ subsets: ['cyrillic', 'latin'], variable: '--font-literata' });
// Small labels and specs only: not worth preloading.
const jetBrainsMono = JetBrains_Mono({
  subsets: ['cyrillic', 'latin'],
  variable: '--font-jetbrains-mono',
  preload: false,
});

/** The class names that set the three font variables; put them on `<html>`. */
export const fontVariables = `${onest.variable} ${literata.variable} ${jetBrainsMono.variable}`;
