import type { CompositionPart, Pattern } from '@shop/contracts';

import { t } from './words.js';
import type { Texts } from './words.js';

export interface FabricKind {
  readonly category: string;
  readonly name: Texts;
  /** In which languages its name is feminine. */
  readonly feminine?: readonly ('uk' | 'ru')[];
  readonly composition: readonly CompositionPart[];
  readonly widths: readonly number[];
  /** Lowest and highest, in g/m². */
  readonly density: readonly [number, number];
  /** Lowest and highest per metre, in hryvnias. */
  readonly price: readonly [number, number];
  readonly patterns: readonly Pattern[];
  readonly about: Texts;
  readonly uses: readonly [Texts, Texts, Texts];
  readonly care: Texts;
  readonly weave: Texts;
}

const ALL: readonly Pattern[] = ['plain', 'stripes', 'check', 'dots', 'floral', 'print'];
const PLAIN: readonly Pattern[] = ['plain'];

const WASH_40 = t(
  'Прання за 40 °C, прасування з парою.',
  'Wash at 40 °C, iron with steam.',
  'Стирка при 40 °C, глажка с паром.',
);
const WASH_30 = t(
  'Делікатне прання за 30 °C, без сушильної машини.',
  'Gentle wash at 30 °C, do not tumble dry.',
  'Деликатная стирка при 30 °C, без сушильной машины.',
);
const DRY_CLEAN = t(
  'Лише хімчистка. Прасувати через вологу тканину.',
  'Dry clean only. Iron through a damp cloth.',
  'Только химчистка. Гладить через влажную ткань.',
);

const PLAIN_WEAVE = t('Полотняне', 'Plain', 'Полотняное');
const SATIN_WEAVE = t('Сатинове', 'Satin', 'Сатиновое');
const TWILL_WEAVE = t('Саржеве', 'Twill', 'Саржевое');
const KNIT = t('Трикотажне', 'Knitted', 'Трикотажное');

const DRESSES = t('літні сукні та спідниці', 'summer dresses and skirts', 'летние платья и юбки');
const SHIRTS = t('сорочки й блузи', 'shirts and blouses', 'рубашки и блузы');
const CHILDREN = t('дитячий одяг', 'children’s clothes', 'детская одежда');
const BEDDING = t('постільна білизна', 'bed linen', 'постельное бельё');
const PYJAMAS = t('піжами та домашній одяг', 'pyjamas and loungewear', 'пижамы и домашняя одежда');
const SUITS = t('костюми та штани', 'suits and trousers', 'костюмы и брюки');
const CURTAINS = t('штори', 'curtains', 'шторы');
const CUSHIONS = t('декоративні подушки', 'cushions', 'декоративные подушки');
const TSHIRTS = t('футболки й майки', 'T-shirts and tank tops', 'футболки и майки');
const SCARVES = t('хустки та шарфи', 'scarves', 'платки и шарфы');

export const FABRICS: readonly FabricKind[] = [
  {
    category: 'bavovna',
    name: t('Ситець', 'Printed calico', 'Ситец'),
    composition: [{ fibre: 'cotton', percent: 100 }],
    widths: [80, 95, 150],
    density: [90, 110],
    price: [90, 160],
    patterns: ALL,
    about: t(
      'Тонка й легка бавовна, у якій не спекотно навіть у липні. Добре тримає складку, не ковзає під голкою й підходить для перших спроб у шитті.',
      'A thin, light cotton that stays comfortable even in July. It holds a fold, does not slip under the needle and suits first sewing projects.',
      'Тонкий и лёгкий хлопок, в котором не жарко даже в июле. Хорошо держит складку, не скользит под иглой и подходит для первых опытов в шитье.',
    ),
    uses: [DRESSES, CHILDREN, PYJAMAS],
    care: WASH_40,
    weave: PLAIN_WEAVE,
  },
  {
    category: 'bavovna',
    name: t('Поплін', 'Poplin', 'Поплин'),
    composition: [{ fibre: 'cotton', percent: 100 }],
    widths: [150, 220, 240],
    density: [110, 125],
    price: [150, 260],
    patterns: ALL,
    about: t(
      'Щільна гладенька бавовна з ледь помітним рубчиком. Менше мнеться, ніж ситець, і довго зберігає колір.',
      'A dense, smooth cotton with a barely visible rib. It creases less than calico and keeps its colour for a long time.',
      'Плотный гладкий хлопок с едва заметным рубчиком. Мнётся меньше, чем ситец, и долго сохраняет цвет.',
    ),
    uses: [BEDDING, SHIRTS, CHILDREN],
    care: WASH_40,
    weave: PLAIN_WEAVE,
  },
  {
    category: 'bavovna',
    name: t('Батист', 'Batiste', 'Батист'),
    composition: [{ fibre: 'cotton', percent: 100 }],
    widths: [140, 150],
    density: [65, 85],
    price: [180, 320],
    patterns: ['plain', 'dots', 'floral', 'stripes'],
    about: t(
      'Напівпрозора бавовна з дуже тонкої пряжі. Легка на дотик, гарно лягає в зборки й рюші; для сукні може знадобитися підкладка.',
      'A sheer cotton made of very fine yarn. It is light to the touch and gathers well; a dress may need a lining.',
      'Полупрозрачный хлопок из очень тонкой пряжи. Лёгкий на ощупь, красиво ложится в сборки и рюши; для платья может понадобиться подкладка.',
    ),
    uses: [SHIRTS, DRESSES, SCARVES],
    care: WASH_30,
    weave: PLAIN_WEAVE,
  },
  {
    category: 'bavovna',
    name: t('Сатин', 'Cotton sateen', 'Сатин'),
    composition: [{ fibre: 'cotton', percent: 100 }],
    widths: [160, 220, 240],
    density: [120, 140],
    price: [220, 390],
    patterns: ALL,
    about: t(
      'Бавовна з легким блиском на лицьовому боці. М’яка, міцна й майже не потребує прасування, якщо розвісити її відразу після прання.',
      'A cotton with a slight sheen on the right side. Soft, strong and hardly needs ironing when hung up right after washing.',
      'Хлопок с лёгким блеском на лицевой стороне. Мягкий, прочный и почти не требует глажки, если развесить его сразу после стирки.',
    ),
    uses: [BEDDING, PYJAMAS, CUSHIONS],
    care: WASH_40,
    weave: SATIN_WEAVE,
  },
  {
    category: 'bavovna',
    name: t('Бязь', 'Coarse calico', 'Бязь'),
    feminine: ['uk', 'ru'],
    composition: [{ fibre: 'cotton', percent: 100 }],
    widths: [150, 220],
    density: [120, 145],
    price: [110, 190],
    patterns: ALL,
    about: t(
      'Проста міцна бавовна на щодень. Витримує часте прання, не боїться гарячої праски й коштує недорого.',
      'A simple, strong cotton for every day. It survives frequent washing and a hot iron, and is not expensive.',
      'Простой прочный хлопок на каждый день. Выдерживает частую стирку, не боится горячего утюга и стоит недорого.',
    ),
    uses: [BEDDING, CHILDREN, t('кухонний текстиль', 'kitchen textiles', 'кухонный текстиль')],
    care: WASH_40,
    weave: PLAIN_WEAVE,
  },
  {
    category: 'bavovna',
    name: t('Фланель', 'Flannel', 'Фланель'),
    feminine: ['uk', 'ru'],
    composition: [{ fibre: 'cotton', percent: 100 }],
    widths: [90, 150],
    density: [165, 185],
    price: [140, 240],
    patterns: ['plain', 'check', 'floral', 'print'],
    about: t(
      'Тепла бавовна з м’яким ворсом. Її люблять за затишок узимку; перед кроєм тканину варто випрати, бо вона трохи сідає.',
      'A warm cotton with a soft nap, loved for its comfort in winter. Wash it before cutting, as it shrinks a little.',
      'Тёплый хлопок с мягким ворсом. Её любят за уют зимой; перед раскроем ткань стоит постирать, потому что она немного садится.',
    ),
    uses: [PYJAMAS, CHILDREN, t('теплі сорочки', 'warm shirts', 'тёплые рубашки')],
    care: WASH_40,
    weave: TWILL_WEAVE,
  },
  {
    category: 'bavovna',
    name: t('Муслін', 'Muslin', 'Муслин'),
    composition: [{ fibre: 'cotton', percent: 100 }],
    widths: [135, 160],
    density: [115, 135],
    price: [190, 330],
    patterns: ['plain', 'dots', 'floral', 'print'],
    about: t(
      'Двошарова бавовна з характерною жатою поверхнею. Пропускає повітря, вбирає вологу й стає м’якшою з кожним пранням.',
      'A double-layer cotton with a crinkled surface. It breathes, absorbs moisture and gets softer with every wash.',
      'Двухслойный хлопок с характерной жатой поверхностью. Пропускает воздух, впитывает влагу и становится мягче с каждой стиркой.',
    ),
    uses: [
      t(
        'пелюшки й пледи для немовлят',
        'swaddles and baby blankets',
        'пелёнки и пледы для малышей',
      ),
      DRESSES,
      SCARVES,
    ],
    care: t(
      'Прання за 40 °C, не прасувати: зникне жатість.',
      'Wash at 40 °C, do not iron or the crinkle goes.',
      'Стирка при 40 °C, не гладить: исчезнет жатость.',
    ),
    weave: PLAIN_WEAVE,
  },
  {
    category: 'lion',
    name: t('Льон костюмний', 'Suiting linen', 'Лён костюмный'),
    composition: [{ fibre: 'linen', percent: 100 }],
    widths: [140, 150],
    density: [220, 260],
    price: [420, 680],
    patterns: ['plain', 'stripes', 'check'],
    about: t(
      'Щільний льон, який тримає форму піджака й не просвічує. З часом м’якшає, а природні вузлики на пряжі роблять тканину живою.',
      'A dense linen that keeps the shape of a jacket and is not see-through. It softens with time, and the natural slubs give it character.',
      'Плотный лён, который держит форму пиджака и не просвечивает. Со временем смягчается, а природные узелки на пряже делают ткань живой.',
    ),
    uses: [SUITS, t('сарафани', 'sundresses', 'сарафаны'), t('сумки', 'bags', 'сумки')],
    care: WASH_40,
    weave: PLAIN_WEAVE,
  },
  {
    category: 'lion',
    name: t('Льон пом’якшений', 'Softened linen', 'Лён умягчённый'),
    composition: [{ fibre: 'linen', percent: 100 }],
    widths: [150, 260],
    density: [160, 190],
    price: [380, 590],
    patterns: ['plain', 'stripes', 'floral'],
    about: t(
      'Льон, який уже випрали й обробили на фабриці. Не колеться, не сідає та має гарну невимушену зім’ятість.',
      'Linen already washed and softened at the mill. It does not scratch or shrink and has a pleasant, casual crumple.',
      'Лён, который уже постирали и обработали на фабрике. Не колется, не садится и красиво, непринуждённо мнётся.',
    ),
    uses: [BEDDING, SHIRTS, CURTAINS],
    care: WASH_40,
    weave: PLAIN_WEAVE,
  },
  {
    category: 'viskoza',
    name: t('Штапель', 'Viscose challis', 'Штапель'),
    composition: [{ fibre: 'viscose', percent: 100 }],
    widths: [140, 145],
    density: [100, 125],
    price: [130, 230],
    patterns: ALL,
    about: t(
      'М’яка прохолодна віскоза, що красиво спадає вниз. Добре підходить для спеки, але в мокрому стані потребує обережності.',
      'A soft, cool viscose with a beautiful drape. Good for hot days, but it needs care while wet.',
      'Мягкая прохладная вискоза, которая красиво ниспадает. Хороша для жары, но в мокром виде требует осторожности.',
    ),
    uses: [DRESSES, SHIRTS, PYJAMAS],
    care: WASH_30,
    weave: PLAIN_WEAVE,
  },
  {
    category: 'viskoza',
    name: t('Віскозний креп', 'Viscose crêpe', 'Вискозный креп'),
    composition: [
      { fibre: 'viscose', percent: 95 },
      { fibre: 'elastane', percent: 5 },
    ],
    widths: [145, 150],
    density: [150, 180],
    price: [240, 380],
    patterns: ['plain', 'floral', 'print'],
    about: t(
      'Матова тканина з дрібнозернистою поверхнею, яка трохи тягнеться. Мнеться мало, тому сукню з неї зручно брати в дорогу.',
      'A matt fabric with a fine grainy surface and a little stretch. It hardly creases, so a dress made of it travels well.',
      'Матовая ткань с мелкозернистой поверхностью, которая немного тянется. Мнётся мало, поэтому платье из неё удобно брать в дорогу.',
    ),
    uses: [
      t(
        'сукні на щодень і свято',
        'dresses for every day and parties',
        'платья на каждый день и праздник',
      ),
      SHIRTS,
      SUITS,
    ],
    care: WASH_30,
    weave: PLAIN_WEAVE,
  },
  {
    category: 'trykotazh',
    name: t('Кулір', 'Single jersey', 'Кулирка'),
    feminine: ['ru'],
    composition: [
      { fibre: 'cotton', percent: 95 },
      { fibre: 'elastane', percent: 5 },
    ],
    widths: [180, 185],
    density: [160, 190],
    price: [210, 330],
    patterns: ['plain', 'stripes', 'floral', 'print'],
    about: t(
      'Тонкий гладкий трикотаж, з якого шиють футболки. Тягнеться вшир, швидко повертає форму й приємний до тіла.',
      'The thin, smooth jersey T-shirts are made of. It stretches across, springs back and feels good on the skin.',
      'Тонкий гладкий трикотаж, из которого шьют футболки. Тянется в ширину, быстро возвращает форму и приятен к телу.',
    ),
    uses: [TSHIRTS, CHILDREN, PYJAMAS],
    care: WASH_30,
    weave: KNIT,
  },
  {
    category: 'trykotazh',
    name: t('Футер із начосом', 'Brushed sweatshirt fleece', 'Футер с начёсом'),
    composition: [
      { fibre: 'cotton', percent: 80 },
      { fibre: 'polyester', percent: 20 },
    ],
    widths: [180, 185],
    density: [310, 340],
    price: [320, 460],
    patterns: PLAIN,
    about: t(
      'Теплий щільний трикотаж із м’яким начосом зсередини. Добре тримає форму худі й не витягується на ліктях.',
      'A warm, dense knit, brushed on the inside. It keeps the shape of a hoodie and does not bag at the elbows.',
      'Тёплый плотный трикотаж с мягким начёсом изнутри. Хорошо держит форму худи и не вытягивается на локтях.',
    ),
    uses: [
      t('худі та світшоти', 'hoodies and sweatshirts', 'худи и свитшоты'),
      t('спортивні костюми', 'tracksuits', 'спортивные костюмы'),
      CHILDREN,
    ],
    care: WASH_30,
    weave: KNIT,
  },
  {
    category: 'trykotazh',
    name: t('Рібана', 'Rib knit', 'Рибана'),
    feminine: ['uk', 'ru'],
    composition: [
      { fibre: 'cotton', percent: 95 },
      { fibre: 'elastane', percent: 5 },
    ],
    widths: [120, 130],
    density: [220, 250],
    price: [230, 340],
    patterns: ['plain', 'stripes'],
    about: t(
      'Еластичне полотно в рубчик. Сильно тягнеться й щільно прилягає, тому незамінне для манжетів і горловин.',
      'A stretchy ribbed knit. It gives a lot and fits closely, which makes it the first choice for cuffs and necklines.',
      'Эластичное полотно в рубчик. Сильно тянется и плотно прилегает, поэтому незаменимо для манжет и горловин.',
    ),
    uses: [
      t('манжети й горловини', 'cuffs and necklines', 'манжеты и горловины'),
      t('облягаючі топи', 'fitted tops', 'облегающие топы'),
      CHILDREN,
    ],
    care: WASH_30,
    weave: KNIT,
  },
  {
    category: 'shovk',
    name: t('Шовковий атлас', 'Silk satin', 'Шёлковый атлас'),
    composition: [{ fibre: 'silk', percent: 100 }],
    widths: [114, 140],
    density: [70, 95],
    price: [1200, 1900],
    patterns: ['plain', 'floral', 'dots'],
    about: t(
      'Натуральний шовк із дзеркальним блиском. Прохолодний у спеку, теплий у прохолоду; кроїти його зручніше, підклавши тонкий папір.',
      'Natural silk with a mirror-like shine. Cool in the heat and warm in the cold; it is easier to cut with thin paper underneath.',
      'Натуральный шёлк с зеркальным блеском. Прохладный в жару, тёплый в прохладу; кроить его удобнее, подложив тонкую бумагу.',
    ),
    uses: [
      t('вечірні сукні', 'evening dresses', 'вечерние платья'),
      SCARVES,
      t('білизна', 'lingerie', 'нижнее бельё'),
    ],
    care: DRY_CLEAN,
    weave: SATIN_WEAVE,
  },
  {
    category: 'shovk',
    name: t('Шифон', 'Chiffon', 'Шифон'),
    composition: [{ fibre: 'polyester', percent: 100 }],
    widths: [145, 150],
    density: [50, 75],
    price: [120, 210],
    patterns: ['plain', 'floral', 'dots', 'print'],
    about: t(
      'Прозора повітряна тканина для вільних силуетів. Не мнеться й швидко сохне, а краї найкраще обробити вузьким швом.',
      'A sheer, airy fabric for loose shapes. It does not crease and dries fast; a narrow hem finishes the edges best.',
      'Прозрачная воздушная ткань для свободных силуэтов. Не мнётся и быстро сохнет, а края лучше всего обработать узким швом.',
    ),
    uses: [
      t('святкові сукні', 'party dresses', 'праздничные платья'),
      SCARVES,
      t('накидки', 'cover-ups', 'накидки'),
    ],
    care: WASH_30,
    weave: PLAIN_WEAVE,
  },
  {
    category: 'vovna',
    name: t('Пальтова вовна', 'Wool coating', 'Пальтовая шерсть'),
    feminine: ['uk', 'ru'],
    composition: [
      { fibre: 'wool', percent: 70 },
      { fibre: 'polyamide', percent: 20 },
      { fibre: 'acrylic', percent: 10 },
    ],
    widths: [150, 155],
    density: [420, 480],
    price: [780, 1250],
    patterns: ['plain', 'check'],
    about: t(
      'Щільна тепла вовна з гладким коротким ворсом. Не обсипається на зрізах, тож пальто можна пошити й без підкладки.',
      'A dense, warm wool with a short smooth nap. The cut edges do not fray, so a coat can even do without a lining.',
      'Плотная тёплая шерсть с гладким коротким ворсом. Не осыпается на срезах, поэтому пальто можно сшить и без подкладки.',
    ),
    uses: [
      t('пальта й жакети', 'coats and jackets', 'пальто и жакеты'),
      t('накидки', 'capes', 'накидки'),
      t('теплі спідниці', 'warm skirts', 'тёплые юбки'),
    ],
    care: DRY_CLEAN,
    weave: TWILL_WEAVE,
  },
  {
    category: 'vovna',
    name: t('Костюмна вовна', 'Wool suiting', 'Костюмная шерсть'),
    feminine: ['uk', 'ru'],
    composition: [
      { fibre: 'wool', percent: 54 },
      { fibre: 'polyester', percent: 44 },
      { fibre: 'elastane', percent: 2 },
    ],
    widths: [148, 150],
    density: [230, 270],
    price: [520, 860],
    patterns: ['plain', 'stripes', 'check'],
    about: t(
      'Рівна тканина з невеликою домішкою еластану. Штани з неї не сковують рухів і до вечора зберігають стрілку.',
      'An even fabric with a little elastane. Trousers made of it move with you and keep their crease until the evening.',
      'Ровная ткань с небольшой добавкой эластана. Брюки из неё не сковывают движений и до вечера сохраняют стрелку.',
    ),
    uses: [
      SUITS,
      t('спідниці-олівці', 'pencil skirts', 'юбки-карандаши'),
      t('жилети', 'waistcoats', 'жилеты'),
    ],
    care: DRY_CLEAN,
    weave: TWILL_WEAVE,
  },
  {
    category: 'dzhyns',
    name: t('Джинс', 'Denim', 'Джинс'),
    composition: [
      { fibre: 'cotton', percent: 98 },
      { fibre: 'elastane', percent: 2 },
    ],
    widths: [145, 150],
    density: [280, 380],
    price: [260, 430],
    patterns: PLAIN,
    about: t(
      'Класичний джинс із ледь помітною розтяжністю. Перші кілька разів періть окремо: темні кольори можуть фарбувати.',
      'Classic denim with a slight stretch. Wash it separately the first few times, as dark colours may run.',
      'Классический джинс с едва заметной растяжимостью. Первые несколько раз стирайте отдельно: тёмные цвета могут красить.',
    ),
    uses: [
      t('джинси й куртки', 'jeans and jackets', 'джинсы и куртки'),
      t('спідниці', 'skirts', 'юбки'),
      t('сумки', 'bags', 'сумки'),
    ],
    care: WASH_30,
    weave: TWILL_WEAVE,
  },
  {
    category: 'dzhyns',
    name: t('Вельвет', 'Corduroy', 'Вельвет'),
    composition: [{ fibre: 'cotton', percent: 100 }],
    widths: [140, 145],
    density: [220, 300],
    price: [240, 390],
    patterns: PLAIN,
    about: t(
      'Бавовна з оксамитовим рубчиком. Кроїти всі деталі треба в одному напрямку ворсу, інакше відтінок відрізнятиметься.',
      'A cotton with velvety ribs. Cut all pieces in the same direction of the nap, or their shade will differ.',
      'Хлопок с бархатистым рубчиком. Кроить все детали нужно в одном направлении ворса, иначе оттенок будет отличаться.',
    ),
    uses: [SUITS, t('сорочки-куртки', 'overshirts', 'рубашки-куртки'), CHILDREN],
    care: WASH_30,
    weave: t('Ворсове', 'Pile', 'Ворсовое'),
  },
  {
    category: 'dekor',
    name: t('Рогожка меблева', 'Upholstery hopsack', 'Рогожка мебельная'),
    feminine: ['uk', 'ru'],
    composition: [{ fibre: 'polyester', percent: 100 }],
    widths: [140, 145],
    density: [300, 380],
    price: [280, 460],
    patterns: ['plain', 'print'],
    about: t(
      'Міцна тканина з крупним плетінням. Витримує понад 50 000 циклів тертя, тому підходить навіть для дивана у вітальні.',
      'A strong fabric with a coarse weave. It withstands over 50,000 rub cycles, enough even for a living-room sofa.',
      'Прочная ткань с крупным переплетением. Выдерживает более 50 000 циклов трения, поэтому подходит даже для дивана в гостиной.',
    ),
    uses: [
      t('оббивка меблів', 'upholstery', 'обивка мебели'),
      CUSHIONS,
      t('сумки', 'bags', 'сумки'),
    ],
    care: t(
      'Чистити вологою губкою з мильним розчином.',
      'Clean with a damp sponge and soapy water.',
      'Чистить влажной губкой с мыльным раствором.',
    ),
    weave: PLAIN_WEAVE,
  },
  {
    category: 'dekor',
    name: t('Блекаут', 'Blackout fabric', 'Блэкаут'),
    composition: [{ fibre: 'polyester', percent: 100 }],
    widths: [280, 300],
    density: [240, 290],
    price: [310, 520],
    patterns: ['plain', 'print', 'floral'],
    about: t(
      'Щільна шторна тканина, що затримує до 95% світла. Допомагає виспатися влітку й береже меблі від вигоряння.',
      'A dense curtain fabric that keeps out up to 95% of the light. It helps you sleep in summer and saves furniture from fading.',
      'Плотная шторная ткань, которая задерживает до 95% света. Помогает выспаться летом и бережёт мебель от выгорания.',
    ),
    uses: [CURTAINS, t('рулонні штори', 'roller blinds', 'рулонные шторы'), CUSHIONS],
    care: WASH_30,
    weave: SATIN_WEAVE,
  },
];
