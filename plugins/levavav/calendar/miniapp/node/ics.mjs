/*
 * The calendar engine: local date maths, the RFC 5545 subset we understand and
 * the expansion of repeating events.
 *
 * Everything here is free of DOM and of file system access, so the test suite
 * can load it directly. The Node service imports it; the page does not.
 *
 * Times are kept as local wall clock strings ('YYYY-MM-DDTHH:mm'), because the
 * user reads them on their own clock. An all-day event keeps the date only
 * ('YYYY-MM-DD'), so it does not drift across a time zone.
 */

/** The days of the week, as RFC 5545 names them. */
export const WEEKDAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/** The same days, by their index in the week that starts on Monday. */
export const WEEKDAY_NAMES = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

/** How many occurrences one event may produce for one request. */
export const MAX_OCCURRENCES = 500;

/** How far ahead one event may be expanded, in days. */
export const MAX_RANGE_DAYS = 800;

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * @param {number} value
 * @returns {string}
 */
function pad2(value) {
  return String(value).padStart(2, '0');
}

/**
 * @param {number} value
 * @returns {string}
 */
function pad4(value) {
  return String(value).padStart(4, '0');
}

/**
 * The local date of a Date object, as 'YYYY-MM-DD'.
 * @param {Date} [date]
 * @returns {string}
 */
export function localDateKey(date) {
  const value = date instanceof Date ? date : new Date();
  return `${pad4(value.getFullYear())}-${pad2(value.getMonth() + 1)}-${pad2(value.getDate())}`;
}

/**
 * The local date and time of a Date object, as 'YYYY-MM-DDTHH:mm'.
 * @param {Date} [date]
 * @returns {string}
 */
export function localIso(date) {
  const value = date instanceof Date ? date : new Date();
  return `${localDateKey(value)}T${pad2(value.getHours())}:${pad2(value.getMinutes())}`;
}

/**
 * The date part of a local ISO string.
 * @param {string} iso
 * @returns {string}
 */
export function isoDateKey(iso) {
  return typeof iso === 'string' ? iso.slice(0, 10) : '';
}

/**
 * The time part of a local ISO string, as 'HH:mm'.
 * @param {string} iso
 * @returns {string}
 */
export function isoTimePart(iso) {
  if (typeof iso !== 'string') return '00:00';
  const at = iso.indexOf('T');
  return at === -1 ? '00:00' : iso.slice(at + 1, at + 6);
}

/**
 * Whether the string is a date we can work with.
 * @param {string} value
 * @returns {boolean}
 */
export function isValidDateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(year, month - 1, day);
  return probe.getFullYear() === year && probe.getMonth() === month - 1 && probe.getDate() === day;
}

/**
 * Whether the string is a local date and time we can work with.
 * @param {string} value
 * @returns {boolean}
 */
export function isValidLocalIso(value) {
  if (typeof value !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return false;
  return isValidDateKey(value.slice(0, 10)) && value.slice(11, 13) <= '23' && value.slice(14, 16) <= '59';
}

/**
 * Whether the string is a month we can work with.
 * @param {string} value
 * @returns {boolean}
 */
export function isValidMonthKey(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}$/.test(value) && Number(value.slice(5, 7)) >= 1 && Number(value.slice(5, 7)) <= 12;
}

/**
 * A local Date from a 'YYYY-MM-DDTHH:mm' string. A date without a time is the
 * start of that day.
 * @param {string} iso
 * @returns {Date}
 */
export function parseLocalIso(iso) {
  const dateKey = isoDateKey(iso);
  const timeKey = isoTimePart(iso);
  const [year, month, day] = dateKey.split('-').map(Number);
  const [hour, minute] = timeKey.split(':').map(Number);
  return new Date(year, (month || 1) - 1, day || 1, hour || 0, minute || 0, 0, 0);
}

/**
 * The local date and time of a Date object, as a Date.
 * @param {string} dateKey
 * @param {string} timeKey
 * @returns {Date}
 */
export function dateAt(dateKey, timeKey) {
  const [year, month, day] = dateKey.split('-').map(Number);
  const [hour, minute] = String(timeKey || '00:00').split(':').map(Number);
  return new Date(year, (month || 1) - 1, day || 1, hour || 0, minute || 0, 0, 0);
}

/**
 * The date and time of a date and a time, as a local ISO string.
 * @param {string} dateKey
 * @param {string} timeKey
 * @returns {string}
 */
export function combineDateAndTime(dateKey, timeKey) {
  return `${dateKey}T${String(timeKey || '00:00').slice(0, 5)}`;
}

/**
 * The same date, some days later. The time of day stays the same, so a meeting
 * at 09:00 stays at 09:00 across the end of daylight saving.
 * @param {string} dateKey
 * @param {number} days
 * @returns {string}
 */
export function addDays(dateKey, days) {
  const [year, month, day] = dateKey.split('-').map(Number);
  const probe = new Date(year, month - 1, day + Math.trunc(days));
  return localDateKey(probe);
}

/**
 * The same date, some months later. The 31st of a short month moves to the last
 * day of that month.
 * @param {string} dateKey
 * @param {number} months
 * @returns {string}
 */
export function addMonths(dateKey, months) {
  const [year, month, day] = dateKey.split('-').map(Number);
  const probe = new Date(year, month - 1 + Math.trunc(months), 1);
  const lastDay = new Date(probe.getFullYear(), probe.getMonth() + 1, 0).getDate();
  probe.setDate(Math.min(day, lastDay));
  return localDateKey(probe);
}

/**
 * The same date, some years later.
 * @param {string} dateKey
 * @param {number} years
 * @returns {string}
 */
export function addYears(dateKey, years) {
  const [year, month, day] = dateKey.split('-').map(Number);
  const probe = new Date(year + Math.trunc(years), month - 1, 1);
  const lastDay = new Date(probe.getFullYear(), probe.getMonth() + 1, 0).getDate();
  probe.setDate(Math.min(day, lastDay));
  return localDateKey(probe);
}

/**
 * The number of whole days between two dates.
 * @param {string} from
 * @param {string} to
 * @returns {number}
 */
export function daysBetween(from, to) {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  const a = Date.UTC(fy, fm - 1, fd);
  const b = Date.UTC(ty, tm - 1, td);
  return Math.round((b - a) / 86400000);
}

/**
 * The first day of the week that holds the given date.
 * @param {string} dateKey
 * @param {number} weekStart 1 = Monday ... 7 = Sunday
 * @returns {string}
 */
export function startOfWeek(dateKey, weekStart) {
  const start = clamp(Math.trunc(weekStart) || 1, 1, 7);
  const [year, month, day] = dateKey.split('-').map(Number);
  const probe = new Date(year, month - 1, day);
  const weekday = probe.getDay() === 0 ? 7 : probe.getDay();
  const offset = (weekday - start + 7) % 7;
  probe.setDate(probe.getDate() - offset);
  return localDateKey(probe);
}

/**
 * The number of the weekday, where Monday is 1 and Sunday is 7.
 * @param {string} dateKey
 * @returns {number}
 */
export function weekdayNumber(dateKey) {
  const [year, month, day] = dateKey.split('-').map(Number);
  const probe = new Date(year, month - 1, day);
  return probe.getDay() === 0 ? 7 : probe.getDay();
}

/**
 * The whole minutes between two local ISO strings.
 * @param {string} from
 * @param {string} to
 * @returns {number}
 */
export function minutesBetween(from, to) {
  return Math.round((parseLocalIso(to).getTime() - parseLocalIso(from).getTime()) / 60000);
}

/**
 * The time of day of a local ISO string, shifted by some minutes.
 * @param {string} iso
 * @param {number} minutes
 * @returns {string}
 */
export function shiftTime(iso, minutes) {
  const date = parseLocalIso(iso);
  date.setMinutes(date.getMinutes() + Math.trunc(minutes));
  return localIso(date);
}

/**
 * The offset of a time zone at a moment, in milliseconds.
 * @param {Date} date
 * @param {string} timeZone
 * @returns {number}
 */
function zoneOffsetMs(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  /** @type {Record<string, string>} */
  const read = {};
  for (const part of parts) read[part.type] = part.value;
  const asUtc = Date.UTC(
    Number(read.year),
    Number(read.month) - 1,
    Number(read.day),
    Number(read.hour) % 24,
    Number(read.minute),
    Number(read.second),
  );
  return asUtc - date.getTime();
}

/**
 * The moment of a wall clock time in a named time zone.
 * @param {number} year
 * @param {number} month
 * @param {number} day
 * @param {number} hour
 * @param {number} minute
 * @param {string} timeZone
 * @returns {Date | null}
 */
function wallTimeInZone(year, month, day, hour, minute, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  try {
    const first = zoneOffsetMs(new Date(guess), timeZone);
    let stamp = guess - first;
    const second = zoneOffsetMs(new Date(stamp), timeZone);
    if (second !== first) stamp = guess - second;
    return new Date(stamp);
  } catch {
    return null;
  }
}

/**
 * Whether a time zone name is one the system knows.
 * @param {string} timeZone
 * @returns {boolean}
 */
export function isKnownTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Unfolds the lines of an .ics file. A line that starts with a space or a tab
 * belongs to the line before it.
 * @param {string} text
 * @returns {string[]}
 */
export function unfold(text) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  /** @type {string[]} */
  const out = [];
  for (const line of lines) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && out.length) {
      out[out.length - 1] += line.slice(1);
      continue;
    }
    out.push(line);
  }
  return out;
}

/**
 * One content line of an .ics file, split into its name, its parameters and its
 * value.
 * @param {string} line
 * @returns {{ name: string, params: Record<string, string>, value: string } | null}
 */
export function parseContentLine(line) {
  const trimmed = String(line ?? '');
  if (!trimmed) return null;
  let colon = -1;
  let quoted = false;
  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index];
    if (char === '"') quoted = !quoted;
    else if (char === ':' && !quoted) {
      colon = index;
      break;
    }
  }
  if (colon === -1) return null;
  const head = trimmed.slice(0, colon);
  const value = trimmed.slice(colon + 1);
  const parts = head.split(';');
  const name = parts[0].trim().toUpperCase();
  /** @type {Record<string, string>} */
  const params = {};
  for (const part of parts.slice(1)) {
    const at = part.indexOf('=');
    if (at === -1) continue;
    const key = part.slice(0, at).trim().toUpperCase();
    let paramValue = part.slice(at + 1).trim();
    if (paramValue.startsWith('"') && paramValue.endsWith('"') && paramValue.length > 1) {
      paramValue = paramValue.slice(1, -1);
    }
    params[key] = paramValue;
  }
  return { name, params, value };
}

/**
 * The value of an .ics text field, with the escapes undone.
 * @param {string} value
 * @returns {string}
 */
export function unescapeText(value) {
  return String(value ?? '')
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\');
}

/**
 * The text of an .ics field, with the escapes applied.
 * @param {string} value
 * @returns {string}
 */
export function escapeText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

/**
 * A date and time of an .ics file, as a local ISO string.
 * @param {string} value
 * @param {Record<string, string>} params
 * @returns {{ iso: string, allDay: boolean, dateKey: string } | null}
 */
export function parseIcsDate(value, params) {
  const raw = String(value ?? '').trim();
  if (/^\d{8}$/.test(raw)) {
    const year = Number(raw.slice(0, 4));
    const month = Number(raw.slice(4, 6));
    const day = Number(raw.slice(6, 8));
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const dateKey = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
    return { iso: dateKey, allDay: true, dateKey };
  }
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(raw);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, zulu] = match;
  if (zulu) {
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)));
    return { iso: localIso(date), allDay: false, dateKey: localDateKey(date) };
  }
  const timeZone = params && typeof params.TZID === 'string' ? params.TZID : '';
  if (timeZone && isKnownTimeZone(timeZone)) {
    const date = wallTimeInZone(Number(year), Number(month), Number(day), Number(hour), Number(minute), timeZone);
    if (date) return { iso: localIso(date), allDay: false, dateKey: localDateKey(date) };
  }
  const dateKey = `${year}-${month}-${day}`;
  return { iso: `${dateKey}T${hour}:${minute}`, allDay: false, dateKey };
}

/**
 * A duration of an .ics file, in minutes.
 * @param {string} value
 * @returns {number | null}
 */
export function parseDuration(value) {
  const raw = String(value ?? '').trim().toUpperCase();
  const match = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(raw);
  if (!match || raw === 'P') return null;
  const [, sign, weeks, days, hours, minutes, seconds] = match;
  if (!weeks && !days && !hours && !minutes && !seconds) return null;
  const total =
    Number(weeks || 0) * 7 * 24 * 60 +
    Number(days || 0) * 24 * 60 +
    Number(hours || 0) * 60 +
    Number(minutes || 0) +
    Math.round(Number(seconds || 0) / 60);
  return sign === '-' ? -total : total;
}

/**
 * A repeating rule, split into the parts we understand.
 * @param {string} value
 * @returns {{ freq: string, interval: number, count: number | null, until: string | null, byday: string[], supported: boolean, reason: string }}
 */
export function parseRrule(value) {
  const raw = String(value ?? '').trim();
  /** @type {Record<string, string>} */
  const parts = {};
  for (const chunk of raw.split(';')) {
    const at = chunk.indexOf('=');
    if (at === -1) continue;
    parts[chunk.slice(0, at).trim().toUpperCase()] = chunk.slice(at + 1).trim();
  }
  const freq = String(parts.FREQ || '').toUpperCase();
  const known = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];
  const rule = {
    freq,
    interval: Math.max(1, Number(parts.INTERVAL || 1) || 1),
    count: parts.COUNT ? Math.max(1, Number(parts.COUNT) || 1) : null,
    until: null,
    byday: [],
    supported: false,
    reason: '',
  };
  if (!known.includes(freq)) {
    rule.reason = `the rule uses FREQ=${freq || '?'}, which the calendar does not expand`;
    return rule;
  }
  const extras = Object.keys(parts).filter((key) => !['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY'].includes(key));
  if (extras.length) {
    rule.reason = `the rule uses ${extras.join(', ')}, which the calendar does not expand`;
    return rule;
  }
  if (parts.BYDAY) {
    for (const day of parts.BYDAY.split(',')) {
      const code = day.trim().toUpperCase();
      if (!WEEKDAY_CODES.includes(code)) {
        rule.reason = `the rule uses BYDAY=${code}, which the calendar does not expand`;
        return rule;
      }
      rule.byday.push(code);
    }
  }
  if (parts.UNTIL) {
    const until = parseIcsDate(parts.UNTIL, {});
    rule.until = until ? until.iso : null;
    if (!until) {
      rule.reason = 'the rule has an UNTIL date the calendar cannot read';
      return rule;
    }
  }
  rule.supported = true;
  return rule;
}

/**
 * The rule of an event, written the way we store it.
 * @param {string} value
 * @returns {string | null}
 */
export function normalizeRrule(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const rule = parseRrule(raw);
  if (!rule.supported) return raw.toUpperCase();
  const parts = [`FREQ=${rule.freq}`];
  if (rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.byday.length) parts.push(`BYDAY=${rule.byday.join(',')}`);
  if (rule.count) parts.push(`COUNT=${rule.count}`);
  if (rule.until) parts.push(`UNTIL=${rule.until.replace(/[-:]/g, '').replace('T', 'T')}`);
  return parts.join(';');
}

/**
 * The days of the week a rule touches, as numbers where Monday is 1.
 * @param {ReturnType<typeof parseRrule>} rule
 * @param {number} startWeekday
 * @returns {number[]}
 */
function ruleWeekdays(rule, startWeekday) {
  if (!rule.byday.length) return [startWeekday];
  return rule.byday.map((code) => {
    const index = WEEKDAY_CODES.indexOf(code);
    return index === 0 ? 7 : index;
  });
}

/**
 * The start of the week that holds a date, where Monday is the first day.
 * @param {string} dateKey
 * @returns {string}
 */
function weekAnchor(dateKey) {
  return startOfWeek(dateKey, 1);
}

/**
 * Every occurrence of one event inside a period.
 *
 * A rule we cannot expand leaves the event as it is: it appears once, at its
 * own start, and the raw rule stays in the event for the Agent to read.
 *
 * @param {{
 *   id: string,
 *   start: string,
 *   end: string,
 *   allDay: boolean,
 *   rrule?: string | null,
 *   exdates?: string[],
 * }} event
 * @param {string} from the first day of the period, 'YYYY-MM-DD'
 * @param {string} to the last day of the period, 'YYYY-MM-DD'
 * @returns {{ start: string, end: string, occurrenceId: string, isRecurring: boolean }[]}
 */
export function expandEvent(event, from, to) {
  const startIso = event.start;
  const durationMs = Math.max(0, parseLocalIso(event.end).getTime() - parseLocalIso(startIso).getTime());
  const startDate = isoDateKey(startIso);
  const timeKey = isoTimePart(startIso);
  const single = {
    start: startIso,
    end: event.end,
    occurrenceId: `${event.id}::${startIso}`,
    isRecurring: false,
  };
  const rule = event.rrule ? parseRrule(event.rrule) : null;
  if (!rule || !rule.supported) {
    return withinRange(single, from, to) ? [single] : [];
  }

  const fromDate = from;
  const toDate = to;
  const excluded = new Set((event.exdates || []).map((value) => isoDateKey(value)));
  /** @type {{ start: string, end: string, occurrenceId: string, isRecurring: boolean }[]} */
  const found = [];
  let produced = 0;
  let guard = 0;

  const push = (dateKey) => {
    if (dateKey < startDate) return;
    if (excluded.has(dateKey)) return;
    if (produced >= MAX_OCCURRENCES) return;
    produced += 1;
    const iso = event.allDay ? dateKey : combineDateAndTime(dateKey, timeKey);
    const endDate = new Date(parseLocalIso(iso).getTime() + durationMs);
    found.push({
      start: iso,
      end: event.allDay ? addDays(dateKey, Math.max(1, Math.round(durationMs / 86400000))) : localIso(endDate),
      occurrenceId: `${event.id}::${iso}`,
      isRecurring: true,
    });
  };

  const stop = () => {
    if (rule.count && produced >= rule.count) return true;
    if (rule.until && found.length && found[found.length - 1].start > rule.until) return true;
    return false;
  };

  if (rule.freq === 'DAILY') {
    let index = 0;
    for (;;) {
      const dateKey = addDays(startDate, index * rule.interval);
      if (dateKey > toDate) break;
      if (rule.until && dateKey > isoDateKey(rule.until)) break;
      push(dateKey);
      if (stop()) break;
      index += 1;
      if (++guard > MAX_OCCURRENCES * 4) break;
    }
  } else if (rule.freq === 'WEEKLY') {
    const weekdays = ruleWeekdays(rule, weekdayNumber(startDate));
    const anchor = weekAnchor(startDate);
    let week = 0;
    for (;;) {
      const weekStart = addDays(anchor, week * rule.interval * 7);
      if (weekStart > toDate) break;
      if (rule.until && weekStart > isoDateKey(rule.until)) break;
      const ordered = [...weekdays].sort((a, b) => a - b);
      for (const weekday of ordered) {
        const offset = (weekday - 1 + 7) % 7;
        const dateKey = addDays(weekStart, offset);
        if (dateKey < startDate) continue;
        if (dateKey > toDate) continue;
        if (rule.until && dateKey > isoDateKey(rule.until)) continue;
        push(dateKey);
        if (stop()) break;
      }
      if (stop()) break;
      week += 1;
      if (++guard > MAX_OCCURRENCES * 4) break;
    }
  } else if (rule.freq === 'MONTHLY') {
    let index = 0;
    for (;;) {
      const dateKey = addMonths(startDate, index * rule.interval);
      if (dateKey > toDate) break;
      if (rule.until && dateKey > isoDateKey(rule.until)) break;
      if (rule.byday.length) {
        const year = Number(dateKey.slice(0, 4));
        const month = Number(dateKey.slice(5, 7));
        const daysInMonth = new Date(year, month, 0).getDate();
        for (let day = 1; day <= daysInMonth; day += 1) {
          const probe = `${dateKey.slice(0, 7)}-${pad2(day)}`;
          if (!ruleWeekdays(rule, weekdayNumber(probe)).includes(weekdayNumber(probe))) continue;
          push(probe);
          if (stop()) break;
        }
      } else {
        push(dateKey);
      }
      if (stop()) break;
      index += 1;
      if (++guard > MAX_OCCURRENCES * 4) break;
    }
  } else if (rule.freq === 'YEARLY') {
    let index = 0;
    for (;;) {
      const dateKey = addYears(startDate, index * rule.interval);
      if (dateKey > toDate) break;
      if (rule.until && dateKey > isoDateKey(rule.until)) break;
      if (rule.byday.length) {
        const year = Number(dateKey.slice(0, 4));
        const month = Number(dateKey.slice(5, 7));
        const daysInMonth = new Date(year, month, 0).getDate();
        for (let day = 1; day <= daysInMonth; day += 1) {
          const probe = `${dateKey.slice(0, 7)}-${pad2(day)}`;
          if (!ruleWeekdays(rule, weekdayNumber(probe)).includes(weekdayNumber(probe))) continue;
          push(probe);
          if (stop()) break;
        }
      } else {
        push(dateKey);
      }
      if (stop()) break;
      index += 1;
      if (++guard > MAX_OCCURRENCES * 4) break;
    }
  }

  return found.filter((item) => withinRange(item, from, to));
}

/**
 * Whether an occurrence touches the period.
 * @param {{ start: string, end: string }} item
 * @param {string} from
 * @param {string} to
 * @returns {boolean}
 */
export function withinRange(item, from, to) {
  const lastDay = isoDateKey(item.end) || isoDateKey(item.start);
  const firstDay = isoDateKey(item.start);
  if (!firstDay) return false;
  if (firstDay > to) return false;
  if (lastDay < from) return false;
  return true;
}

/**
 * The parts of an .ics file that we do not understand. They are kept as they
 * are, so nothing of the original file is lost.
 * @param {Record<string, string[]>} properties
 * @returns {string[]}
 */
export function unsupportedParts(properties) {
  const known = new Set([
    'UID',
    'SUMMARY',
    'DESCRIPTION',
    'LOCATION',
    'DTSTART',
    'DTEND',
    'DURATION',
    'RRULE',
    'EXDATE',
    'RECURRENCE-ID',
  ]);
  const out = [];
  for (const name of Object.keys(properties)) {
    if (known.has(name)) continue;
    out.push(name);
  }
  return out;
}

/**
 * The .ics file of a set of events, written by us.
 * @param {{
 *   uid: string,
 *   title: string,
 *   description?: string,
 *   location?: string,
 *   start: string,
 *   end: string,
 *   allDay?: boolean,
 *   rrule?: string | null,
 * }[]} events
 * @returns {string}
 */
export function buildIcs(events) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//MiniMax Code//Calendar//EN',
    'CALSCALE:GREGORIAN',
  ];
  for (const event of events) {
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${event.uid}`);
    lines.push(`DTSTAMP:${stampFor(new Date())}`);
    lines.push(`SUMMARY:${escapeText(event.title)}`);
    if (event.description) lines.push(`DESCRIPTION:${escapeText(event.description)}`);
    if (event.location) lines.push(`LOCATION:${escapeText(event.location)}`);
    if (event.allDay) {
      lines.push(`DTSTART;VALUE=DATE:${event.start.replace(/-/g, '')}`);
      lines.push(`DTEND;VALUE=DATE:${event.end.replace(/-/g, '')}`);
    } else {
      lines.push(`DTSTART:${icsStamp(event.start)}`);
      lines.push(`DTEND:${icsStamp(event.end)}`);
    }
    if (event.rrule) lines.push(`RRULE:${event.rrule}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Время в формате .ics: YYYYMMDDTHHMMSS. Если секунд не было, они дописываются.
 * @param {string} iso
 * @returns {string}
 */
function icsStamp(iso) {
  const compact = String(iso ?? '').replace(/[-:]/g, '');
  if (compact.length === 13) return `${compact}00`;
  return compact;
}

/**
 * The current moment, as the .ics file wants it.
 * @param {Date} date
 * @returns {string}
 */
function stampFor(date) {
  return `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}T${pad2(date.getUTCHours())}${pad2(
    date.getUTCMinutes(),
  )}${pad2(date.getUTCSeconds())}Z`;
}

/**
 * A plain word that says how often an event repeats, turned into a rule.
 * @param {string} text
 * @returns {string | null}
 */
export function parseRepeatWords(text) {
  const raw = String(text ?? '').trim().toLowerCase();
  if (!raw) return null;
  const weekdays = [
    ['monday', 'MO'],
    ['tuesday', 'TU'],
    ['wednesday', 'WE'],
    ['thursday', 'TH'],
    ['friday', 'FR'],
    ['saturday', 'SA'],
    ['sunday', 'SU'],
  ];
  const names = [
    ['понедельник', 'MO'],
    ['вторник', 'TU'],
    ['среда', 'WE'],
    ['среду', 'WE'],
    ['четверг', 'TH'],
    ['пятница', 'FR'],
    ['пятницу', 'FR'],
    ['суббота', 'SA'],
    ['субботу', 'SA'],
    ['воскресенье', 'SU'],
    ['воскресенье', 'SU'],
  ];
  for (const [word, code] of [...weekdays, ...names]) {
    if (raw.includes(word)) return `FREQ=WEEKLY;BYDAY=${code}`;
  }
  if (raw.includes('будн') || raw.includes('weekday')) return 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
  if (raw.includes('day') || raw.includes('день') || raw.includes('дн')) return 'FREQ=DAILY';
  if (raw.includes('week') || raw.includes('недел')) return 'FREQ=WEEKLY';
  if (raw.includes('month') || raw.includes('месяц')) return 'FREQ=MONTHLY';
  if (raw.includes('year') || raw.includes('год')) return 'FREQ=YEARLY';
  return null;
}
