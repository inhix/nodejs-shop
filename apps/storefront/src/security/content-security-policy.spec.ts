import { describe, expect, it } from 'vitest';

import { contentSecurityPolicy } from './content-security-policy';

describe('contentSecurityPolicy', () => {
  it('allows images from this origin only, by default', () => {
    expect(contentSecurityPolicy({ development: false })).toBe(
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' blob: data:; font-src 'self'; object-src 'none'; base-uri 'self'; " +
        "form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests",
    );
  });

  it('adds the given image origins to img-src and nowhere else', () => {
    const policy = contentSecurityPolicy({
      development: false,
      imageOrigins: ['https://media.example.com'],
    });
    expect(policy).toContain("img-src 'self' blob: data: https://media.example.com;");
    // Counted as a plain string: the origin appears once, in img-src.
    expect(policy.split('https://media.example.com')).toHaveLength(2);
    expect(policy).toContain("default-src 'self';");
  });

  // #328: LiqPay's checkout takes a posted form.
  it('adds the given form origins to form-action and nowhere else', () => {
    const policy = contentSecurityPolicy({
      development: false,
      formActionOrigins: ['https://www.liqpay.ua'],
    });
    expect(policy).toContain("form-action 'self' https://www.liqpay.ua;");
    expect(policy.split('https://www.liqpay.ua')).toHaveLength(2);
  });

  it('allows eval and plain http only in development', () => {
    const development = contentSecurityPolicy({ development: true });
    expect(development).toContain("'unsafe-eval'");
    expect(development).not.toContain('upgrade-insecure-requests');
  });
});
