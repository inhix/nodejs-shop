import type { Locale, LocalizedText } from '@shop/contracts';
import { Badge } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { TRANSLATIONS } from '../staff/languages';

/** "Без перекладу: RU" (#775): where customers read the Ukrainian name. */
export function MissingNames({
  name,
  languages,
}: {
  name: LocalizedText;
  /** The languages that matter here. */
  languages: readonly Locale[];
}) {
  const t = useTranslations('Products');
  const missing = TRANSLATIONS.filter(
    (language) => languages.includes(language) && name[language] === undefined,
  );
  if (missing.length === 0) return null;
  return (
    <Badge variant="outline">
      {t('untranslated', { languages: missing.join(', ').toUpperCase() })}
    </Badge>
  );
}
