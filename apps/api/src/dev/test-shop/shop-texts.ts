import type {
  CreateDiscountCodeRequest,
  SaveContactDetailsRequest,
  SaveContactLinksRequest,
  SaveInfoLineRequest,
} from '@shop/contracts';

import { t } from './words.js';

type Unsaved<T> = Omit<T, 'version'>;

/** What the admin's settings page has (#734, #735, #685), made up like everything here. */
export const INFO_LINE: Unsaved<SaveInfoLineRequest> = {
  shown: true,
  text: t(
    'Не впевнені щодо кольору? Замовте зразок тканини 10×10 см',
    'Not sure about the colour? Order a 10×10 cm fabric sample',
    'Сомневаетесь в цвете? Закажите образец ткани 10×10 см',
  ),
  link: '/delivery-payment',
};

export const CONTACT_DETAILS: Unsaved<SaveContactDetailsRequest> = {
  phone: '+380500000100',
  email: 'hello@shop.example',
  hours: t(
    'Пн–Пт 9:00–18:00, Сб 10:00–15:00',
    'Mon–Fri 9:00–18:00, Sat 10:00–15:00',
    'Пн–Пт 9:00–18:00, Сб 10:00–15:00',
  ),
};

export const CONTACT_LINKS: Unsaved<SaveContactLinksRequest> = {
  links: [
    { network: 'instagram', value: 'https://www.instagram.com/shop.example.test', hidden: false },
    { network: 'facebook', value: 'https://www.facebook.com/shop.example.test', hidden: false },
    { network: 'telegram', value: 'shop_example_test', hidden: false },
    { network: 'viber', value: '+380500000100', hidden: false },
    // One that customers do not see.
    { network: 'youtube', value: 'https://www.youtube.com/@shop.example.test', hidden: true },
  ],
};

export interface TestPerson {
  readonly email: string;
  readonly phone: string;
  readonly lastName: string;
  readonly firstName: string;
  readonly paternalName?: string;
}

const person = (
  index: number,
  login: string,
  lastName: string,
  firstName: string,
  paternalName?: string,
): TestPerson => ({
  email: `${login}@shop.example`,
  phone: `+38050000${String(index).padStart(4, '0')}`,
  lastName,
  firstName,
  ...(paternalName !== undefined && { paternalName }),
});

/** With an account; the last two never ordered. */
export const CUSTOMERS: readonly TestPerson[] = [
  person(201, 'olena.kovalenko', 'Коваленко', 'Олена', 'Іванівна'),
  person(202, 'andrii.melnyk', 'Мельник', 'Андрій'),
  person(203, 'iryna.shevchuk', 'Шевчук', 'Ірина', 'Петрівна'),
  person(204, 'maksym.bondar', 'Бондар', 'Максим'),
  person(205, 'solomiia.tkach', 'Ткач', 'Соломія', 'Василівна'),
  person(206, 'taras.hnatiuk', 'Гнатюк', 'Тарас'),
  person(207, 'yuliia.polishchuk', 'Поліщук', 'Юлія'),
  person(208, 'bohdan.savchenko', 'Савченко', 'Богдан', 'Олегович'),
];
export const CUSTOMERS_WITH_ORDERS = CUSTOMERS.length - 2;

/** Ordered without an account. */
export const GUESTS: readonly TestPerson[] = [
  person(301, 'guest.nadiia', 'Лисенко', 'Надія'),
  person(302, 'guest.oleh', 'Марченко', 'Олег'),
  person(303, 'guest.kateryna', 'Руденко', 'Катерина', 'Миколаївна'),
  person(304, 'guest.viktor', 'Кравець', 'Віктор'),
  person(305, 'guest.liubov', 'Мороз', 'Любов', 'Степанівна'),
  person(306, 'guest.dmytro', 'Олійник', 'Дмитро'),
];

export const STAFF_MEMBER: TestPerson = person(401, 'staff', 'Гончар', 'Марія');

/** The code a customer can use in any order, and one its first few orders use up. */
export const EVERYDAY_CODE = 'ZATYSHOK10';
export const USED_UP_CODE = 'PERSHI3';
export const MINIMUM_CODE = 'MINUS150';

const DAY_MS = 86_400_000;

/** One of each kind staff meet, with their dates around `now`. */
export function discountCodes(now: Date): CreateDiscountCodeRequest[] {
  const inDays = (days: number) => new Date(now.getTime() + days * DAY_MS).toISOString();
  const code = (
    rules: Pick<CreateDiscountCodeRequest, 'code' | 'value' | 'note'> &
      Partial<CreateDiscountCodeRequest>,
  ): CreateDiscountCodeRequest => ({
    minOrderAmount: 0,
    startsAt: null,
    endsAt: null,
    maxRedemptions: null,
    active: true,
    ...rules,
  });
  return [
    code({
      code: EVERYDAY_CODE,
      value: { kind: 'percent', percent: 10 },
      note: 'Для підписників в Instagram',
    }),
    code({
      code: MINIMUM_CODE,
      value: { kind: 'fixed', amount: 15_000 },
      minOrderAmount: 100_000,
      endsAt: inDays(30),
      note: '150 грн знижки від 1000 грн, діє місяць',
    }),
    code({
      code: USED_UP_CODE,
      value: { kind: 'percent', percent: 15 },
      maxRedemptions: 3,
      note: 'Для перших трьох покупців',
    }),
    code({
      code: 'NEZABAROM20',
      value: { kind: 'percent', percent: 20 },
      startsAt: inDays(7),
      endsAt: inDays(14),
      note: 'Почне діяти за тиждень',
    }),
    code({
      code: 'OSIN15',
      value: { kind: 'percent', percent: 15 },
      startsAt: inDays(-60),
      endsAt: inDays(-10),
      note: 'Осіння акція, вже закінчилася',
    }),
    code({
      code: 'BLOGER25',
      value: { kind: 'percent', percent: 25 },
      active: false,
      note: 'Співпраця з блогером, вимкнено',
    }),
  ];
}

export const CUSTOMER_NOTES = [
  'Передзвоніть, будь ласка, перед відправленням.',
  'Якщо можна, відріжте одним шматком.',
  'Це подарунок, не кладіть чек у пакунок.',
  'Потрібно до кінця тижня, дякую!',
] as const;

export const STAFF_NOTES = [
  'Перевірити відтінок на складі, партія нова.',
  'Просили відправити разом із наступним замовленням.',
  'Додзвонилися, адресу підтверджено.',
] as const;

export const CANCEL_REASONS = [
  'Клієнт передумав',
  'Не вдалося додзвонитися',
  'Замовили двічі помилково',
] as const;

/** For a shop whose Nova Poshta directory is empty: no real point, but real cities. */
export const PICKUP_POINTS = [
  { city: 'Київ', region: 'Київська', number: '1', address: 'вул. Прикладна, 10' },
  { city: 'Київ', region: 'Київська', number: '25', address: 'вул. Тестова, 22' },
  { city: 'Львів', region: 'Львівська', number: '3', address: 'вул. Зразкова, 12' },
  { city: 'Одеса', region: 'Одеська', number: '7', address: 'вул. Приморська, 14' },
] as const;
