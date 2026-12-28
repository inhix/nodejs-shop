import { startTexts } from '../../../legal/start-texts';

// From the settings and the shop's own files, which the build does not have.
export const dynamic = 'force-dynamic';

/** The API's question what the shop's pages say before anybody edits them (`START_TEXTS_PATH`). */
export async function GET(): Promise<Response> {
  return Response.json(await startTexts());
}
