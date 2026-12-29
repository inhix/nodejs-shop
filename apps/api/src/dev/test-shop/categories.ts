import { t } from './words.js';
import type { Texts } from './words.js';

export interface TestCategory {
  readonly slug: string;
  /** The slug of the one above it. */
  readonly parent?: string;
  /** How often a product goes here; categories with others below them have none of their own. */
  readonly weight?: number;
  readonly name: Texts;
  readonly about: Texts;
  readonly tip: Texts;
  readonly seo: Texts;
}

export const CATEGORIES: readonly TestCategory[] = [
  {
    slug: 'tkanyny',
    name: t('Тканини', 'Fabrics', 'Ткани'),
    about: t(
      'Тканини на метр для одягу, дому й рукоділля. Відрізаємо від пів метра, з точністю до 10 см.',
      'Fabric by the metre for clothes, the home and crafts. We cut from half a metre, to the nearest 10 cm.',
      'Ткани на метр для одежды, дома и рукоделия. Отрезаем от полуметра, с точностью до 10 см.',
    ),
    tip: t(
      'Не впевнені у кольорі чи щільності? Замовте зразок 10 × 10 см і подивіться на тканину вдома.',
      'Not sure about the colour or the weight? Order a 10 × 10 cm sample and see the fabric at home.',
      'Не уверены в цвете или плотности? Закажите образец 10 × 10 см и посмотрите на ткань дома.',
    ),
    seo: t(
      'Бавовна, льон, віскоза, трикотаж, шовк і вовна на метр. Відріз від 0,5 м, зразки тканин, доставка по Україні.',
      'Cotton, linen, viscose, jersey, silk and wool by the metre. Cuts from 0.5 m, samples, delivery across Ukraine.',
      'Хлопок, лён, вискоза, трикотаж, шёлк и шерсть на метр. Отрез от 0,5 м, образцы тканей, доставка по Украине.',
    ),
  },
  {
    slug: 'bavovna',
    parent: 'tkanyny',
    weight: 18,
    name: t('Бавовна', 'Cotton', 'Хлопок'),
    about: t(
      'Натуральна бавовна дихає, вбирає вологу й легко переться. Тут є і тонкий батист, і тепла фланель.',
      'Natural cotton breathes, absorbs moisture and washes easily. You will find everything here from thin batiste to warm flannel.',
      'Натуральный хлопок дышит, впитывает влагу и легко стирается. Здесь есть и тонкий батист, и тёплая фланель.',
    ),
    tip: t(
      'Для літнього одягу беріть до 120 г/м², для постільної білизни — від 120 до 150 г/м².',
      'Take up to 120 g/m² for summer clothes and 120 to 150 g/m² for bed linen.',
      'Для летней одежды берите до 120 г/м², для постельного белья — от 120 до 150 г/м².',
    ),
    seo: t(
      'Ситець, поплін, сатин, батист, бязь, фланель і муслін на метр. Однотонні та з малюнком, відріз від 0,5 м.',
      'Calico, poplin, sateen, batiste, flannel and muslin by the metre. Plain and patterned, cuts from 0.5 m.',
      'Ситец, поплин, сатин, батист, бязь, фланель и муслин на метр. Однотонные и с рисунком, отрез от 0,5 м.',
    ),
  },
  {
    slug: 'lion',
    parent: 'tkanyny',
    weight: 7,
    name: t('Льон', 'Linen', 'Лён'),
    about: t(
      'Льон міцний і прохолодний, а з роками стає лише м’якшим. З нього шиють одяг, скатертини, штори й постіль.',
      'Linen is strong and cool, and only gets softer over the years. It is used for clothes, tablecloths, curtains and bedding.',
      'Лён прочный и прохладный, а с годами становится только мягче. Из него шьют одежду, скатерти, шторы и постель.',
    ),
    tip: t(
      'Непом’якшений льон перед кроєм виперіть: він може сісти на 5–7%.',
      'Wash linen that is not softened before cutting: it can shrink by 5–7%.',
      'Неумягчённый лён перед раскроем постирайте: он может сесть на 5–7%.',
    ),
    seo: t(
      'Костюмний і пом’якшений льон на метр для одягу й дому. Натуральні кольори, ширина до 260 см.',
      'Suiting and softened linen by the metre for clothes and the home. Natural colours, up to 260 cm wide.',
      'Костюмный и умягчённый лён на метр для одежды и дома. Натуральные цвета, ширина до 260 см.',
    ),
  },
  {
    slug: 'viskoza',
    parent: 'tkanyny',
    weight: 7,
    name: t('Віскоза', 'Viscose', 'Вискоза'),
    about: t(
      'Віскоза м’яка, як шовк, і прохолодна, як льон. Вона гарно спадає, тому сукні з неї мають плавний силует.',
      'Viscose is soft like silk and cool like linen. It drapes well and gives dresses a flowing shape.',
      'Вискоза мягкая, как шёлк, и прохладная, как лён. Она красиво ниспадает, поэтому платья из неё имеют плавный силуэт.',
    ),
    tip: t(
      'Шийте тонкою голкою № 70 і не тягніть тканину, поки вона волога.',
      'Sew with a thin No. 70 needle and do not pull the fabric while it is damp.',
      'Шейте тонкой иглой № 70 и не тяните ткань, пока она влажная.',
    ),
    seo: t(
      'Штапель і віскозний креп на метр для суконь, блуз і піжам. Однотонні та квіткові, відріз від 0,5 м.',
      'Viscose challis and crêpe by the metre for dresses, blouses and pyjamas. Plain and floral, cuts from 0.5 m.',
      'Штапель и вискозный креп на метр для платьев, блуз и пижам. Однотонные и цветочные, отрез от 0,5 м.',
    ),
  },
  {
    slug: 'trykotazh',
    parent: 'tkanyny',
    weight: 9,
    name: t('Трикотаж', 'Jersey', 'Трикотаж'),
    about: t(
      'Трикотаж тягнеться й не сковує рухів. З нього шиють футболки, худі, дитячий і спортивний одяг.',
      'Jersey stretches and moves with you. It is made into T-shirts, hoodies, children’s clothes and sportswear.',
      'Трикотаж тянется и не сковывает движений. Из него шьют футболки, худи, детскую и спортивную одежду.',
    ),
    tip: t(
      'Потрібні голка з округлим вістрям і еластичний шов, інакше нитка порветься.',
      'You need a ballpoint needle and a stretch stitch, or the thread will snap.',
      'Нужны игла с закруглённым остриём и эластичный шов, иначе нитка порвётся.',
    ),
    seo: t(
      'Кулір, футер із начосом і рібана на метр. Трикотаж для футболок, худі й дитячого одягу.',
      'Single jersey, brushed fleece and rib by the metre. Knits for T-shirts, hoodies and children’s clothes.',
      'Кулирка, футер с начёсом и рибана на метр. Трикотаж для футболок, худи и детской одежды.',
    ),
  },
  {
    slug: 'shovk',
    parent: 'tkanyny',
    weight: 5,
    name: t('Шовк і шифон', 'Silk and chiffon', 'Шёлк и шифон'),
    about: t(
      'Легкі тканини для особливих речей: натуральний шовк із м’яким блиском і повітряний шифон.',
      'Light fabrics for special things: natural silk with a soft shine and airy chiffon.',
      'Лёгкие ткани для особенных вещей: натуральный шёлк с мягким блеском и воздушный шифон.',
    ),
    tip: t(
      'Ковзкі тканини кроїти легше, якщо приколоти їх до тонкого паперу.',
      'Slippery fabrics are easier to cut when pinned to thin paper.',
      'Скользкие ткани кроить легче, если приколоть их к тонкой бумаге.',
    ),
    seo: t(
      'Натуральний шовковий атлас і шифон на метр для вечірніх суконь, хусток і накидок. Є зразки.',
      'Natural silk satin and chiffon by the metre for evening dresses, scarves and cover-ups. Samples available.',
      'Натуральный шёлковый атлас и шифон на метр для вечерних платьев, платков и накидок. Есть образцы.',
    ),
  },
  {
    slug: 'vovna',
    parent: 'tkanyny',
    weight: 5,
    name: t('Вовна', 'Wool', 'Шерсть'),
    about: t(
      'Вовна гріє, але дозволяє шкірі дихати. Щільна підходить для пальт, тонша — для костюмів і спідниць.',
      'Wool keeps you warm and still lets the skin breathe. The dense ones suit coats, the thinner ones suits and skirts.',
      'Шерсть греет, но позволяет коже дышать. Плотная подходит для пальто, более тонкая — для костюмов и юбок.',
    ),
    tip: t(
      'Перед кроєм пропарте тканину праскою: так готова річ не сяде після хімчистки.',
      'Steam the fabric before cutting, so that the finished garment does not shrink at the dry cleaner’s.',
      'Перед раскроем пропарьте ткань утюгом: так готовая вещь не сядет после химчистки.',
    ),
    seo: t(
      'Пальтова й костюмна вовна на метр: однотонна, у клітинку та смужку. Щільність від 230 до 480 г/м².',
      'Wool coating and suiting by the metre: plain, checked and striped. From 230 to 480 g/m².',
      'Пальтовая и костюмная шерсть на метр: однотонная, в клетку и полоску. Плотность от 230 до 480 г/м².',
    ),
  },
  {
    slug: 'dzhyns',
    parent: 'tkanyny',
    weight: 5,
    name: t('Джинс і вельвет', 'Denim and corduroy', 'Джинс и вельвет'),
    about: t(
      'Міцні тканини для речей, які носять роками: джинсів, курток, спідниць і сумок.',
      'Strong fabrics for things worn for years: jeans, jackets, skirts and bags.',
      'Прочные ткани для вещей, которые носят годами: джинсов, курток, юбок и сумок.',
    ),
    tip: t(
      'Візьміть голку № 90 або 100 і міцні нитки: шви тут виходять товсті.',
      'Take a No. 90 or 100 needle and strong thread: the seams get thick here.',
      'Возьмите иглу № 90 или 100 и прочные нитки: швы здесь получаются толстыми.',
    ),
    seo: t(
      'Джинсова тканина та бавовняний вельвет на метр. Щільність від 220 до 380 г/м², відріз від 0,5 м.',
      'Denim and cotton corduroy by the metre. From 220 to 380 g/m², cuts from 0.5 m.',
      'Джинсовая ткань и хлопковый вельвет на метр. Плотность от 220 до 380 г/м², отрез от 0,5 м.',
    ),
  },
  {
    slug: 'dekor',
    parent: 'tkanyny',
    weight: 7,
    name: t('Для штор і меблів', 'For curtains and furniture', 'Для штор и мебели'),
    about: t(
      'Тканини, які щодня працюють удома: витривала рогожка для меблів і щільний блекаут для вікон.',
      'Fabrics that work hard at home every day: tough hopsack for furniture and dense blackout for windows.',
      'Ткани, которые каждый день работают дома: выносливая рогожка для мебели и плотный блэкаут для окон.',
    ),
    tip: t(
      'Для штор помножте ширину карниза на два: тоді складки будуть пишними.',
      'For curtains, double the width of the rail: the folds will be full.',
      'Для штор умножьте ширину карниза на два: тогда складки будут пышными.',
    ),
    seo: t(
      'Меблева рогожка та блекаут для штор на метр. Ширина до 300 см, практичні кольори, зразки тканин.',
      'Upholstery hopsack and blackout curtain fabric by the metre. Up to 300 cm wide, practical colours, samples.',
      'Мебельная рогожка и блэкаут для штор на метр. Ширина до 300 см, практичные цвета, образцы тканей.',
    ),
  },
  {
    slug: 'domashnii-tekstyl',
    name: t('Домашній текстиль', 'Home textiles', 'Домашний текстиль'),
    about: t(
      'Готові речі для дому: постільна білизна, рушники, скатертини й пледи з натуральних тканин.',
      'Finished things for the home: bed linen, towels, tablecloths and blankets of natural fabrics.',
      'Готовые вещи для дома: постельное бельё, полотенца, скатерти и пледы из натуральных тканей.',
    ),
    tip: t(
      'Моделі з однаковою назвою пасують одна до одної за кольором.',
      'Models with the same name match each other in colour.',
      'Модели с одинаковым названием подходят друг другу по цвету.',
    ),
    seo: t(
      'Постільна білизна, рушники, скатертини та пледи з бавовни, льону й вовни. Доставка по Україні.',
      'Bed linen, towels, tablecloths and blankets of cotton, linen and wool. Delivery across Ukraine.',
      'Постельное бельё, полотенца, скатерти и пледы из хлопка, льна и шерсти. Доставка по Украине.',
    ),
  },
  {
    slug: 'postilna-bilyzna',
    parent: 'domashnii-tekstyl',
    weight: 5,
    name: t('Постільна білизна', 'Bed linen', 'Постельное бельё'),
    about: t(
      'Комплекти з бавовни на кожен розмір ліжка. Сатин гладенький і трохи блищить, бязь простіша й дешевша.',
      'Cotton sets for every size of bed. Sateen is smooth with a slight sheen; calico is simpler and costs less.',
      'Комплекты из хлопка на каждый размер кровати. Сатин гладкий и немного блестит, бязь проще и дешевле.',
    ),
    tip: t(
      'Виміряйте ковдру й матрац перед замовленням: розміри комплектів є в описі.',
      'Measure your duvet and mattress before ordering: the sizes are in the description.',
      'Измерьте одеяло и матрас перед заказом: размеры комплектов есть в описании.',
    ),
    seo: t(
      'Постільна білизна із сатину та бязі: полуторні, двоспальні, євро й сімейні комплекти зі 100% бавовни.',
      'Sateen and calico bed linen: single, double, king and family sets of 100% cotton.',
      'Постельное бельё из сатина и бязи: полуторные, двуспальные, евро и семейные комплекты из 100% хлопка.',
    ),
  },
  {
    slug: 'rushnyky',
    parent: 'domashnii-tekstyl',
    weight: 4,
    name: t('Рушники', 'Towels', 'Полотенца'),
    about: t(
      'Махрові рушники для ванної та легкі вафельні для кухні, спортзалу й подорожей.',
      'Terry towels for the bathroom and light waffle ones for the kitchen, the gym and travel.',
      'Махровые полотенца для ванной и лёгкие вафельные для кухни, спортзала и поездок.',
    ),
    tip: t(
      'Не додавайте кондиціонер під час прання: він заважає рушнику вбирати воду.',
      'Do not use softener in the wash: it stops a towel from absorbing water.',
      'Не добавляйте кондиционер при стирке: он мешает полотенцу впитывать воду.',
    ),
    seo: t(
      'Махрові та вафельні рушники зі 100% бавовни для ванної, кухні й подорожей. Різні розміри та кольори.',
      'Terry and waffle towels of 100% cotton for the bathroom, the kitchen and travel. Many sizes and colours.',
      'Махровые и вафельные полотенца из 100% хлопка для ванной, кухни и поездок. Разные размеры и цвета.',
    ),
  },
  {
    slug: 'skatertyny',
    parent: 'domashnii-tekstyl',
    weight: 4,
    name: t('Скатертини та серветки', 'Tablecloths and napkins', 'Скатерти и салфетки'),
    about: t(
      'Лляні скатертини й багаторазові серветки, з якими звичайна вечеря стає святковою.',
      'Linen tablecloths and reusable napkins that turn an ordinary dinner into a special one.',
      'Льняные скатерти и многоразовые салфетки, с которыми обычный ужин становится праздничным.',
    ),
    tip: t(
      'Скатертина має звисати на 20–30 см з кожного боку: додайте це до розміру столу.',
      'A tablecloth should hang down 20–30 cm on each side: add that to the size of the table.',
      'Скатерть должна свисать на 20–30 см с каждой стороны: добавьте это к размеру стола.',
    ),
    seo: t(
      'Лляні скатертини та набори серветок на щодень і на свято. Розміри для столів від 2 до 10 людей.',
      'Linen tablecloths and napkin sets for every day and celebrations. Sizes for tables of 2 to 10 people.',
      'Льняные скатерти и наборы салфеток на каждый день и на праздник. Размеры для столов от 2 до 10 человек.',
    ),
  },
  {
    slug: 'pledy',
    parent: 'domashnii-tekstyl',
    weight: 3,
    name: t('Пледи', 'Blankets', 'Пледы'),
    about: t(
      'Вовняні пледи для холодних вечорів і бавовняні в’язані для дітей та прохолодного літа.',
      'Wool blankets for cold evenings, and knitted cotton ones for children and cool summers.',
      'Шерстяные пледы для холодных вечеров и хлопковые вязаные для детей и прохладного лета.',
    ),
    tip: t(
      'Для крісла досить 130 × 170 см, для дивана зручніше взяти більший.',
      'For an armchair 130 × 170 cm is enough; for a sofa take a larger one.',
      'Для кресла достаточно 130 × 170 см, для дивана удобнее взять побольше.',
    ),
    seo: t(
      'Вовняні та в’язані бавовняні пледи для дивана, крісла й дитячого візочка. Теплі та легкі.',
      'Wool and knitted cotton blankets for the sofa, the armchair and the pram. Warm and light.',
      'Шерстяные и вязаные хлопковые пледы для дивана, кресла и детской коляски. Тёплые и лёгкие.',
    ),
  },
  {
    slug: 'furnitura',
    name: t('Фурнітура', 'Haberdashery', 'Фурнитура'),
    about: t(
      'Дрібниці, без яких річ не завершити: ґудзики, блискавки, стрічки й мереживо.',
      'The small things that finish a garment: buttons, zips, ribbons and lace.',
      'Мелочи, без которых вещь не закончить: пуговицы, молнии, ленты и кружево.',
    ),
    tip: t(
      'Беріть на один ґудзик більше, ніж треба: запасний завжди стане в пригоді.',
      'Take one button more than you need: a spare always comes in handy.',
      'Берите на одну пуговицу больше, чем нужно: запасная всегда пригодится.',
    ),
    seo: t(
      'Ґудзики, блискавки, репсова стрічка та бавовняне мереживо для одягу й рукоділля.',
      'Buttons, zips, grosgrain ribbon and cotton lace for clothes and crafts.',
      'Пуговицы, молнии, репсовая лента и хлопковое кружево для одежды и рукоделия.',
    ),
  },
  {
    slug: 'gudzyky',
    parent: 'furnitura',
    weight: 4,
    name: t('Ґудзики', 'Buttons', 'Пуговицы'),
    about: t(
      'Ґудзики з дерева й натурального перламутру в наборах по 5 або 10 штук.',
      'Buttons of wood and natural mother-of-pearl in sets of 5 or 10.',
      'Пуговицы из дерева и натурального перламутра в наборах по 5 или 10 штук.',
    ),
    tip: t(
      'Петля має бути на 2–3 мм довша за діаметр ґудзика.',
      'A buttonhole should be 2–3 mm longer than the button is wide.',
      'Петля должна быть на 2–3 мм длиннее диаметра пуговицы.',
    ),
    seo: t(
      'Дерев’яні та перламутрові ґудзики від 10 до 30 мм. Набори для сорочок, пальт і дитячого одягу.',
      'Wooden and mother-of-pearl buttons from 10 to 30 mm. Sets for shirts, coats and children’s clothes.',
      'Деревянные и перламутровые пуговицы от 10 до 30 мм. Наборы для рубашек, пальто и детской одежды.',
    ),
  },
  {
    slug: 'blyskavky',
    parent: 'furnitura',
    weight: 4,
    name: t('Блискавки', 'Zips', 'Молнии'),
    about: t(
      'Потайні блискавки для суконь і спідниць та міцні металеві для джинсів, курток і сумок.',
      'Invisible zips for dresses and skirts, and strong metal ones for jeans, jackets and bags.',
      'Потайные молнии для платьев и юбок и прочные металлические для джинсов, курток и сумок.',
    ),
    tip: t(
      'Довшу блискавку можна вкоротити вдома, а подовжити коротку вже не вийде.',
      'A zip that is too long can be shortened at home; one that is too short cannot be made longer.',
      'Длинную молнию можно укоротить дома, а удлинить короткую уже не получится.',
    ),
    seo: t(
      'Потайні й металеві блискавки від 18 до 70 см для суконь, джинсів, курток і сумок. Багато кольорів.',
      'Invisible and metal zips from 18 to 70 cm for dresses, jeans, jackets and bags. Many colours.',
      'Потайные и металлические молнии от 18 до 70 см для платьев, джинсов, курток и сумок. Много цветов.',
    ),
  },
  {
    slug: 'tasma-merezhyvo',
    parent: 'furnitura',
    weight: 4,
    name: t('Стрічки та мереживо', 'Ribbons and lace', 'Ленты и кружево'),
    about: t(
      'Оздоблення для одягу, подарунків і дому: репсові стрічки та м’яке бавовняне мереживо.',
      'Trimmings for clothes, presents and the home: grosgrain ribbons and soft cotton lace.',
      'Отделка для одежды, подарков и дома: репсовые ленты и мягкое хлопковое кружево.',
    ),
    tip: t(
      'Мереживо виперіть перед пришиванням: бавовна трохи сідає.',
      'Wash lace before sewing it on: cotton shrinks a little.',
      'Кружево постирайте перед пришиванием: хлопок немного садится.',
    ),
    seo: t(
      'Репсові стрічки та бавовняне мереживо в мотках по 5 і 10 м. Для одягу, подарунків і декору.',
      'Grosgrain ribbons and cotton lace in rolls of 5 and 10 m. For clothes, presents and decoration.',
      'Репсовые ленты и хлопковое кружево в мотках по 5 и 10 м. Для одежды, подарков и декора.',
    ),
  },
  {
    slug: 'vse-dlia-shyttia',
    name: t('Усе для шиття', 'Sewing supplies', 'Всё для шитья'),
    about: t(
      'Нитки, голки та ножиці для тих, хто шиє час від часу, і для тих, хто шиє щодня.',
      'Thread, needles and scissors for those who sew now and then and those who sew every day.',
      'Нитки, иглы и ножницы для тех, кто шьёт время от времени, и для тех, кто шьёт каждый день.',
    ),
    tip: t(
      'Нитку підбирайте на тон темнішу за тканину: у шві вона здається світлішою.',
      'Choose thread one shade darker than the fabric: it looks lighter in the seam.',
      'Нитку подбирайте на тон темнее ткани: в шве она кажется светлее.',
    ),
    seo: t(
      'Швейні нитки, муліне, голки для машинки та кравецькі ножиці. Усе, що потрібно для шиття вдома.',
      'Sewing thread, embroidery floss, machine needles and tailor’s scissors. Everything for sewing at home.',
      'Швейные нитки, мулине, иглы для машинки и портновские ножницы. Всё, что нужно для шитья дома.',
    ),
  },
  {
    slug: 'nytky',
    parent: 'vse-dlia-shyttia',
    weight: 5,
    name: t('Нитки', 'Thread', 'Нитки'),
    about: t(
      'Міцні нитки для машинки та м’яке муліне для вишивання в десятках кольорів.',
      'Strong thread for the machine and soft floss for embroidery in dozens of colours.',
      'Прочные нитки для машинки и мягкое мулине для вышивания в десятках цветов.',
    ),
    tip: t(
      'На сорочку йде близько 150 м нитки, на пальто — до 300 м.',
      'A shirt takes about 150 m of thread, a coat up to 300 m.',
      'На рубашку уходит около 150 м нитки, на пальто — до 300 м.',
    ),
    seo: t(
      'Універсальні швейні нитки № 120 і муліне для вишивання. Котушки по 200 і 1000 м, стійкі кольори.',
      'All-purpose No. 120 sewing thread and embroidery floss. Spools of 200 and 1000 m, fast colours.',
      'Универсальные швейные нитки № 120 и мулине для вышивания. Катушки по 200 и 1000 м, стойкие цвета.',
    ),
  },
  {
    slug: 'instrumenty',
    parent: 'vse-dlia-shyttia',
    weight: 4,
    name: t('Голки та ножиці', 'Needles and scissors', 'Иглы и ножницы'),
    about: t(
      'Інструменти, що роблять шиття приємним: гострі кравецькі ножиці та голки для різних тканин.',
      'Tools that make sewing a pleasure: sharp tailor’s scissors and needles for different fabrics.',
      'Инструменты, которые делают шитьё приятным: острые портновские ножницы и иглы для разных тканей.',
    ),
    tip: t(
      'Якщо машинка пропускає стібки, спершу замініть голку.',
      'If the machine skips stitches, change the needle first.',
      'Если машинка пропускает стежки, сначала замените иглу.',
    ),
    seo: t(
      'Кравецькі ножиці та голки для побутових швейних машинок № 70–90. Для шовку, бавовни й джинсу.',
      'Tailor’s scissors and needles No. 70–90 for home sewing machines. For silk, cotton and denim.',
      'Портновские ножницы и иглы для бытовых швейных машинок № 70–90. Для шёлка, хлопка и джинса.',
    ),
  },
];
