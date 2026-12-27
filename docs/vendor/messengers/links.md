# Links that open a chat with the shop

Read on 2026-12-27.

## Telegram

https://core.telegram.org/api/links#public-username-links

- `t.me/<username>?text=<draft_text>&profile`. `draft_text`, optional: "UTF-8 text to pre-enter into the text
  input bar, if the user can write in the chat."
- Username (https://core.telegram.org/method/account.checkUsername): "Accepted characters: A-z
  (case-insensitive), 0-9 and underscores." "Length: 5-32 characters."

## Viber

https://developers.viber.com/docs/tools/deep-links/ describes links to bots only (`viber://pa?chatURI=…`).

**Unclear in the docs:** the link to an ordinary phone number that we use, `viber://chat?number=%2B380…`, is
not described there, and Viber's help pages could not be read. To try before launch, on Android, an iPhone
and a computer, with and without the app (#685). Whether a text can be prefilled is not described either,
so we send none.

## Logos (for the shop's pages)

All six are drawn from [Simple Icons](https://simpleicons.org) 16.42.0, in the shop's text colour
(`NETWORK_ICONS` in `apps/storefront/src/contact/network-icons.ts`). The drawings are CC0. The logos stay their
owners' trademarks: Simple Icons asks its users to follow each brand's rules and get the permissions they need.

The shop's owner chose this on 2026-12-27, knowing the rules below, because the icons only lead to the shop's
own pages. If a network objects, delete its line in that file: its name is shown instead.

| Network | What its rules say |
|---|---|
| Telegram | https://telegram.org/press: "Please feel free to use these Telegram logos for article illustrations, graphs, 'forward to Telegram' buttons, etc. Just make sure people understand you're not representing Telegram officially." |
| YouTube | https://developers.google.com/youtube/terms/branding-guidelines, for programs that use its API: "Use them as provided without changing their colors." |
| Facebook | https://www.meta.com/brand/resources/facebook/logo/: "Do not recolor our logo to your own brand colors." |
| Instagram | https://www.meta.com/brand/resources/instagram/instagram-brand/: use only the files from there. |
| TikTok | https://developers.tiktok.com/doc/getting-started-design-guidelines: "You must not use TikTok logos, icons, symbols, or designs without prior written permission from TikTok." |
| Viber | https://www.viber.com/en/terms/viber-terms-use/, section 5: its logos may not be used without permission. |
