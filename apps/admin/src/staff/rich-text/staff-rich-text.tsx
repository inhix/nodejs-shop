'use client';

import { RichText } from '@shop/ui/rich-text';
import { createContext, useContext } from 'react';

/** Where the shop's photos are served from: only the server knows it (#636). */
const ImagesUrl = createContext('');

export const ImagesUrlProvider = ImagesUrl.Provider;

export function useImagesUrl(): string {
  return useContext(ImagesUrl);
}

/** A category or product text as customers see it. */
export function StaffRichText({ text, heading }: { text: string; heading: 2 | 3 }) {
  return <RichText text={text} heading={heading} imagesUrl={useImagesUrl()} />;
}
