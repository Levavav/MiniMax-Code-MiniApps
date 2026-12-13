# Calendar Mini App — data model and API contract

This file is the contract between the Node service (`miniapp/node/server.mjs`) and the page
(`miniapp/client/app.js`). Both sides follow it. Times are **local** ISO strings without a zone
(`YYYY-MM-DDTHH:mm`), so the user's own clock decides what "09:00" means; the timezone in the
settings is only a label for the Agent.

## Data model

```js
// settings
{
  timezone: 'Europe/Moscow',   // string, IANA name, used only as a label
  weekStart: 1,                // 1 = Monday ... 7 = Sunday
  workStart: '09:00',          // "HH:mm", the hours the free slots are computed from
  workEnd: '18:00',
  defaultCalendarId: string    // id of the calendar new events go into
}

// calendar
{
  id: string,
  name: string,
  color: string,               // '#rrggbb'
  source: 'local' | 'import',
  hidden: boolean,
  createdAt: string            // ISO timestamp
}

// event
{
  id: string,
  calendarId: string,
  title: string,
  description: string,
  location: string,
  start: string,               // 'YYYY-MM-DDTHH:mm', or 'YYYY-MM-DD' for an all-day event
  end: string,                 // same shape as start
  allDay: boolean,
  rrule: string | null,        // normalised: 'FREQ=WEEKLY;BYDAY=MO'
  exdates: string[],           // ['YYYY-MM-DDTHH:mm'], the single occurrences that were removed
  icsUid: string | null,       // the UID of the imported event
  recurrenceId: string | null, // the occurrence an imported event overrides
  parentId: string | null,     // the event whose occurrence this one replaces
  replaces: string | null,     // the event this local copy replaces as a whole
  excluded: boolean,           // true when this record removes an occurrence
  source: 'local' | 'import',
  overridden: boolean,         // true when a local edit replaced an imported event
  hidden: boolean,
  raw: string | null,          // the original VEVENT text, kept when something was not understood
  briefing: string,            // the preparation the Agent wrote for this event
  briefingAt: string | null,
  createdAt: string,
  updatedAt: string
}
```

`schemaVersion` is `1`. The file in `dataDir` is `calendar.json`:

```json
{ "schemaVersion": 1, "settings": {}, "calendars": [], "events": [] }
```

The service owns all rules. The page never validates anything itself.

## Local overrides

An imported calendar is a mirror: the file stays untouched, and the user's own changes live next to
it. Three shapes of change are stored:

| Shape | Fields | What the user sees |
| --- | --- | --- |
| One occurrence changed | `parentId` = the event, `recurrenceId` = the slot, `overridden: true` | that occurrence with the new values, the rest of the series untouched |
| One occurrence removed | `parentId`, `recurrenceId`, `excluded: true` | that occurrence is gone, the rest of the series stays |
| The whole event replaced | `replaces` = the event, `source: 'local'` | the local copy, the original is not shown any more |

`PATCH /api/events/:id` picks the shape by its body: `scope: 'series'` replaces the whole event,
anything else with `occurrenceStart` changes that one occurrence, anything else changes the event
itself. `DELETE /api/events/:id?occurrence=...` removes one occurrence, without the parameter it
removes the whole event.

A repeating event keeps its own rule in `rrule`; an override of one occurrence never has a rule of
its own, so a single occurrence can never become a series of its own.

## REST endpoints

Every response is JSON except `/api/export`, which returns `text/calendar`. Errors look like
`{ "error": "code", "message": "text for the user" }` with a proper status code (400, 404, 409).

| Method | Path | Body / query | Result |
| --- | --- | --- | --- |
| GET | `/api/state` | — | `{ settings, calendars, events, notice? }` — `events` are the stored events, not the expanded ones |
| GET | `/api/events` | `from`, `to` (`YYYY-MM-DD`), `calendar` (id) | `{ events: [...] }` — **expanded**: repeating events appear once per occurrence, each with `occurrenceId`, `occurrenceStart`, `occurrenceEnd`, `isRecurring` |
| GET | `/api/slots` | `from`, `to` (`YYYY-MM-DD`) | `{ slots: [{ start, end }] }` — free windows inside the working hours, between the events |
| GET | `/api/today` | — | `{ date, events: [...], slots: [...], needsDecision: [...] }` |
| POST | `/api/events` | `{ title, start, end?, allDay?, calendarId?, location?, description?, repeat? }` | `201 { event }` |
| PATCH | `/api/events/:id` | any field above, plus `occurrenceStart` and `scope` | `200 { event }` — on an imported event this creates a local override and keeps the original |
| DELETE | `/api/events/:id` | `occurrence` (query, `YYYY-MM-DDTHH:mm`) | `200 { ok: true }` — an imported event is hidden, a local one is removed |
| POST | `/api/calendars` | `{ name, color? }` | `201 { calendar }` |
| PATCH | `/api/calendars/:id` | `{ name?, color?, hidden? }` | `200 { calendar }` |
| DELETE | `/api/calendars/:id` | — | `200 { ok: true }` — the events of that calendar are removed too |
| PATCH | `/api/settings` | `{ timezone?, weekStart?, workStart?, workEnd?, defaultCalendarId? }` | `200 { settings }` |
| POST | `/api/import` | `{ content? , path? , name? }` — `content` is the text of an `.ics` file, `path` is a file on disk | `{ imported, skipped, warnings: [], calendar }` — an event with `STATUS:CANCELLED` is not imported and is counted in `skipped`; a cancelled occurrence of a series takes its day out of the repeats, like `EXDATE` |
| GET | `/api/export` | `from`, `to` (`YYYY-MM-DD`) | `text/calendar` — the events of the period as a new `.ics` file |
| POST | `/api/prepare` | `{ eventId, occurrenceStart? }` | `200 { requestId }` — starts an Agent turn that prepares the event |
| POST | `/api/prepare/:requestId/cancel` | — | `200 { ok: true }` |
| POST | `/api/import/purge` | — | `200 { ok: true }` — drops every imported calendar and its events, keeps the local ones |
| POST | `/api/reset` | — | `200 { ok: true }` — drops everything, including the local calendars |

`repeat` accepts plain words: `daily`, `every day`, `каждый день`, `weekly`, `every week`,
`каждую неделю`, `every weekday`, `по будням`, `monthly`, `ежемесячно`, `yearly`, `ежегодно`,
`every monday`, `каждый понедельник` (and the other weekday names). The service turns them into a
normalised `rrule`.

## Live updates

`GET /api/events` with `Accept: text/event-stream` is the live channel, the same shape task-board
uses. The service sends `event: state` with the whole state after every change, and
`event: agent` with `{ requestId, state, text }` while an Agent prepares an event. The page
re-reads the state on `focus` and `visibilitychange` as well.

The `state` of an `event: agent` message is `running`, `done`, `error` or `cancelled`. In the
`error` case the `text` carries the reason — for example, when the event was deleted while the
Agent was still working, the briefing has nowhere to go and the service says so instead of
dropping the text silently.

## MCP tools

The endpoint is `/mcp/calendar` (streamable HTTP). The tools are:

| Tool | Arguments |
| --- | --- |
| `list_events` | `from?`, `to?`, `calendar?`, `limit?` — events of a period, expanded |
| `upcoming_events` | `days?` (default 7), `limit?` — the next events plus the free windows between them |
| `add_event` | `title`, `start`, `end?`, `allDay?`, `calendar?`, `location?`, `description?`, `repeat?` |
| `update_event` | `id`, plus any field of `add_event`, plus `occurrence_start?` |
| `remove_event` | `id`, plus `occurrence_start?` |
| `list_calendars` | — |
| `add_calendar` | `name`, `color?` |
| `import_ics` | `path` — a `.ics` file on this machine |
| `export_ics` | `from`, `to` — returns the text of a new `.ics` file |

The Agent sees the same events the page shows. E-mail addresses and phone numbers are masked in
the text the tools return (`a***@b.ru`, `+7***1234567`).

## The page

Four tabs: **Сегодня** (Today), **Неделя / Месяц** (Week / Month), **Календари** (Calendars),
**Настройки** (Settings). The interface is RU/EN through `i18n.js`; every visible string comes
from that dictionary.
