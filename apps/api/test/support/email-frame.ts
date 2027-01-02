import type { EmailFrameSource } from '../../src/notifications/email-frames.service.js';
import type { EmailFrame } from '../../src/notifications/templates/layout.js';

/** What surrounds the emails in tests. In Latin letters: every Cyrillic word is the template's own. */
export const TEST_FRAME: EmailFrame = {
  shopName: 'Shop',
  shopUrl: 'https://shop.example.ua',
  logo: null,
  contacts: { phone: '+380441234567', email: 'help@shop.example.ua', hours: '9:00-18:00' },
};

export const TEST_FRAMES: EmailFrameSource = { frameFor: () => Promise.resolve(TEST_FRAME) };
