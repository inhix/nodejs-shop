import type { CompositionPart } from '@shop/contracts';

import type { GoodsArt } from './draw.js';
import { t } from './words.js';
import type { Texts } from './words.js';

/** Goods sold by the piece. */
export interface GoodsKind {
  readonly category: string;
  readonly art: GoodsArt;
  /** Before the model's name: "Вафельний рушник «Роса»". */
  readonly name: Texts;
  readonly composition: readonly CompositionPart[] | null;
  /** Sizes with their lowest price, in hryvnias; the highest is a third more. */
  readonly sizes: readonly (readonly [size: string, price: number])[];
  /** Whether it comes in colours; otherwise the one it is drawn in. */
  readonly coloured: true | `#${string}`;
  readonly about: Texts;
  readonly care: Texts | null;
}

const WASH_40 = t(
  'Прання за 40 °C, без відбілювача.',
  'Wash at 40 °C, do not bleach.',
  'Стирка при 40 °C, без отбеливателя.',
);
const COTTON: readonly CompositionPart[] = [{ fibre: 'cotton', percent: 100 }];

export const GOODS: readonly GoodsKind[] = [
  {
    category: 'postilna-bilyzna',
    art: 'bed-linen',
    name: t('Постільна білизна із сатину', 'Sateen bed linen', 'Постельное бельё из сатина'),
    composition: COTTON,
    sizes: [
      ['Полуторний', 1650],
      ['Двоспальний', 1950],
      ['Євро', 2250],
      ['Сімейний', 2700],
    ],
    coloured: true,
    about: t(
      'Підковдра, простирадло та дві наволочки з гладенького сатину. Підковдра застібається на потайну блискавку, тож ковдра не вислизає.',
      'A duvet cover, a sheet and two pillowcases of smooth sateen. The cover has a hidden zip, so the duvet stays in place.',
      'Пододеяльник, простыня и две наволочки из гладкого сатина. Пододеяльник застёгивается на потайную молнию, поэтому одеяло не выскальзывает.',
    ),
    care: WASH_40,
  },
  {
    category: 'postilna-bilyzna',
    art: 'bed-linen',
    name: t('Постільна білизна з бязі', 'Calico bed linen', 'Постельное бельё из бязи'),
    composition: COTTON,
    sizes: [
      ['Полуторний', 890],
      ['Двоспальний', 1090],
      ['Євро', 1290],
    ],
    coloured: true,
    about: t(
      'Практичний комплект на щодень: міцна бязь витримує сотні прань і не линяє. У наборі підковдра, простирадло й дві наволочки.',
      'A practical set for every day: strong calico that takes hundreds of washes without fading. With a duvet cover, a sheet and two pillowcases.',
      'Практичный комплект на каждый день: прочная бязь выдерживает сотни стирок и не линяет. В наборе пододеяльник, простыня и две наволочки.',
    ),
    care: WASH_40,
  },
  {
    category: 'rushnyky',
    art: 'towel',
    name: t('Махровий рушник', 'Terry towel', 'Махровое полотенце'),
    composition: COTTON,
    sizes: [
      ['50 × 90 см', 190],
      ['70 × 140 см', 390],
      ['100 × 150 см', 590],
    ],
    coloured: true,
    about: t(
      'Пухнастий рушник щільністю 500 г/м², який швидко вбирає воду. Після першого прання стає ще м’якшим.',
      'A fluffy towel of 500 g/m² that soaks up water quickly. It gets even softer after the first wash.',
      'Пушистое полотенце плотностью 500 г/м², которое быстро впитывает воду. После первой стирки становится ещё мягче.',
    ),
    care: WASH_40,
  },
  {
    category: 'rushnyky',
    art: 'towel',
    name: t('Вафельний рушник', 'Waffle towel', 'Вафельное полотенце'),
    composition: COTTON,
    sizes: [
      ['45 × 70 см', 95],
      ['80 × 150 см', 320],
    ],
    coloured: true,
    about: t(
      'Легкий рушник, що сохне за кілька годин і майже не займає місця в сумці. Не лишає ворсинок на посуді.',
      'A light towel that dries in a few hours and takes hardly any room in a bag. It leaves no lint on dishes.',
      'Лёгкое полотенце, которое сохнет за несколько часов и почти не занимает места в сумке. Не оставляет ворсинок на посуде.',
    ),
    care: WASH_40,
  },
  {
    category: 'skatertyny',
    art: 'tablecloth',
    name: t('Лляна скатертина', 'Linen tablecloth', 'Льняная скатерть'),
    composition: [{ fibre: 'linen', percent: 100 }],
    sizes: [
      ['140 × 140 см', 890],
      ['140 × 220 см', 1290],
      ['150 × 300 см', 1690],
    ],
    coloured: true,
    about: t(
      'Скатертина з пом’якшеного льону з рівними підшитими краями. Гарна і без прасування: легка зім’ятість їй личить.',
      'A tablecloth of softened linen with neat hems. It looks good even without ironing: a light crumple suits it.',
      'Скатерть из умягчённого льна с ровными подшитыми краями. Хороша и без глажки: лёгкая помятость ей к лицу.',
    ),
    care: WASH_40,
  },
  {
    category: 'skatertyny',
    art: 'tablecloth',
    name: t('Набір серветок', 'Set of napkins', 'Набор салфеток'),
    composition: [
      { fibre: 'cotton', percent: 60 },
      { fibre: 'linen', percent: 40 },
    ],
    sizes: [
      ['4 шт.', 360],
      ['6 шт.', 520],
    ],
    coloured: true,
    about: t(
      'Серветки 40 × 40 см для щоденного столу. Замінюють паперові й витримують багато прань.',
      'Napkins of 40 × 40 cm for the everyday table. They replace paper ones and last for many washes.',
      'Салфетки 40 × 40 см для повседневного стола. Заменяют бумажные и выдерживают много стирок.',
    ),
    care: WASH_40,
  },
  {
    category: 'pledy',
    art: 'blanket',
    name: t('Вовняний плед', 'Wool blanket', 'Шерстяной плед'),
    composition: [
      { fibre: 'wool', percent: 80 },
      { fibre: 'acrylic', percent: 20 },
    ],
    sizes: [
      ['130 × 170 см', 1450],
      ['150 × 200 см', 1890],
    ],
    coloured: true,
    about: t(
      'Теплий плед із торочкою по краях. Легший за ковдру, але зігріває не гірше.',
      'A warm blanket with fringed edges. Lighter than a duvet, and just as warm.',
      'Тёплый плед с бахромой по краям. Легче одеяла, но согревает не хуже.',
    ),
    care: t(
      'Лише хімчистка або провітрювання.',
      'Dry clean only, or air it.',
      'Только химчистка или проветривание.',
    ),
  },
  {
    category: 'pledy',
    art: 'blanket',
    name: t('В’язаний плед', 'Knitted throw', 'Вязаный плед'),
    composition: COTTON,
    sizes: [
      ['90 × 110 см', 790],
      ['140 × 180 см', 1390],
    ],
    coloured: true,
    about: t(
      'Бавовняний плед рельєфної в’язки. Не колеться, тому підходить і дітям; малий розмір зручно брати у візочок.',
      'A cotton throw in a textured knit. It does not scratch, so children like it too; the small size fits a pram.',
      'Хлопковый плед рельефной вязки. Не колется, поэтому подходит и детям; маленький размер удобно брать в коляску.',
    ),
    care: WASH_40,
  },
  {
    category: 'gudzyky',
    art: 'buttons',
    name: t('Дерев’яні ґудзики', 'Wooden buttons', 'Деревянные пуговицы'),
    composition: null,
    sizes: [
      ['15 мм, 10 шт.', 65],
      ['20 мм, 10 шт.', 85],
      ['30 мм, 5 шт.', 90],
    ],
    coloured: '#b98a5a',
    about: t(
      'Ґудзики з бука, вкриті лаком на водній основі. Малюнок деревини на кожному свій.',
      'Beech buttons with a water-based varnish. The grain of the wood is different on each.',
      'Пуговицы из бука, покрытые лаком на водной основе. Рисунок древесины на каждой свой.',
    ),
    care: null,
  },
  {
    category: 'gudzyky',
    art: 'buttons',
    name: t('Перламутрові ґудзики', 'Mother-of-pearl buttons', 'Перламутровые пуговицы'),
    composition: null,
    sizes: [
      ['10 мм, 10 шт.', 120],
      ['12 мм, 10 шт.', 140],
    ],
    coloured: '#e6dfe3',
    about: t(
      'Тонкі ґудзики з натурального перламутру для сорочок і блуз. На світлі переливаються рожевим і зеленим.',
      'Thin buttons of natural mother-of-pearl for shirts and blouses. They shimmer pink and green in the light.',
      'Тонкие пуговицы из натурального перламутра для рубашек и блуз. На свету переливаются розовым и зелёным.',
    ),
    care: null,
  },
  {
    category: 'blyskavky',
    art: 'zip',
    name: t('Потайна блискавка', 'Invisible zip', 'Потайная молния'),
    composition: null,
    sizes: [
      ['20 см', 28],
      ['40 см', 38],
      ['60 см', 48],
    ],
    coloured: true,
    about: t(
      'Блискавка, якої не видно у шві. Пришивають її спеціальною лапкою; бігунок фарбовано в колір тасьми.',
      'A zip that disappears in the seam. It is sewn in with a special foot; the slider is painted to match the tape.',
      'Молния, которой не видно в шве. Пришивают её специальной лапкой; бегунок окрашен в цвет тесьмы.',
    ),
    care: null,
  },
  {
    category: 'blyskavky',
    art: 'zip',
    name: t('Металева блискавка', 'Metal zip', 'Металлическая молния'),
    composition: null,
    sizes: [
      ['18 см', 55],
      ['50 см', 95],
      ['70 см', 130],
    ],
    coloured: true,
    about: t(
      'Міцна блискавка з латунними зубцями для джинсів, курток і сумок. Бігунок із фіксатором сам не розходиться.',
      'A strong zip with brass teeth for jeans, jackets and bags. The locking slider does not come open by itself.',
      'Прочная молния с латунными зубцами для джинсов, курток и сумок. Бегунок с фиксатором сам не расходится.',
    ),
    care: null,
  },
  {
    category: 'tasma-merezhyvo',
    art: 'ribbon',
    name: t('Бавовняне мереживо', 'Cotton lace', 'Хлопковое кружево'),
    composition: COTTON,
    sizes: [
      ['2 см, 5 м', 110],
      ['5 см, 5 м', 190],
    ],
    coloured: true,
    about: t(
      'М’яке мереживо для білизни, блуз і дитячих суконь. Один край рівний, тож пришивати його легко.',
      'Soft lace for lingerie, blouses and children’s dresses. One edge is straight, which makes it easy to sew on.',
      'Мягкое кружево для белья, блуз и детских платьев. Один край ровный, поэтому пришивать его легко.',
    ),
    care: WASH_40,
  },
  {
    category: 'tasma-merezhyvo',
    art: 'ribbon',
    name: t('Репсова стрічка', 'Grosgrain ribbon', 'Репсовая лента'),
    composition: [{ fibre: 'polyester', percent: 100 }],
    sizes: [
      ['1 см, 10 м', 60],
      ['2,5 см, 10 м', 95],
      ['4 см, 10 м', 130],
    ],
    coloured: true,
    about: t(
      'Щільна стрічка в дрібний рубчик. Тримає форму бантів, а краї не розпускаються, якщо обпалити зріз.',
      'A firm ribbon with a fine rib. Bows keep their shape, and a singed end does not fray.',
      'Плотная лента в мелкий рубчик. Держит форму бантов, а края не распускаются, если опалить срез.',
    ),
    care: null,
  },
  {
    category: 'nytky',
    art: 'thread',
    name: t('Швейні нитки', 'Sewing thread', 'Швейные нитки'),
    composition: [{ fibre: 'polyester', percent: 100 }],
    sizes: [
      ['200 м', 32],
      ['1000 м', 95],
    ],
    coloured: true,
    about: t(
      'Універсальні нитки № 120 для більшості тканин. Не рвуться на високій швидкості й майже не лишають пилу в машинці.',
      'All-purpose No. 120 thread for most fabrics. It does not snap at high speed and leaves hardly any lint in the machine.',
      'Универсальные нитки № 120 для большинства тканей. Не рвутся на высокой скорости и почти не оставляют пыли в машинке.',
    ),
    care: null,
  },
  {
    category: 'nytky',
    art: 'thread',
    name: t('Муліне для вишивання', 'Embroidery floss', 'Мулине для вышивания'),
    composition: COTTON,
    sizes: [
      ['8 м', 18],
      ['Набір, 12 шт.', 190],
    ],
    coloured: true,
    about: t(
      'Шість м’яких ниток, які легко розділити. Колір не линяє під час прання за 60 °C.',
      'Six soft strands that are easy to separate. The colour stays fast in a 60 °C wash.',
      'Шесть мягких нитей, которые легко разделить. Цвет не линяет при стирке при 60 °C.',
    ),
    care: null,
  },
  {
    category: 'instrumenty',
    art: 'scissors',
    name: t('Кравецькі ножиці', 'Tailor’s scissors', 'Портновские ножницы'),
    composition: null,
    sizes: [
      ['21 см', 480],
      ['25 см', 620],
    ],
    coloured: '#26282b',
    about: t(
      'Ножиці з вигнутими ручками: лезо йде по столу й не піднімає тканину. Ріжте ними лише тканину, і вони довго не затупляться.',
      'Scissors with bent handles: the blade runs along the table and does not lift the fabric. Use them for fabric only and they stay sharp.',
      'Ножницы с изогнутыми ручками: лезвие идёт по столу и не поднимает ткань. Режьте ими только ткань, и они долго не затупятся.',
    ),
    care: null,
  },
  {
    category: 'instrumenty',
    art: 'needles',
    name: t('Голки для машинки', 'Machine needles', 'Иглы для машинки'),
    composition: null,
    sizes: [
      ['№ 70, 5 шт.', 85],
      ['№ 80, 5 шт.', 85],
      ['№ 90, 5 шт.', 90],
    ],
    coloured: '#4668b8',
    about: t(
      'Голки для побутових машинок. Тонкі беріть для батисту й шовку, товсті — для джинсу; міняйте голку після кожного великого виробу.',
      'Needles for home machines. Take the thin ones for batiste and silk and the thick ones for denim; change the needle after every large project.',
      'Иглы для бытовых машинок. Тонкие берите для батиста и шёлка, толстые — для джинса; меняйте иглу после каждого большого изделия.',
    ),
    care: null,
  },
];
