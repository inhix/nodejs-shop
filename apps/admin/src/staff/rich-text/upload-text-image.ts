import { shrinkImage } from '../../images/shrink-image';
import { fileProblem, sendFile } from '../../images/upload-file';
import { addTextImage, startTextImageUpload } from './text-image-actions';
import type { TextImageProblem } from './text-image-problem';

/** Makes a chosen photo small enough for a text and stores it (ADR 0015, ADR 0044). */
export async function uploadTextImage(
  chosen: File,
): Promise<{ key: string } | { problem: TextImageProblem }> {
  const refused = fileProblem(chosen);
  if (refused !== null) return { problem: refused };
  const image = await shrinkImage(chosen);
  if (image === null) return { problem: 'not_an_image' };
  try {
    const started = await startTextImageUpload(image.file.type);
    if ('problem' in started) return started;
    if (!(await sendFile(started.upload, image.file))) return { problem: 'not_sent' };
    const { width, height } = image;
    return await addTextImage({ key: started.upload.key, width, height });
  } catch {
    // The admin itself was not reached.
    return { problem: 'unavailable' };
  }
}
