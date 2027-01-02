# 0057. Requests to staff, and alerts about them in Telegram

- Status: Accepted
- Date: 2027-01-02

## Context

A customer's message goes to a mailbox (ADR 0049). Nobody sees there whether a colleague is already answering, and
nobody is told when a message waits. Later steps of #620 add calls back and a chat, which are worth little if staff
hear of them an hour later.

## Decision

**One table, `support_requests`, for everything that waits for staff,** whatever a customer sent. It holds the kind,
who took it and whether it is done: `waiting`, `taken`, `done`. What was sent stays in the table of its kind, which
the request points to, and its deletion takes the request along. The older version, which knows no requests, can
therefore still store messages.

**All staff may work with requests** (`support:write`). Taking over from a colleague is allowed; the version stops two
people from taking the same one unawares. The audit log holds who changed what, never the contents.

**Alerts go to one Telegram group of the staff, and only tell.** They have a button that opens the request in the
admin. Nobody answers from Telegram, so the bot reads nothing. An alert says what came in and the order number the
customer typed, never their name, contacts or words: Telegram is another company, and a phone shows alerts on a
locked screen.

**Through the outbox and the queue,** as all side effects. The client is our own, behind `StaffMessenger`. Temporary
failures are retried; a wrong token or group is reported once per alert and not retried.

**One reminder, ten minutes after nobody took a request,** in opening hours only, in the group and by email. What came
in at night is due ten minutes after opening. One reminder covers all that wait, so a morning does not begin with
twenty alerts. The email is sent even when Telegram works, because nobody can know whether a group was read.

**Opening hours are a setting of their own** (a time for each weekday, days off), because the free text of the contacts
page cannot be computed with. While the shop is closed, alerts arrive without a sound. Without hours the shop
counts as always open.

**Off without settings.** With the bot's token but no group, the worker starts and says in its log that alerts are off:
the token is needed first, to find the group.

## Consequences

- If Telegram's answer is lost, an alert may arrive twice. Better than not at all.
- A group that becomes a supergroup changes its ID. The worker follows it until it restarts and logs the new one.
- If Telegram refuses a button, as it may for an address of one's own computer, the alert is sent without it.
- Messages from before this change count as done: they were answered from the mailbox.
- Requests go with their messages after 90 days.

## Alternatives considered

- **Status columns on `support_messages`:** simpler today, but calls and chats would each need the same again, and
  one list over three tables.
- **Answering from Telegram:** customers' words and contacts would be at another company, and nobody could tell which
  colleague wrote.
- **Viber or web push:** Viber's bots for business cost money; push needs each person to allow it on each device.
- **Email only:** it is there as the backup, but is not read within minutes.
- **A Telegram library:** the shop needs one call, two more for the setup.
