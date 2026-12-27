import type { PictureFormat } from '../../../shop-files/picture-size';
import { shopPictures } from '../../../shop-files/shop-files';

const CONTENT_TYPES: Record<PictureFormat, string> = {
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
};

/** The shop's logo, tab icon and picture for shared links (#666), from memory. */
export async function GET(
  request: Request,
  { params }: RouteContext<'/shop-files/[file]'>,
): Promise<Response> {
  const { file } = await params;
  const { pathname, searchParams } = new URL(request.url);
  const picture = Object.values(shopPictures()).find(({ path }) => path.startsWith(`${pathname}?`));
  if (picture === undefined || !file.endsWith(`.${picture.format}`)) {
    return new Response(null, { status: 404 });
  }
  // An old version's address answers with the new picture: links shared earlier keep their preview.
  const current = searchParams.get('v') === picture.version;
  return new Response(new Uint8Array(picture.content), {
    headers: {
      'content-type': CONTENT_TYPES[picture.format],
      'cache-control': current ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
    },
  });
}
