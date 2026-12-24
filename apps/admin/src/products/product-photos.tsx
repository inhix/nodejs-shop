import type { AdminProduct } from '@shop/contracts';
import { useTranslations } from 'next-intl';

import { SmallImage } from '../images/small-image';

/** The photos in the order customers see them (#454). Changing them comes with 6c-2 (#323). */
export function ProductPhotos({ images }: { images: AdminProduct['images'] }) {
  const t = useTranslations('Product');
  return (
    <section aria-labelledby="product-photos" className="flex flex-col gap-2 text-sm">
      <h2 id="product-photos" className="text-lg font-semibold">
        {t('photos')}
      </h2>
      {images.length === 0 ? (
        <p className="text-muted-foreground">{t('noPhotos')}</p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {images.map(({ id, url }) => (
            <li key={id}>
              <SmallImage src={url} className="size-24" />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
