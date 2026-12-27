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

We show a network's own logo file, unchanged, or its name (`NETWORK_LOGOS` in
`apps/storefront/src/contact/networks.ts`). To add one: the file in `apps/storefront/public/networks/` and a
line there.

| Network | Shown | Why |
|---|---|---|
| Telegram | logo | From https://telegram.org/press: "Please feel free to use these Telegram logos for article illustrations, graphs, 'forward to Telegram' buttons, etc. Just make sure people understand you're not representing Telegram officially." |
| YouTube | logo | From https://developers.google.com/youtube/terms/branding-guidelines, small-use icons: "Use them as provided without changing their colors." An icon must be at least 12 px tall and link to YouTube, e.g. a channel page. The page is written for programs that use YouTube's API; no other rule could be read. |
| Facebook | name, for now | The files at https://www.meta.com/brand/resources/facebook/logo/ need Meta's terms accepted first, which the shop's owner has to do. "Do not recolor our logo to your own brand colors." At least 16 px wide, with a quarter of its width kept clear. |
| Instagram | name, for now | The same terms: https://www.meta.com/brand/resources/instagram/instagram-brand/ |
| TikTok | name | https://developers.tiktok.com/doc/getting-started-design-guidelines: "You must not use TikTok logos, icons, symbols, or designs without prior written permission from TikTok." |
| Viber | name | https://www.viber.com/en/terms/viber-terms-use/, section 5: its logos may not be used without permission. |
