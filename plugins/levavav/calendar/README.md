# Calendar

A local calendar for MiniMax Code that **mirrors** your `.ics` files and gives the Agent access
to your agenda.

Events arrive by import, not by typing: you export an `.ics` file from Google Calendar, Outlook,
Yandex, Apple Calendar, Linear or Notion and import it here. The Agent reads the same events
through MCP tools, so it can answer "what do I have today", find a free window, create a meeting
from a chat, and gather a briefing from your files before a meeting.

Everything stays on this machine. No account, no server, no outbound request.

## What it is, and what it is not

- **It is a mirror, not a second source of truth.** Imported events are marked as imported and
  are never written back. Editing one creates a **local override** next to it; the original file
  stays exactly as it was. Export always writes a **new** file.
- **It does not replace Google Calendar, Outlook, Yandex or Apple Calendar.** They are better at
  what they do. This one is good at two other things: it is local and offline, and the Agent can
  read it.
- **There is no alarm clock.** MiniMax Code has no reminder for calendar events. A reminder is a
  **cron task for the Agent** (Scheduled Task), which is a separate mechanism and not part of
  this package.
- **The Agent may read your agenda.** That is the point of the package — and it means your
  agenda can reach the model. E-mail addresses and phone numbers are masked in what the Agent
  reads (`a***@b.ru`, `+7***1234567`).

## The page

Four tabs:

- **Today** — the date, the events of the day, the free windows between them, the meetings that
  still need preparation, and the next three events.
- **Week / Month** — a grid with a week/month switch, today highlighted, repeating events
  expanded into single occurrences, and a badge that tells an imported event from your own.
- **Calendars** — the list of calendars with their colour, source and event count; rename,
  recolour, hide, delete; import an `.ics` file; export a period into a new `.ics` file.
- **Settings** — the default calendar, the first day of the week, the timezone label, the
  working hours used for the free windows, "delete everything imported" and "reset".

Every event card has **Prepare** — the Agent reads your files and writes a short briefing for
that meeting — and **To chat**, which puts a summary of the event into the composer.

## Editing one occurrence or the whole series

When you open an event that repeats, the dialog asks what to change: **this event only** or **the
whole series**. The default is the first one.

- **This event only** — a local override is stored next to the imported event and replaces that
  single occurrence. The other occurrences of the series stay exactly as they were, and the file
  the calendar was imported from is never touched.
- **The whole series** — for an imported series this creates a local copy of it and hides the
  original; for your own event it edits the event itself.

Deleting works the same way: one occurrence of a series can be removed while the rest of the
series stays.

## The supported `.ics` subset

Supported: `VEVENT` with `UID`, `SUMMARY`, `DESCRIPTION`, `LOCATION`, `DTSTART`, `DTEND`,
`DURATION`, `RRULE` (`FREQ`, `INTERVAL`, `COUNT`, `UNTIL`, `BYDAY`), `EXDATE` and
`RECURRENCE-ID`; several events per file; folded lines; escaped text; `DATE`, floating and UTC
date-times.

Cancelled events (`STATUS:CANCELLED`) are not imported: they are counted as skipped, so a meeting
the source calendar has cancelled never shows up as a live one. A cancelled occurrence inside a
series (`RECURRENCE-ID` together with `STATUS:CANCELLED`) takes that day out of the repeats, the
same way `EXDATE` does.

Not supported: `VALARM`, `ATTENDEE`, `ORGANIZER`, `FREEBUSY`, `VTIMEZONE` blocks and complex
rules such as `BYMONTHDAY`. These do **not** break the import — the event is kept and the
unsupported part is stored as it was, so nothing of the original file is lost. A `TZID` that
names a zone the system knows is resolved through the system time zone database; an unknown
zone is read as local wall time.

If a file cannot be parsed at all, the local events stay untouched and the file is reported as
skipped.

## Install and open

Install the package in MiniMax Code (package id `calendar`), then open it from the Mini App
entry or with `@` in the composer. Import an `.ics` file in the **Calendars** tab and the
events appear.

## The Agent tools

`list_events`, `upcoming_events`, `add_event`, `update_event`, `remove_event`, `list_calendars`,
`add_calendar`, `import_ics`, `export_ics`.

A plugin Skill (`calendar`) tells the Agent when to answer with the agenda, how to offer a free
window, and how to prepare for a meeting without inventing anything.

## Tested environment

- MiniMax Code 3.1.20 on Windows 11 (x64)
- Node.js 26 in the package runtime
- Verified in the side panel at 1280x720 and at 567 px wide, in the light and the dark theme
- Verified: import of a multi-event `.ics` file with a repeating rule, an excluded date and a moved
  occurrence; creating an event; a repeating event showing up in the next week; editing one
  occurrence of an imported series without touching the rest of it; a restart keeping every event;
  the free windows; and the Agent tools answering over MCP
- Verified: the Agent preparation in the panel against a real model — the run starts, the briefing
  comes back and is stored with the event (checked on 13 December 2026)
- 99 package tests, and the same suite runs from the unpacked release archive

Not verified: the page on macOS, and the import of a file from a real Google or Outlook account
(only hand-written `.ics` files were used).

## Data & access

- **Files written:** one JSON file with the calendar state, in the plugin's own data directory
  (`calendar.json`, plus a `.bak` copy and a temporary file during the write). The write is
  atomic: a temporary file in the same directory, then a rename. The exact location of the data
  directory is owned by the Host and is not documented.
- **Files read:** the `.ics` file the user names, when the user asks the Agent to import it
  (`import_ics`) or imports it through the page. Only files with the `.ics` extension are read,
  up to 8 MiB. This relies on the user naming the path; there is no Host API for browsing files.
  The package never reads any other file of the Host.
- **Files read for a meeting briefing:** when the user presses **Prepare**, the Agent is started
  on that event with access to files, a shell and MCP, and it reads the workspace files it
  needs to prepare the briefing. That is the Agent's own access, not the package's.
- **Network hosts:** none. The package makes no outbound request and calls no Connector.
- **Processes spawned:** none.
- **Agent turns:** one per **Prepare** press, and none otherwise. The turn runs in the Mini App's
  own session, receives the title, time, place and description of the event, and writes a short
  briefing that is stored with the event and shown on its card. The user can stop it at any time.
- **Conversations read:** none. The package never lists or reads the user's conversations.
- **Tools and Connectors called:** none by the package itself. The Agent turn may use the
  workspace files, a shell and the MCP tools of the host.
- **Microphone, camera, notifications:** not used.
- **Host navigation read:** not used.
- **File extensions handled:** `.ics` (import and export).
- **Where the state is stored:** in the plugin's private data directory, created and owned by the
  Host. Nothing leaves this machine.

## License

MIT
