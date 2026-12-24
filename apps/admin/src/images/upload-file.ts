import { IMAGE_CONTENT_TYPES, MAX_IMAGE_BYTES } from '@shop/contracts';
import type { ImageContentType, ImageUpload } from '@shop/contracts';

export type FileProblem = 'wrong_type' | 'too_large' | 'empty';

/** Why storage would refuse a file, said before it is sent; `null` when it is fine. */
export function fileProblem(file: Pick<File, 'type' | 'size'>): FileProblem | null {
  if (file.size === 0) return 'empty';
  if (imageType(file) === undefined) return 'wrong_type';
  return file.size > MAX_IMAGE_BYTES ? 'too_large' : null;
}

export function imageType(file: Pick<File, 'type'>): ImageContentType | undefined {
  return IMAGE_CONTENT_TYPES.find((type) => type === file.type);
}

/**
 * Sends a file from the browser straight to storage with the API's form (ADR 0015): every field
 * first, the file last. `false` when storage refused it or could not be reached.
 */
export async function sendFile(upload: ImageUpload, file: File): Promise<boolean> {
  const form = new FormData();
  for (const [name, value] of Object.entries(upload.fields)) form.append(name, value);
  form.append('file', file);
  try {
    return (await fetch(upload.url, { method: 'POST', body: form })).ok;
  } catch {
    return false;
  }
}
