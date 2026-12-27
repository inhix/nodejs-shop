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

- Facebook (https://www.meta.com/brand/resources/facebook/logo/): "Do not recolor our logo to your own
  brand colors."
- TikTok (https://developers.tiktok.com/doc/getting-started-design-guidelines): "You must not use TikTok
  logos, icons, symbols, or designs without prior written permission from TikTok." "Don't redraw, recolor,
  or modify them."
- Instagram, YouTube, Viber: no rule on this found on the pages that could be read.
