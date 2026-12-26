import { IMAGE_CONTENT_TYPES, MAX_IMAGE_BYTES, withoutImageMetadata } from '@shop/contracts';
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
 * The same photo without where it was taken and the other hidden data (#601): customers can
 * download the file. `null` when it is damaged or not the type its name says.
 */
export async function withoutHiddenData(file: File): Promise<File | null> {
  const type = imageType(file);
  if (type === undefined) return null;
  try {
    const clean = withoutImageMetadata(new Uint8Array(await file.arrayBuffer()), type);
    return clean === undefined ? null : new File([clean], file.name, { type });
  } catch {
    // Moved or deleted since it was chosen.
    return null;
  }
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
