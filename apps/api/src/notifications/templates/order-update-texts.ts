import type { Locale } from '@shop/contracts';

/** An update's subject and its paragraphs. */
export interface OrderUpdate {
  readonly subject: string;
  readonly paragraphs: readonly string[];
}

/** Why a payment could not be used (`payment.excess`, #433 R9). */
export type ExcessCause = 'duplicate' | 'cancelled' | 'cod' | 'other';

/** What an order update says in one language. Amounts come formatted. */
export interface OrderUpdateTexts {
  readonly items: string;
  readonly view: string;
  readonly guestNoToken: string;
  readonly thanks: string;
  /** No promised number of days: banks differ (#265, decision 4). */
  readonly refundComing: (total: string) => string;
  readonly paid: (number: number, total: string) => OrderUpdate;
  readonly switchedToCod: (number: number, total: string) => OrderUpdate;
  readonly shipped: (number: number) => OrderUpdate;
  readonly waybill: (waybillNumber: string) => string;
  readonly pickupPoint: (point: string) => string;
  readonly smsComing: string;
  readonly cancelled: (number: number) => OrderUpdate;
  readonly returned: (number: number) => OrderUpdate;
  readonly undelivered: (number: number) => OrderUpdate;
  readonly refunded: (
    number: number,
    amount: string,
    method: 'provider' | 'bank_transfer',
  ) => OrderUpdate;
  readonly excess: (number: number, amount: string, cause: ExcessCause) => OrderUpdate;
}

const uk: OrderUpdateTexts = {
  items: 'Товари',
  view: 'Переглянути замовлення',
  guestNoToken:
    'Відкрийте посилання в тому браузері, де ви оформили замовлення, або напишіть нам у відповідь на цей лист.',
  thanks: 'Дякуємо, що обрали нас!',
  refundComing: (total) =>
    `Ми повернемо ${total}. Банку може знадобитися кілька днів, щоб кошти відобразилися на рахунку.`,
  paid: (number, total) => ({
    subject: `Оплату замовлення №${String(number)} отримано`,
    paragraphs: [
      `Ми отримали оплату ${total} за замовлення №${String(number)} і готуємо його до відправлення.`,
      'Фіскальний чек надійде окремим листом.',
    ],
  }),
  switchedToCod: (number, total) => ({
    subject: `Замовлення №${String(number)}: оплата при отриманні`,
    paragraphs: [
      `Ви обрали оплату при отриманні для замовлення №${String(number)}. Платити карткою на сайті більше не потрібно, а строк оплати з попереднього листа вже не діє.`,
      `Сума до сплати: ${total}. Сплатіть її готівкою або карткою у відділенні Нової пошти, коли забиратимете посилку.`,
      'Доставка оплачується окремо, за тарифами Нової пошти.',
    ],
  }),
  shipped: (number) => ({
    subject: `Замовлення №${String(number)} в дорозі`,
    paragraphs: [`Ми передали замовлення №${String(number)} Новій пошті.`],
  }),
  waybill: (waybillNumber) => `Номер накладної: ${waybillNumber}`,
  pickupPoint: (point) => `Пункт отримання: ${point}`,
  smsComing: 'Нова пошта надішле SMS, коли посилка прибуде.',
  cancelled: (number) => ({
    subject: `Замовлення №${String(number)} скасовано`,
    paragraphs: [`Замовлення №${String(number)} скасовано.`],
  }),
  returned: (number) => ({
    subject: `Повернення замовлення №${String(number)}`,
    paragraphs: [`Ми отримали повернення замовлення №${String(number)}.`],
  }),
  undelivered: (number) => ({
    subject: `Замовлення №${String(number)} не доставлено`,
    paragraphs: [`На жаль, посилку із замовленням №${String(number)} не вдалося доставити.`],
  }),
  refunded: (number, amount, method) => ({
    subject: `Кошти за замовлення №${String(number)} повернено`,
    paragraphs: [
      method === 'provider'
        ? `Ми повернули ${amount} на картку, якою ви оплатили замовлення №${String(number)}.`
        : `Ми повернули ${amount} за замовлення №${String(number)} банківським переказом.`,
      'Банку може знадобитися кілька днів, щоб кошти відобразилися на рахунку.',
    ],
  }),
  excess: (number, amount, cause) => {
    const reason = {
      duplicate: 'його вже було оплачено раніше',
      cancelled: 'його вже скасовано',
      cod: 'для нього вже обрано оплату при отриманні',
      other: 'не змогли зарахувати цю оплату',
    }[cause];
    return {
      subject: `Повертаємо оплату за замовлення №${String(number)}`,
      paragraphs: [
        `Ми отримали ${amount} за замовлення №${String(number)}, але ${reason}.`,
        'Повертаємо всю суму на картку, якою ви платили. Робити нічого не потрібно. Банку може знадобитися кілька днів, щоб кошти відобразилися на рахунку.',
        'Ви отримаєте два фіскальні чеки: про оплату і про повернення.',
      ],
    };
  },
};

const en: OrderUpdateTexts = {
  items: 'Items',
  view: 'View your order',
  guestNoToken:
    'Open the link in the browser you ordered from, or reply to this email and we will help.',
  thanks: 'Thank you for shopping with us!',
  refundComing: (total) => `We will refund ${total}. Your bank may take a few days to show it.`,
  paid: (number, total) => ({
    subject: `Payment for order No. ${String(number)} received`,
    paragraphs: [
      `We have received your payment of ${total} for order No. ${String(number)} and are getting it ready to ship.`,
      'Your fiscal receipt will arrive in a separate email.',
    ],
  }),
  switchedToCod: (number, total) => ({
    subject: `Order No. ${String(number)}: pay on collection`,
    paragraphs: [
      `You chose to pay for order No. ${String(number)} on collection. You no longer need to pay by card on our site, and the payment deadline in our earlier email no longer applies.`,
      `Amount to pay: ${total}. Pay it in cash or by card at the Nova Poshta branch when you collect the parcel.`,
      "Delivery is paid separately, at Nova Poshta's rates.",
    ],
  }),
  shipped: (number) => ({
    subject: `Order No. ${String(number)} is on its way`,
    paragraphs: [`We have handed order No. ${String(number)} to Nova Poshta.`],
  }),
  waybill: (waybillNumber) => `Waybill number: ${waybillNumber}`,
  pickupPoint: (point) => `Pickup point: ${point}`,
  smsComing: 'Nova Poshta will text you when the parcel arrives.',
  cancelled: (number) => ({
    subject: `Order No. ${String(number)} cancelled`,
    paragraphs: [`Order No. ${String(number)} has been cancelled.`],
  }),
  returned: (number) => ({
    subject: `Return of order No. ${String(number)}`,
    paragraphs: [`We have received the return of order No. ${String(number)}.`],
  }),
  undelivered: (number) => ({
    subject: `Order No. ${String(number)} was not delivered`,
    paragraphs: [
      `Unfortunately, the parcel with order No. ${String(number)} could not be delivered.`,
    ],
  }),
  refunded: (number, amount, method) => ({
    subject: `Refund for order No. ${String(number)}`,
    paragraphs: [
      method === 'provider'
        ? `We have refunded ${amount} to the card you paid for order No. ${String(number)} with.`
        : `We have refunded ${amount} for order No. ${String(number)} by bank transfer.`,
      'Your bank may take a few days to show it.',
    ],
  }),
  excess: (number, amount, cause) => {
    const reason = {
      duplicate: 'the order had already been paid',
      cancelled: 'the order had already been cancelled',
      cod: 'the order had already been switched to cash on delivery',
      other: 'we could not use this payment',
    }[cause];
    return {
      subject: `We are returning your payment for order No. ${String(number)}`,
      paragraphs: [
        `We received ${amount} for order No. ${String(number)}, but ${reason}.`,
        'We are returning the full amount to the card you paid with. You do not need to do anything. Your bank may take a few days to show it.',
        'You will get two fiscal receipts: one for the payment and one for the refund.',
      ],
    };
  },
};

const ru: OrderUpdateTexts = {
  items: 'Товары',
  view: 'Посмотреть заказ',
  guestNoToken:
    'Откройте ссылку в том браузере, где вы оформили заказ, или напишите нам в ответ на это письмо.',
  thanks: 'Спасибо, что выбрали нас!',
  refundComing: (total) =>
    `Мы вернём ${total}. Банку может понадобиться несколько дней, чтобы деньги появились на счёте.`,
  paid: (number, total) => ({
    subject: `Заказ №${String(number)} оплачен`,
    paragraphs: [
      `Мы получили оплату ${total} за заказ №${String(number)} и готовим его к отправке.`,
      'Фискальный чек придёт отдельным письмом.',
    ],
  }),
  switchedToCod: (number, total) => ({
    subject: `Заказ №${String(number)}: оплата при получении`,
    paragraphs: [
      `Вы выбрали оплату при получении для заказа №${String(number)}. Платить картой на сайте больше не нужно, а срок оплаты из предыдущего письма уже не действует.`,
      `Сумма к оплате: ${total}. Оплатите её наличными или картой в отделении Новой почты, когда будете забирать посылку.`,
      'Доставка оплачивается отдельно, по тарифам Новой почты.',
    ],
  }),
  shipped: (number) => ({
    subject: `Заказ №${String(number)} в пути`,
    paragraphs: [`Мы передали заказ №${String(number)} Новой почте.`],
  }),
  waybill: (waybillNumber) => `Номер накладной: ${waybillNumber}`,
  pickupPoint: (point) => `Пункт получения: ${point}`,
  smsComing: 'Новая почта пришлёт SMS, когда посылка прибудет.',
  cancelled: (number) => ({
    subject: `Заказ №${String(number)} отменён`,
    paragraphs: [`Заказ №${String(number)} отменён.`],
  }),
  returned: (number) => ({
    subject: `Возврат заказа №${String(number)}`,
    paragraphs: [`Мы получили возврат заказа №${String(number)}.`],
  }),
  undelivered: (number) => ({
    subject: `Заказ №${String(number)} не доставлен`,
    paragraphs: [`К сожалению, посылку с заказом №${String(number)} не удалось доставить.`],
  }),
  refunded: (number, amount, method) => ({
    subject: `Деньги за заказ №${String(number)} возвращены`,
    paragraphs: [
      method === 'provider'
        ? `Мы вернули ${amount} на карту, которой вы оплатили заказ №${String(number)}.`
        : `Мы вернули ${amount} за заказ №${String(number)} банковским переводом.`,
      'Банку может понадобиться несколько дней, чтобы деньги появились на счёте.',
    ],
  }),
  excess: (number, amount, cause) => {
    const reason = {
      duplicate: 'он уже был оплачен раньше',
      cancelled: 'он уже отменён',
      cod: 'для него уже выбрана оплата при получении',
      other: 'не смогли зачесть эту оплату',
    }[cause];
    return {
      subject: `Возвращаем оплату за заказ №${String(number)}`,
      paragraphs: [
        `Мы получили ${amount} за заказ №${String(number)}, но ${reason}.`,
        'Возвращаем всю сумму на карту, которой вы платили. Делать ничего не нужно. Банку может понадобиться несколько дней, чтобы деньги появились на счёте.',
        'Вы получите два фискальных чека: об оплате и о возврате.',
      ],
    };
  },
};

export const ORDER_UPDATE_TEXTS: Readonly<Record<Locale, OrderUpdateTexts>> = { uk, en, ru };
