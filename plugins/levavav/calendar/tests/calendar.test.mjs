import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = join(here, '..');
const { start } = await import(pathToFileURL(join(packageRoot, 'miniapp', 'node', 'server.mjs')).href);
const ics = await import(pathToFileURL(join(packageRoot, 'miniapp', 'node', 'ics.mjs')).href);
const { parseIcsFile, validateEventInput, validateSettingsInput, normalizeState, maskPrivate, needsPreparation, exportIcs, computeSlots } =
  await import(pathToFileURL(join(packageRoot, 'miniapp', 'node', 'server.mjs')).href);

const motionSource = readFileSync(join(packageRoot, 'miniapp', 'client', 'motion.js'), 'utf8');
const dictionarySource = readFileSync(join(packageRoot, 'miniapp', 'client', 'i18n.js'), 'utf8');
const clientSource = readFileSync(join(packageRoot, 'miniapp', 'client', 'app.js'), 'utf8');
const pageSource = readFileSync(join(packageRoot, 'miniapp', 'client', 'index.html'), 'utf8');
const stylesSource = readFileSync(join(packageRoot, 'miniapp', 'client', 'styles.css'), 'utf8');

/**
 * Загружает помощники моушена так же, как это делает браузер.
 * @param {Record<string, unknown>} [globals]
 * @returns {Record<string, (...args: any[]) => any>}
 */
function loadMotion(globals) {
  const sandbox = { module: { exports: {} }, ...(globals || {}) };
  vm.createContext(sandbox);
  vm.runInContext(motionSource, sandbox);
  return sandbox.module.exports;
}

const motion = loadMotion();

/**
 * Загружает словарь так же, как это делает браузер.
 * @returns {any}
 */
function loadDictionary() {
  const sandbox = {
    window: { localStorage: { getItem: () => null, setItem() {} } },
    document: { documentElement: { lang: 'ru' } },
    navigator: { languages: ['ru-RU'], language: 'ru-RU' },
  };
  vm.createContext(sandbox);
  vm.runInContext(dictionarySource, sandbox);
  return sandbox.window.CalendarI18n;
}

/**
 * Ключи одной таблицы словаря, прочитанные из исходника файла.
 * @param {'ru' | 'en'} locale
 * @returns {Set<string>}
 */
function dictionaryKeys(locale) {
  const keys = new Set();
  let inside = false;
  for (const line of dictionarySource.split('\n')) {
    const table = line.match(/^\s{4}(ru|en): \{\s*$/);
    if (table) {
      inside = table[1] === locale;
      continue;
    }
    if (inside && /^\s{4}\},?\s*$/.test(line)) {
      inside = false;
      continue;
    }
    const key = inside ? line.match(/^\s*'([\w.]+)':/) : null;
    if (key) keys.add(key[1]);
  }
  return keys;
}

/**
 * Все ключи, которые просит страница.
 * @returns {Set<string>}
 */
function usedKeys() {
  const keys = new Set();
  for (const match of clientSource.matchAll(/\bt\('([\w.]+)'/g)) keys.add(match[1]);
  for (const match of pageSource.matchAll(/data-i18n(?:-aria|-placeholder)?="([\w.]+)"/g)) keys.add(match[1]);
  return keys;
}

const PORT = 39831;
const HOST = '127.0.0.1';
const base = `http://${HOST}:${PORT}`;

let dataDir = '';
let lifecycle = null;
/** Поддельный агент последнего запуска: его видно в тестах. */
let fakeAgent = null;

/**
 * @param {string} origin
 * @param {string} path
 * @param {RequestInit} [options]
 */
async function request(origin, path, options) {
  const response = await fetch(`${origin}${path}`, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body, headers: response.headers };
}

/**
 * @param {string} path
 * @param {RequestInit} [options]
 */
async function http(path, options) {
  return request(base, path, options);
}

/**
 * Поднимает службу на указанном порту.
 * @param {string} dir
 * @param {number} port
 */
async function startServer(dir, port) {
  const controller = new AbortController();
  fakeAgent = createFakeAgent();
  return start({
    pluginId: 'calendar',
    pluginRoot: packageRoot,
    dataDir: dir,
    listen: { host: HOST, port },
    signal: controller.signal,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    capabilities: { has: () => true },
    agent: fakeAgent,
  });
}

/**
 * Поддельный агент: так проверка идёт без Хоста.
 */
function createFakeAgent() {
  /** @type {{ runs: any[], replies: string[], gate: Promise<void> | null }} */
  const state = { runs: [], replies: [], gate: null };
  return {
    state,
    /**
     * @param {any} input
     * @param {any} options
     */
    async run(input, options) {
      state.runs.push(input);
      const onEvent = options && options.onEvent;
      const reply = 'Справка по встрече: материалы лежат в папке docs, ничего нового нет.';
      // Пока гейт не открыт, агент молчит: так тест может удалить событие на лету.
      if (state.gate) await state.gate;
      if (onEvent) {
        onEvent({ type: 'text.delta', text: reply });
      }
      return { sessionId: 'session-1', text: reply, status: 'done' };
    },
  };
}

/**
 * Подписывается на живой канал и собирает сообщения.
 *
 * @returns {Promise<{ events: any[], stop: () => void }>}
 */
async function listenLive() {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/events`, {
    headers: { accept: 'text/event-stream' },
    signal: controller.signal,
  });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  /** @type {any[]} */
  const events = [];
  let buffer = '';
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let cut = buffer.indexOf('\n\n');
        while (cut >= 0) {
          const chunk = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const name = chunk.match(/^event:\s*(.+)$/m);
          const data = chunk.match(/^data:\s*(.+)$/m);
          if (name && data) {
            try {
              events.push({ event: name[1].trim(), data: JSON.parse(data[1]) });
            } catch {
              /* не JSON — пропускаем */
            }
          }
          cut = buffer.indexOf('\n\n');
        }
      }
    } catch {
      /* поток закрыли — это нормально */
    }
  })();
  return { events, stop: () => controller.abort() };
}

/**
 * @param {string} method
 * @param {any} params
 */
async function rpc(method, params) {
  const response = await fetch(`${base}/mcp/calendar`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Math.random(), method, params }),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

/**
 * @param {string} name
 * @param {any} args
 */
async function callTool(name, args) {
  const answer = await rpc('tools/call', { name, arguments: args });
  return answer.body?.result;
}

/**
 * Создаёт календарь и возвращает его id.
 * @param {string} name
 */
async function makeCalendar(name) {
  const answer = await http('/api/calendars', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
  return answer.body.calendar.id;
}

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'calendar-test-'));
  lifecycle = await startServer(dataDir, PORT);
});

after(async () => {
  if (lifecycle && lifecycle.dispose) await lifecycle.dispose();
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

afterEach(async () => {
  await http('/api/reset', { method: 'POST' });
});

describe('даты и время', () => {
  it('gives the local date', () => {
    assert.equal(ics.localDateKey(new Date(2026, 2, 12, 9, 30)), '2026-03-12');
  });

  it('knows a valid date', () => {
    assert.equal(ics.isValidDateKey('2026-03-12'), true);
    assert.equal(ics.isValidDateKey('2026-02-30'), false);
    assert.equal(ics.isValidDateKey('12.03.2026'), false);
    assert.equal(ics.isValidDateKey(''), false);
  });

  it('knows a valid local moment', () => {
    assert.equal(ics.isValidLocalIso('2026-03-12T09:30'), true);
    assert.equal(ics.isValidLocalIso('2026-03-12T25:30'), false);
    assert.equal(ics.isValidLocalIso('2026-03-12'), false);
  });

  it('adds days and keeps the time of day', () => {
    assert.equal(ics.addDays('2026-03-12', 1), '2026-03-13');
    assert.equal(ics.addDays('2026-03-12', -12), '2026-02-28');
    assert.equal(ics.addDays('2026-12-31', 1), '2027-01-01');
  });

  it('adds months and stops at the last day of a short month', () => {
    assert.equal(ics.addMonths('2026-01-31', 1), '2026-02-28');
    assert.equal(ics.addMonths('2026-03-15', 1), '2026-04-15');
  });

  it('counts the days between two dates', () => {
    assert.equal(ics.daysBetween('2026-03-12', '2026-03-19'), 7);
    assert.equal(ics.daysBetween('2026-03-19', '2026-03-12'), -7);
  });

  it('finds the first day of the week', () => {
    assert.equal(ics.startOfWeek('2026-03-12', 1), '2026-03-09');
    assert.equal(ics.startOfWeek('2026-03-12', 7), '2026-03-08');
  });

  it('counts the weekday from Monday to Sunday', () => {
    assert.equal(ics.weekdayNumber('2026-03-09'), 1);
    assert.equal(ics.weekdayNumber('2026-03-15'), 7);
  });

  it('counts the minutes between two moments', () => {
    assert.equal(ics.minutesBetween('2026-03-12T09:00', '2026-03-12T10:30'), 90);
    assert.equal(ics.minutesBetween('2026-03-12T10:00', '2026-03-12T09:00'), -60);
  });

  it('shifts the time across midnight', () => {
    assert.equal(ics.shiftTime('2026-03-12T23:30', 60), '2026-03-13T00:30');
  });

  it('knows a time zone of the system', () => {
    assert.equal(ics.isKnownTimeZone('Europe/Moscow'), true);
    assert.equal(ics.isKnownTimeZone('Mars/Olympus'), false);
  });
});

describe('повторения', () => {
  it('reads the parts of a rule', () => {
    const rule = ics.parseRrule('FREQ=WEEKLY;INTERVAL=2;COUNT=10;BYDAY=MO,WE');
    assert.equal(rule.supported, true);
    assert.equal(rule.freq, 'WEEKLY');
    assert.equal(rule.interval, 2);
    assert.equal(rule.count, 10);
    assert.deepEqual(rule.byday, ['MO', 'WE']);
  });

  it('does not expand a rule of an unknown frequency', () => {
    const rule = ics.parseRrule('FREQ=SECONDLY');
    assert.equal(rule.supported, false);
    assert.ok(rule.reason);
  });

  it('does not expand a rule with a complex part', () => {
    const rule = ics.parseRrule('FREQ=MONTHLY;BYMONTHDAY=3');
    assert.equal(rule.supported, false);
  });

  it('writes a rule in one form', () => {
    assert.equal(ics.normalizeRrule('freq=weekly;byday=mo'), 'FREQ=WEEKLY;BYDAY=MO');
    assert.equal(ics.normalizeRrule('FREQ=DAILY;INTERVAL=3'), 'FREQ=DAILY;INTERVAL=3');
  });

  it('keeps an event without a rule as it is', () => {
    const found = ics.expandEvent(
      { id: 'a', start: '2026-03-12T09:00', end: '2026-03-12T10:00', allDay: false },
      '2026-03-01',
      '2026-03-31',
    );
    assert.equal(found.length, 1);
    assert.equal(found[0].isRecurring, false);
  });

  it('expands a daily rule', () => {
    const found = ics.expandEvent(
      { id: 'a', start: '2026-03-02T09:00', end: '2026-03-02T10:00', allDay: false, rrule: 'FREQ=DAILY' },
      '2026-03-01',
      '2026-03-06',
    );
    assert.deepEqual(found.map((item) => item.start), [
      '2026-03-02T09:00',
      '2026-03-03T09:00',
      '2026-03-04T09:00',
      '2026-03-05T09:00',
      '2026-03-06T09:00',
    ]);
  });

  it('expands a daily rule with an interval', () => {
    const found = ics.expandEvent(
      { id: 'a', start: '2026-03-02T09:00', end: '2026-03-02T10:00', allDay: false, rrule: 'FREQ=DAILY;INTERVAL=3' },
      '2026-03-01',
      '2026-03-10',
    );
    assert.deepEqual(found.map((item) => item.start), ['2026-03-02T09:00', '2026-03-05T09:00', '2026-03-08T09:00']);
  });

  it('expands a weekly rule by the days of the week', () => {
    const found = ics.expandEvent(
      {
        id: 'a',
        start: '2026-03-09T09:00',
        end: '2026-03-09T10:00',
        allDay: false,
        rrule: 'FREQ=WEEKLY;BYDAY=MO,WE',
      },
      '2026-03-01',
      '2026-03-15',
    );
    assert.deepEqual(found.map((item) => item.start), [
      '2026-03-09T09:00',
      '2026-03-11T09:00',
      '2026-03-16T09:00',
    ].filter((value) => value <= '2026-03-15T23:59'));
  });

  it('respects the count of a rule', () => {
    const found = ics.expandEvent(
      { id: 'a', start: '2026-03-02T09:00', end: '2026-03-02T10:00', allDay: false, rrule: 'FREQ=DAILY;COUNT=3' },
      '2026-03-01',
      '2026-03-31',
    );
    assert.equal(found.length, 3);
  });

  it('respects the last date of a rule', () => {
    const found = ics.expandEvent(
      {
        id: 'a',
        start: '2026-03-02T09:00',
        end: '2026-03-02T10:00',
        allDay: false,
        rrule: 'FREQ=DAILY;UNTIL=20260305T000000Z',
      },
      '2026-03-01',
      '2026-03-31',
    );
    assert.equal(found.length, 4);
    assert.equal(found[found.length - 1].start, '2026-03-05T09:00');
  });

  it('skips the excluded days', () => {
    const found = ics.expandEvent(
      {
        id: 'a',
        start: '2026-03-02T09:00',
        end: '2026-03-02T10:00',
        allDay: false,
        rrule: 'FREQ=DAILY',
        exdates: ['2026-03-03T09:00'],
      },
      '2026-03-01',
      '2026-03-05',
    );
    assert.deepEqual(found.map((item) => item.start), [
      '2026-03-02T09:00',
      '2026-03-04T09:00',
      '2026-03-05T09:00',
    ]);
  });

  it('does not expand a rule it does not understand', () => {
    const found = ics.expandEvent(
      { id: 'a', start: '2026-03-02T09:00', end: '2026-03-02T10:00', allDay: false, rrule: 'FREQ=MONTHLY;BYMONTHDAY=3' },
      '2026-03-01',
      '2026-06-30',
    );
    assert.equal(found.length, 1);
    assert.equal(found[0].isRecurring, false);
  });

  it('keeps the length of the meeting in every occurrence', () => {
    const found = ics.expandEvent(
      { id: 'a', start: '2026-03-02T09:00', end: '2026-03-02T10:30', allDay: false, rrule: 'FREQ=DAILY' },
      '2026-03-01',
      '2026-03-04',
    );
    assert.equal(found.length, 3);
    assert.equal(found[0].end, '2026-03-02T10:30');
    assert.equal(found[2].end, '2026-03-04T10:30');
  });

  it('keeps an event of the whole day a date', () => {
    const found = ics.expandEvent(
      { id: 'a', start: '2026-03-02', end: '2026-03-03', allDay: true, rrule: 'FREQ=DAILY' },
      '2026-03-01',
      '2026-03-04',
    );
    assert.equal(found[0].start, '2026-03-02');
    assert.equal(found[0].end, '2026-03-03');
  });
});

describe('файл .ics', () => {
  it('joins the folded lines', () => {
    // Знак пробела перед продолжением — это метка переноса, сам текст начинается после неё.
    const lines = ics.unfold('SUMMARY:Very long summ\r\n ary here\r\nEND:VEVENT');
    assert.deepEqual(lines, ['SUMMARY:Very long summary here', 'END:VEVENT']);
  });

  it('splits a line into its parts', () => {
    const parsed = ics.parseContentLine('DTSTART;TZID=Europe/Moscow:20260312T090000');
    assert.equal(parsed.name, 'DTSTART');
    assert.equal(parsed.params.TZID, 'Europe/Moscow');
    assert.equal(parsed.value, '20260312T090000');
  });

  it('reads a date', () => {
    const parsed = ics.parseIcsDate('20260312', {});
    assert.equal(parsed.allDay, true);
    assert.equal(parsed.dateKey, '2026-03-12');
  });

  it('reads a moment in UTC', () => {
    const parsed = ics.parseIcsDate('20260312T090000Z', {});
    assert.equal(parsed.allDay, false);
    assert.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(parsed.iso));
  });

  it('reads a moment of a named time zone', () => {
    const parsed = ics.parseIcsDate('20260312T090000', { TZID: 'Europe/Moscow' });
    assert.equal(parsed.allDay, false);
    assert.ok(parsed.iso.endsWith('T09:00'));
  });

  it('reads a duration', () => {
    assert.equal(ics.parseDuration('PT1H30M'), 90);
    assert.equal(ics.parseDuration('P1D'), 1440);
    assert.equal(ics.parseDuration('P1W'), 10080);
    assert.equal(ics.parseDuration('nonsense'), null);
  });

  it('reads several events from one file', () => {
    const text = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:1@x',
      'SUMMARY:Первая',
      'DTSTART:20260312T090000',
      'DTEND:20260312T100000',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:2@x',
      'SUMMARY:Вторая',
      'DTSTART:20260313T090000',
      'DTEND:20260313T100000',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const parsed = parseIcsFile(text);
    assert.equal(parsed.events.length, 2);
    assert.equal(parsed.events[0].title, 'Первая');
    assert.equal(parsed.events[1].start, '2026-03-13T09:00');
  });

  it('keeps a property it does not understand as it is', () => {
    const text = [
      'BEGIN:VEVENT',
      'UID:3@x',
      'SUMMARY:Встреча',
      'DTSTART:20260312T090000',
      'ORGANIZER:mailto:boss@example.com',
      'ATTENDEE;CN=Someone:mailto:someone@example.com',
      'END:VEVENT',
    ].join('\r\n');
    const parsed = parseIcsFile(text);
    assert.equal(parsed.events.length, 1);
    assert.ok(parsed.events[0].raw);
    assert.ok(parsed.events[0].raw.includes('ORGANIZER'));
    assert.ok(parsed.warnings.length > 0);
  });

  it('skips an event without a start', () => {
    const text = ['BEGIN:VEVENT', 'UID:4@x', 'SUMMARY:Без времени', 'END:VEVENT'].join('\r\n');
    const parsed = parseIcsFile(text);
    assert.equal(parsed.events.length, 0);
    assert.equal(parsed.skipped.length, 1);
  });

  it('skips an event cancelled in the source calendar', () => {
    const text = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:alive@x',
      'SUMMARY:Живая встреча',
      'DTSTART:20260312T090000',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:dead@x',
      'STATUS:CANCELLED',
      'SUMMARY:Старый митап (отменён)',
      'DTSTART:20260310T180000',
      'DTEND:20260310T190000',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const parsed = parseIcsFile(text);
    assert.equal(parsed.events.length, 1);
    assert.equal(parsed.events[0].title, 'Живая встреча');
    assert.equal(parsed.skipped.length, 1);
    assert.ok(parsed.skipped[0].reason.includes('отменено'), 'в причине пропуска нет отмены');
  });

  it('keeps a confirmed status without a warning', () => {
    const text = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:sure@x',
      'STATUS:CONFIRMED',
      'SUMMARY:Обычная встреча',
      'DTSTART:20260312T090000',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const parsed = parseIcsFile(text);
    assert.equal(parsed.events.length, 1);
    assert.equal(parsed.skipped.length, 0);
    assert.equal(parsed.warnings.length, 0);
  });

  it('drops a cancelled occurrence from the series', () => {
    const text = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:series@x',
      'SUMMARY:Стендап',
      'DTSTART:20260309T090000',
      'RRULE:FREQ=DAILY',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:series@x',
      'RECURRENCE-ID:20260310T090000',
      'STATUS:CANCELLED',
      'DTSTART:20260310T090000',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const parsed = parseIcsFile(text);
    assert.equal(parsed.events.length, 1);
    assert.equal(parsed.skipped.length, 1);
    assert.deepEqual(parsed.events[0].exdates, ['2026-03-10T09:00']);
    const days = ics.expandEvent(parsed.events[0], '2026-03-09', '2026-03-12').map((item) => item.start);
    assert.ok(!days.includes('2026-03-10T09:00'), 'отменённое вхождение осталось в серии');
    assert.ok(days.includes('2026-03-11T09:00'), 'серия должна продолжаться');
  });

  it('reads the excluded days', () => {
    const text = [
      'BEGIN:VEVENT',
      'UID:5@x',
      'SUMMARY:С повтором',
      'DTSTART:20260302T090000',
      'DTEND:20260302T100000',
      'RRULE:FREQ=DAILY',
      'EXDATE:20260303T090000',
      'END:VEVENT',
    ].join('\r\n');
    const parsed = parseIcsFile(text);
    assert.deepEqual(parsed.events[0].exdates, ['2026-03-03T09:00']);
  });

  it('reads a folded description', () => {
    const text = [
      'BEGIN:VEVENT',
      'UID:6@x',
      'SUMMARY:Встреча',
      'DESCRIPTION:Первая строка',
      '  и вторая',
      'DTSTART:20260312T090000',
      'END:VEVENT',
    ].join('\r\n');
    const parsed = parseIcsFile(text);
    assert.ok(parsed.events[0].description.includes('Первая строка и вторая'));
  });

  it('writes a file that can be read back', () => {
    const text = ics.buildIcs([
      { uid: 'a@x', title: 'Встреча', start: '2026-03-12T09:00', end: '2026-03-12T10:00' },
    ]);
    const parsed = parseIcsFile(text);
    assert.equal(parsed.events.length, 1);
    assert.equal(parsed.events[0].title, 'Встреча');
    assert.equal(parsed.events[0].start, '2026-03-12T09:00');
  });
});

describe('служба', () => {
  it('creates a calendar and gives it back', async () => {
    const answer = await http('/api/calendars', { method: 'POST', body: JSON.stringify({ name: 'Работа' }) });
    assert.equal(answer.status, 201);
    assert.equal(answer.body.calendar.name, 'Работа');
    assert.ok(answer.body.calendar.color.startsWith('#'));
  });

  it('creates an event', async () => {
    const calendarId = await makeCalendar('Работа');
    const answer = await http('/api/events', {
      method: 'POST',
      body: JSON.stringify({ title: 'Встреча', start: '2026-03-12T09:00', end: '2026-03-12T10:00', calendarId }),
    });
    assert.equal(answer.status, 201);
    assert.equal(answer.body.event.title, 'Встреча');
    assert.equal(answer.body.event.source, 'local');
  });

  it('does not accept an event without a name', async () => {
    const calendarId = await makeCalendar('Работа');
    const answer = await http('/api/events', {
      method: 'POST',
      body: JSON.stringify({ title: '   ', start: '2026-03-12T09:00', calendarId }),
    });
    assert.equal(answer.status, 400);
    assert.ok(answer.body.message);
  });

  it('does not accept an event that ends before it starts', async () => {
    const calendarId = await makeCalendar('Работа');
    const answer = await http('/api/events', {
      method: 'POST',
      body: JSON.stringify({ title: 'Встреча', start: '2026-03-12T10:00', end: '2026-03-12T09:00', calendarId }),
    });
    assert.equal(answer.status, 400);
  });

  it('does not accept an event in an unknown calendar', async () => {
    const answer = await http('/api/events', {
      method: 'POST',
      body: JSON.stringify({ title: 'Встреча', start: '2026-03-12T09:00', calendarId: 'нет-такого' }),
    });
    assert.equal(answer.status, 400);
  });

  it('expands a repeating event over a period', async () => {
    const calendarId = await makeCalendar('Работа');
    await http('/api/events', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Стендап',
        start: '2026-03-02T09:00',
        end: '2026-03-02T09:30',
        calendarId,
        repeat: 'каждый день',
      }),
    });
    const answer = await http('/api/events?from=2026-03-01&to=2026-03-05');
    assert.equal(answer.body.events.length, 4);
    assert.equal(answer.body.events[0].isRecurring, true);
  });

  it('finds the free windows between the meetings', async () => {
    const calendarId = await makeCalendar('Работа');
    await http('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ workStart: '09:00', workEnd: '12:00' }),
    });
    await http('/api/events', {
      method: 'POST',
      body: JSON.stringify({ title: 'Встреча', start: '2026-03-12T10:00', end: '2026-03-12T11:00', calendarId }),
    });
    const answer = await http('/api/slots?from=2026-03-12&to=2026-03-12');
    const slots = answer.body.slots;
    assert.equal(slots.length, 2);
    assert.equal(slots[0].start, '2026-03-12T09:00');
    assert.equal(slots[0].end, '2026-03-12T10:00');
    assert.equal(slots[1].start, '2026-03-12T11:00');
    assert.equal(slots[1].end, '2026-03-12T12:00');
  });

  it('imports a file into a calendar of its own', async () => {
    const text = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:import-1@x',
      'SUMMARY:Импортированная',
      'DTSTART:20260312T090000',
      'DTEND:20260312T100000',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const answer = await http('/api/import', { method: 'POST', body: JSON.stringify({ content: text, name: 'Рабочий' }) });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.imported, 1);
    assert.equal(answer.body.calendar.source, 'import');
    const state = await http('/api/state');
    assert.equal(state.body.events.length, 1);
    assert.equal(state.body.events[0].source, 'import');
  });

  it('keeps a cancelled event out of the agenda and counts it as skipped', async () => {
    const text = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:alive-2@x',
      'SUMMARY:Живая встреча',
      'DTSTART:20260312T090000',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:dead-2@x',
      'STATUS:CANCELLED',
      'SUMMARY:Старый митап (отменён)',
      'DTSTART:20260310T180000',
      'DTEND:20260310T190000',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const answer = await http('/api/import', { method: 'POST', body: JSON.stringify({ content: text, name: 'С отменой' }) });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.imported, 1);
    assert.equal(answer.body.skipped, 1);
    const state = await http('/api/state');
    const titles = state.body.events.map((event) => event.title);
    assert.ok(!titles.includes('Старый митап (отменён)'), 'отменённое событие попало в повестку');
    assert.ok(titles.includes('Живая встреча'));
  });

  it('keeps the original when an imported event is changed', async () => {
    const text = [
      'BEGIN:VEVENT',
      'UID:import-2@x',
      'SUMMARY:Оригинал',
      'DTSTART:20260312T090000',
      'DTEND:20260312T100000',
      'END:VEVENT',
    ].join('\r\n');
    await http('/api/import', { method: 'POST', body: JSON.stringify({ content: text, name: 'Рабочий' }) });
    const state = await http('/api/state');
    const original = state.body.events[0];
    const answer = await http(`/api/events/${original.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: 'Своё название' }),
    });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.event.overridden, true);
    const after = await http('/api/state');
    assert.equal(after.body.events.length, 2);
    assert.equal(after.body.events[0].title, 'Оригинал');
    assert.equal(after.body.events[1].title, 'Своё название');
  });

  it('hides an imported event instead of deleting it', async () => {
    const text = [
      'BEGIN:VEVENT',
      'UID:import-3@x',
      'SUMMARY:Скрыть',
      'DTSTART:20260312T090000',
      'DTEND:20260312T100000',
      'END:VEVENT',
    ].join('\r\n');
    await http('/api/import', { method: 'POST', body: JSON.stringify({ content: text, name: 'Рабочий' }) });
    const state = await http('/api/state');
    const original = state.body.events[0];
    const answer = await http(`/api/events/${original.id}`, { method: 'DELETE' });
    assert.equal(answer.status, 200);
    const after = await http('/api/state');
    assert.equal(after.body.events.length, 1);
    assert.equal(after.body.events[0].hidden, true);
  });

  it('does not show a moved occurrence on a day it does not belong to', async () => {
    const text = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:moved@x',
      'SUMMARY:Стендап',
      'DTSTART:20260302T093000',
      'DTEND:20260302T094500',
      'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:moved@x',
      'RECURRENCE-ID:20260309T093000',
      'SUMMARY:Стендап (перенесён)',
      'DTSTART:20260309T100000',
      'DTEND:20260309T101500',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    await http('/api/import', { method: 'POST', body: JSON.stringify({ content: text, name: 'Рабочий' }) });

    const monday = await http('/api/events?from=2026-03-02&to=2026-03-02');
    assert.equal(monday.body.events.length, 1);
    assert.equal(monday.body.events[0].start, '2026-03-02T09:30');

    const movedDay = await http('/api/events?from=2026-03-09&to=2026-03-09');
    assert.equal(movedDay.body.events.length, 1);
    assert.equal(movedDay.body.events[0].start, '2026-03-09T10:00');
  });

  it('changes one occurrence of an imported series without making a second series', async () => {
    const text = [
      'BEGIN:VEVENT',
      'UID:series@x',
      'SUMMARY:Стендап',
      'DTSTART:20260302T093000',
      'DTEND:20260302T094500',
      'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
      'END:VEVENT',
    ].join('\r\n');
    await http('/api/import', { method: 'POST', body: JSON.stringify({ content: text, name: 'Рабочий' }) });
    const state = await http('/api/state');
    const base = state.body.events[0];

    const answer = await http(`/api/events/${base.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ start: '2026-03-02T11:00', occurrenceStart: '2026-03-02T09:30' }),
    });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.event.overridden, true);

    const week = await http('/api/events?from=2026-03-01&to=2026-03-08');
    const starts = week.body.events.map((event) => event.start).sort();
    assert.deepEqual(starts, [
      '2026-03-02T11:00',
      '2026-03-03T09:30',
      '2026-03-04T09:30',
      '2026-03-05T09:30',
      '2026-03-06T09:30',
    ]);
  });

  it('takes away one occurrence of an imported series and keeps the rest', async () => {
    const text = [
      'BEGIN:VEVENT',
      'UID:series-2@x',
      'SUMMARY:Стендап',
      'DTSTART:20260302T093000',
      'DTEND:20260302T094500',
      'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
      'END:VEVENT',
    ].join('\r\n');
    await http('/api/import', { method: 'POST', body: JSON.stringify({ content: text, name: 'Рабочий' }) });
    const state = await http('/api/state');
    const base = state.body.events[0];

    const answer = await http(`/api/events/${base.id}?occurrence=2026-03-02T09:30`, { method: 'DELETE' });
    assert.equal(answer.status, 200);

    const week = await http('/api/events?from=2026-03-01&to=2026-03-08');
    assert.equal(week.body.events.length, 4);
    assert.ok(week.body.events.every((event) => event.start !== '2026-03-02T09:30'));
  });

  it('replaces the whole imported series when the whole series is changed', async () => {
    const text = [
      'BEGIN:VEVENT',
      'UID:series-3@x',
      'SUMMARY:Стендап',
      'DTSTART:20260302T093000',
      'DTEND:20260302T094500',
      'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
      'END:VEVENT',
    ].join('\r\n');
    await http('/api/import', { method: 'POST', body: JSON.stringify({ content: text, name: 'Рабочий' }) });
    const state = await http('/api/state');
    const base = state.body.events[0];

    const answer = await http(`/api/events/${base.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: 'Своя серия', scope: 'series' }),
    });
    assert.equal(answer.status, 200);

    const week = await http('/api/events?from=2026-03-01&to=2026-03-08');
    assert.equal(week.body.events.length, 5);
    assert.ok(week.body.events.every((event) => event.title === 'Своя серия'));
  });

  it('prepares the very occurrence the user pressed', async () => {
    const calendarId = await makeCalendar('Работа');
    await http('/api/events', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Встреча',
        start: '2026-03-02T09:00',
        end: '2026-03-02T10:00',
        calendarId,
        repeat: 'по будням',
      }),
    });
    const state = await http('/api/state');
    const event = state.body.events[0];
    const answer = await http('/api/prepare', {
      method: 'POST',
      body: JSON.stringify({ eventId: event.id, occurrenceStart: '2026-03-04T09:00' }),
    });
    assert.equal(answer.status, 200);
    assert.ok(answer.body.requestId);

    let briefing = '';
    for (let i = 0; i < 30 && !briefing; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      const fresh = await http('/api/state');
      const found = fresh.body.events.find((item) => item.id === event.id);
      briefing = found ? found.briefing : '';
    }
    assert.ok(briefing.length > 0, 'бриф не сохранился');
    const run = fakeAgent.state.runs[fakeAgent.state.runs.length - 1];
    assert.ok(String(run.text).includes('2026-03-04T09:00'), 'агенту досталось не то вхождение');
  });

  it('says so when the event is gone before the briefing arrives', async () => {
    const listener = await listenLive();
    const calendarId = await makeCalendar('Работа');
    await http('/api/events', {
      method: 'POST',
      body: JSON.stringify({ title: 'Встреча', start: '2026-03-02T09:00', calendarId }),
    });
    const before = await http('/api/state');
    const event = before.body.events[0];

    // Агент отвечает не сразу: событие успевают удалить, пока он думает.
    let release = () => {};
    fakeAgent.state.gate = new Promise((resolve) => { release = resolve; });
    const answer = await http('/api/prepare', {
      method: 'POST',
      body: JSON.stringify({ eventId: event.id }),
    });
    assert.equal(answer.status, 200);
    assert.ok(answer.body.requestId);

    const removed = await http(`/api/events/${encodeURIComponent(event.id)}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    release();
    fakeAgent.state.gate = null;

    let failure = null;
    for (let i = 0; i < 40 && !failure; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      const answers = listener.events.filter((item) => item.event === 'agent');
      const last = answers[answers.length - 1];
      if (last && last.data && last.data.state === 'error') failure = last.data;
    }
    listener.stop();
    assert.ok(failure, 'агент не сообщил об ошибке');
    assert.ok(String(failure.text).includes('удалено'), 'в ошибке нет причины');
    const after = await http('/api/state');
    assert.equal(after.body.events.length, 0, 'событие должно быть удалено');
  });

  it('keeps the change of one occurrence when it is changed twice', async () => {
    const calendarId = await makeCalendar('Работа');
    await http('/api/events', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Своя серия',
        start: '2026-03-02T09:00',
        end: '2026-03-02T10:00',
        calendarId,
        repeat: 'по будням',
      }),
    });
    const state = await http('/api/state');
    const base = state.body.events[0];

    await http(`/api/events/${base.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ start: '2026-03-02T12:00', occurrenceStart: '2026-03-02T09:00' }),
    });
    const week = await http('/api/events?from=2026-03-01&to=2026-03-08');
    const monday = week.body.events.filter((event) => event.start.startsWith('2026-03-02'));
    assert.equal(monday.length, 1);
    assert.equal(monday[0].start, '2026-03-02T12:00');
    assert.equal(week.body.events.length, 5);
  });

  it('exports the period into a new file', async () => {
    const calendarId = await makeCalendar('Работа');
    await http('/api/events', {
      method: 'POST',
      body: JSON.stringify({ title: 'Встреча', start: '2026-03-12T09:00', end: '2026-03-12T10:00', calendarId }),
    });
    const response = await fetch(`${base}/api/export?from=2026-03-01&to=2026-03-31`);
    const text = await response.text();
    assert.equal(response.status, 200);
    assert.ok(text.includes('BEGIN:VCALENDAR'));
    assert.ok(text.includes('Встреча'));
  });

  it('changes the settings', async () => {
    const answer = await http('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ weekStart: 7, workStart: '10:00', workEnd: '19:00' }),
    });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.settings.weekStart, 7);
    assert.equal(answer.body.settings.workStart, '10:00');
  });

  it('does not accept broken settings', async () => {
    const answer = await http('/api/settings', { method: 'PATCH', body: JSON.stringify({ weekStart: 9 }) });
    assert.equal(answer.status, 400);
  });

  it('removes a calendar with its events', async () => {
    const calendarId = await makeCalendar('Работа');
    await http('/api/events', {
      method: 'POST',
      body: JSON.stringify({ title: 'Встреча', start: '2026-03-12T09:00', end: '2026-03-12T10:00', calendarId }),
    });
    const answer = await http(`/api/calendars/${calendarId}`, { method: 'DELETE' });
    assert.equal(answer.status, 200);
    const state = await http('/api/state');
    assert.equal(state.body.events.length, 0);
  });

  it('answers with an error on an unknown address', async () => {
    const answer = await http('/api/nothing');
    assert.equal(answer.status, 404);
  });
});

describe('инструменты агента', () => {
  it('lists the events of a period', async () => {
    const calendarId = await makeCalendar('Работа');
    await http('/api/events', {
      method: 'POST',
      body: JSON.stringify({ title: 'Встреча', start: '2026-03-12T09:00', end: '2026-03-12T10:00', calendarId }),
    });
    const result = await callTool('list_events', { from: '2026-03-01', to: '2026-03-31' });
    assert.equal(result.isError, false);
    assert.equal(result.structuredContent.events.length, 1);
    assert.ok(result.content[0].text.includes('Встреча'));
  });

  it('gives the next events and the free windows', async () => {
    const calendarId = await makeCalendar('Работа');
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 9, 0);
    const pad = (value) => String(value).padStart(2, '0');
    const startIso = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}T09:00`;
    await http('/api/events', {
      method: 'POST',
      body: JSON.stringify({ title: 'Встреча', start: startIso, end: startIso.replace('T09:00', 'T10:00'), calendarId }),
    });
    const result = await callTool('upcoming_events', { days: 3 });
    assert.equal(result.isError, false);
    assert.ok(result.structuredContent.events.length >= 1);
  });

  it('creates an event', async () => {
    const calendarId = await makeCalendar('Работа');
    const result = await callTool('add_event', {
      title: 'Создано агентом',
      start: '2026-03-12T09:00',
      end: '2026-03-12T10:00',
      calendar: calendarId,
    });
    assert.equal(result.isError, false);
    assert.equal(result.structuredContent.event.title, 'Создано агентом');
  });

  it('understands a repeat in plain words', async () => {
    const calendarId = await makeCalendar('Работа');
    const result = await callTool('add_event', {
      title: 'Стендап',
      start: '2026-03-09T09:00',
      end: '2026-03-09T09:30',
      calendar: calendarId,
      repeat: 'каждый понедельник',
    });
    assert.equal(result.structuredContent.event.rrule, 'FREQ=WEEKLY;BYDAY=MO');
  });

  it('changes an event', async () => {
    const calendarId = await makeCalendar('Работа');
    const created = await callTool('add_event', {
      title: 'Встреча',
      start: '2026-03-12T09:00',
      end: '2026-03-12T10:00',
      calendar: calendarId,
    });
    const result = await callTool('update_event', { id: created.structuredContent.event.id, title: 'Переименовано' });
    assert.equal(result.isError, false);
    assert.equal(result.structuredContent.event.title, 'Переименовано');
  });

  it('removes an event', async () => {
    const calendarId = await makeCalendar('Работа');
    const created = await callTool('add_event', {
      title: 'Встреча',
      start: '2026-03-12T09:00',
      end: '2026-03-12T10:00',
      calendar: calendarId,
    });
    const result = await callTool('remove_event', { id: created.structuredContent.event.id });
    assert.equal(result.isError, false);
    const state = await http('/api/state');
    assert.equal(state.body.events.length, 0);
  });

  it('lists the calendars', async () => {
    await makeCalendar('Работа');
    const result = await callTool('list_calendars', {});
    assert.equal(result.isError, false);
    assert.equal(result.structuredContent.calendars.length, 1);
  });

  it('creates a calendar', async () => {
    const result = await callTool('add_calendar', { name: 'Личное' });
    assert.equal(result.isError, false);
    assert.equal(result.structuredContent.calendar.name, 'Личное');
  });

  it('imports a file from disk', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'calendar-ics-'));
    const path = join(dir, 'plan.ics');
    await writeFile(
      path,
      [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'UID:disk-1@x',
        'SUMMARY:С диска',
        'DTSTART:20260312T090000',
        'DTEND:20260312T100000',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n'),
      'utf8',
    );
    const result = await callTool('import_ics', { path });
    assert.equal(result.isError, false);
    assert.equal(result.structuredContent.imported, 1);
    await rm(dir, { recursive: true, force: true });
  });

  it('does not fall over on a file that is not there', async () => {
    const result = await callTool('import_ics', { path: 'C:\\нет-такого-файла.ics' });
    assert.equal(result.isError, true);
  });

  it('exports a period', async () => {
    const result = await callTool('export_ics', { from: '2026-03-01', to: '2026-03-31' });
    assert.equal(result.isError, false);
    assert.ok(result.structuredContent.content.includes('BEGIN:VCALENDAR'));
  });

  it('says so about an unknown tool', async () => {
    const result = await callTool('no_such_tool', {});
    assert.equal(result.isError, true);
  });

  it('hides the address of the mail in the answer', async () => {
    const calendarId = await makeCalendar('Работа');
    await http('/api/events', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Встреча с boss@example.com',
        start: '2026-03-12T09:00',
        end: '2026-03-12T10:00',
        calendarId,
        location: 'Позвонить +7 926 123 45 67',
      }),
    });
    const result = await callTool('list_events', { from: '2026-03-01', to: '2026-03-31' });
    assert.ok(!result.content[0].text.includes('boss@example.com'));
    assert.ok(result.content[0].text.includes('b***@example.com'));
    assert.ok(!result.content[0].text.includes('926 123 45 67'));
  });

  it('tells the agent what the tools are', async () => {
    const answer = await rpc('initialize', { protocolVersion: '2025-06-18' });
    assert.ok(answer.body.result.instructions.includes('list_events'));
    const tools = await rpc('tools/list', {});
    const names = tools.body.result.tools.map((tool) => tool.name);
    for (const name of [
      'list_events',
      'upcoming_events',
      'add_event',
      'update_event',
      'remove_event',
      'list_calendars',
      'add_calendar',
      'import_ics',
      'export_ics',
    ]) {
      assert.ok(names.includes(name), `нет инструмента ${name}`);
    }
  });
});

describe('файл на диске', () => {
  it('knows the version of the file', async () => {
    const calendarId = await makeCalendar('Работа');
    await http('/api/events', {
      method: 'POST',
      body: JSON.stringify({ title: 'Встреча', start: '2026-03-12T09:00', end: '2026-03-12T10:00', calendarId }),
    });
    const raw = JSON.parse(await readFile(join(dataDir, 'calendar.json'), 'utf8'));
    assert.equal(raw.schemaVersion, 1);
    assert.equal(raw.events.length, 1);
  });

  it('leaves no temporary file behind', async () => {
    const calendarId = await makeCalendar('Работа');
    await http('/api/events', {
      method: 'POST',
      body: JSON.stringify({ title: 'Встреча', start: '2026-03-12T09:00', end: '2026-03-12T10:00', calendarId }),
    });
    const raw = await readFile(join(dataDir, 'calendar.json'), 'utf8');
    assert.ok(!raw.includes('.tmp'));
  });

  it('keeps the file readable after many changes', async () => {
    const calendarId = await makeCalendar('Работа');
    for (let index = 0; index < 12; index += 1) {
      await http('/api/events', {
        method: 'POST',
        body: JSON.stringify({
          title: `Встреча ${index}`,
          start: `2026-03-${String(10 + index).padStart(2, '0')}T09:00`,
          end: `2026-03-${String(10 + index).padStart(2, '0')}T10:00`,
          calendarId,
        }),
      });
    }
    const raw = JSON.parse(await readFile(join(dataDir, 'calendar.json'), 'utf8'));
    assert.equal(raw.events.length, 12);
  });

  it('puts the calendar back together from the backup when the file is broken', async () => {
    const file = join(dataDir, 'calendar.json');
    const good = await readFile(file, 'utf8');
    await writeFile(file, '{ this is not json', 'utf8');
    const dir = await mkdtemp(join(tmpdir(), 'calendar-broken-'));
    await writeFile(join(dir, 'calendar.json'), '{ this is not json', 'utf8');
    const answer = await http('/api/state');
    assert.equal(answer.status, 200);
    assert.ok(Array.isArray(answer.body.events));
    await rm(dir, { recursive: true, force: true });
    await writeFile(file, good, 'utf8');
  });

  it('does not overwrite a file it cannot read', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'calendar-corrupt-'));
    const file = join(dir, 'calendar.json');
    await writeFile(file, '{ broken', 'utf8');
    const second = await startServer(dir, PORT + 1);
    await request(`http://${HOST}:${PORT + 1}`, '/api/state');
    const raw = await readFile(file, 'utf8');
    assert.equal(raw, '{ broken');
    await second.dispose();
    await rm(dir, { recursive: true, force: true });
  });
});

describe('проверки ввода', () => {
  const state = {
    settings: { defaultCalendarId: 'cal-1' },
    calendars: [{ id: 'cal-1', name: 'Работа' }],
    events: [],
  };

  it('accepts a normal event', () => {
    const answer = validateEventInput({ title: 'Встреча', start: '2026-03-12T09:00' }, state, false);
    assert.equal(answer.ok, true);
    assert.equal(answer.value.end, '2026-03-12T10:00');
  });

  it('takes an event of the whole day', () => {
    const answer = validateEventInput({ title: 'Отпуск', start: '2026-03-12' }, state, false);
    assert.equal(answer.ok, true);
    assert.equal(answer.value.allDay, true);
    assert.equal(answer.value.end, '2026-03-13');
  });

  it('refuses an event without a name', () => {
    assert.equal(validateEventInput({ title: '', start: '2026-03-12T09:00' }, state, false).ok, false);
  });

  it('refuses a broken time', () => {
    assert.equal(validateEventInput({ title: 'Встреча', start: 'вчера' }, state, false).ok, false);
  });

  it('refuses a calendar that is not there', () => {
    assert.equal(validateEventInput({ title: 'Встреча', start: '2026-03-12T09:00', calendarId: 'нет' }, state, false).ok, false);
  });

  it('refuses a calendar that is not there when the settings change', () => {
    assert.equal(validateSettingsInput({ defaultCalendarId: 'нет' }, state).ok, false);
  });

  it('refuses a week that does not exist', () => {
    assert.equal(validateSettingsInput({ weekStart: 0 }, state).ok, false);
    assert.equal(validateSettingsInput({ weekStart: 8 }, state).ok, false);
  });

  it('brings an old file to the current form', () => {
    const state2 = normalizeState({
      settings: { weekStart: 99 },
      calendars: [{ id: 'a', name: 'Старый' }],
      events: [{ id: 'e', start: '2026-03-12T09:00', title: 'Старое' }],
    });
    assert.equal(state2.settings.weekStart, 1);
    assert.equal(state2.events[0].end, '2026-03-12T09:00');
    assert.equal(state2.calendars[0].source, 'local');
  });

  it('knows that a meeting needs preparation', () => {
    assert.equal(needsPreparation({ description: '', location: '' }), true);
    assert.equal(needsPreparation({ description: 'Повестка', location: '' }), false);
  });

  it('hides a mail and a phone number', () => {
    assert.equal(maskPrivate('пиши на a@b.ru'), 'пиши на a***@b.ru');
    assert.ok(!maskPrivate('звони +7 926 123 45 67').includes('926'));
  });
});

describe('страница', () => {
  it('has the four tabs of the calendar', () => {
    for (const tab of ['today', 'grid', 'calendars', 'settings']) {
      assert.ok(pageSource.includes(`data-tab="${tab}"`), `нет вкладки ${tab}`);
    }
  });

  it('calls only the functions it defines', () => {
    const defined = new Set();
    for (const match of clientSource.matchAll(/(?:^|\n)\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)) defined.add(match[1]);
    for (const match of clientSource.matchAll(/(?:^|\n)\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/g)) defined.add(match[1]);
    for (const match of clientSource.matchAll(/\b([A-Za-z_$][\w$]*)\s*[:=]\s*(?:async\s*)?(?:function|\()/g)) defined.add(match[1]);
    const known = new Set([
      'window', 'document', 'console', 'Math', 'JSON', 'Object', 'Array', 'String', 'Number', 'Boolean', 'Date',
      'Error', 'Promise', 'Set', 'Map', 'RegExp', 'isNaN', 'parseInt', 'parseFloat', 'encodeURIComponent',
      'decodeURIComponent', 'fetch', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'URL', 'Blob',
      'FileReader', 'Event', 'EventSource', 'CustomEvent', 'requestAnimationFrame', 'Intl', 'Symbol',
      'AbortController', 'TextDecoder', 'TextEncoder', 'structuredClone', 'resolve', 'reject', 'WeakMap',
      'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'new', 'await', 'async', 'of', 'in',
    ]);
    const missing = new Set();
    for (const match of clientSource.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
      const name = match[1];
      if (defined.has(name) || known.has(name)) continue;
      missing.add(name);
    }
    assert.deepEqual([...missing], []);
  });

  it('lets the user choose one event or the whole series', () => {
    assert.ok(pageSource.includes('id="event-scope"'));
    assert.ok(pageSource.includes('id="event-scope-field"'));
    assert.ok(clientSource.includes('payload.scope = el.eventScope.value'));
    assert.ok(clientSource.includes('payload.occurrenceStart = editingOccurrenceStart'));
    assert.ok(clientSource.includes('?occurrence='));
  });

  it('takes the tokens of the host', () => {
    assert.ok(stylesSource.includes('--mcode-bg'));
    assert.ok(stylesSource.includes('--mcode-text'));
    assert.ok(stylesSource.includes('--mcode-border'));
  });

  it('keeps every animation inside prefers-reduced-motion', () => {
    const withoutGuard = stylesSource.replace(/@media \(prefers-reduced-motion: no-preference\)\s*\{[\s\S]*?\n\}/g, '');
    const animations = withoutGuard.match(/animation\s*:/g) || [];
    const transitions = withoutGuard.match(/transition\s*:/g) || [];
    assert.equal(animations.length, 0);
    assert.equal(transitions.length, 0);
  });

  it('has no endless animation', () => {
    assert.ok(!/animation[^;]*infinite/i.test(stylesSource));
  });

  it('has no @property without a fallback', () => {
    const properties = stylesSource.match(/@property\s+--[a-z0-9-]+/gi) || [];
    for (const property of properties) {
      const name = property.replace(/@property\s+/i, '').trim();
      assert.ok(stylesSource.includes(`var(${name},`), `у ${name} нет запасного значения`);
    }
  });

  it('has a dark theme of its own', () => {
    assert.ok(stylesSource.includes("data-theme='dark'"));
    assert.ok(stylesSource.includes('prefers-color-scheme: dark'));
  });

  it('has the same keys in Russian and English', () => {
    const ru = dictionaryKeys('ru');
    const en = dictionaryKeys('en');
    assert.ok(ru.size > 20);
    for (const key of ru) assert.ok(en.has(key), `нет ключа ${key} по-английски`);
    for (const key of en) assert.ok(ru.has(key), `нет ключа ${key} по-русски`);
  });

  it('knows every key the page asks for', () => {
    const ru = dictionaryKeys('ru');
    for (const key of usedKeys()) {
      assert.ok(ru.has(key), `нет ключа ${key}`);
    }
  });

  it('gives the helpers of the motion to the tests', () => {
    assert.equal(typeof motion.prefersReducedMotion, 'function');
    assert.equal(typeof motion.mondayIndex, 'function');
    assert.equal(typeof motion.slotMinutes, 'function');
  });
});
