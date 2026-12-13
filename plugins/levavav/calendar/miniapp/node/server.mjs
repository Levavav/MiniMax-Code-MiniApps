/*
 * Календарь: локальная служба Mini App.
 *
 * Служба владеет всеми данными: событиями, календарями и настройками. Страница
 * только показывает то, что вернула служба, и отправляет то, что пользователь
 * ввёл. Агент работает с теми же данными через MCP-инструменты.
 *
 * Файл данных лежит в context.dataDir и пишется атомарно: сначала во временный
 * файл, потом переименование. Рядом лежит резервная копия, а повреждённый файл
 * не затирается, а откладывается в сторону.
 */

import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, rename, copyFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import {
  addDays,
  buildIcs,
  dateAt,
  daysBetween,
  expandEvent,
  isValidDateKey,
  isValidLocalIso,
  isoDateKey,
  localDateKey,
  localIso,
  minutesBetween,
  normalizeRrule,
  parseContentLine,
  parseDuration,
  parseIcsDate,
  parseLocalIso,
  parseRepeatWords,
  parseRrule,
  shiftTime,
  unfold,
  unescapeText,
  withinRange,
} from './ics.mjs';

/** Куда смотрит агент: адрес MCP-эндпоинта. */
const MCP_PATH = '/mcp/calendar';

/** Версия протокола MCP, если клиент не назвал свою. */
const MCP_PROTOCOL_FALLBACK = '2025-06-18';

/** Версия пакета — попадает в ответ initialize. */
const SERVER_VERSION = '1.0.0';

/** Поверхность страницы. */
const SURFACE_PATH = '/calendar';

const HTML_TYPE = 'text/html; charset=utf-8';
const CSS_TYPE = 'text/css; charset=utf-8';
const JS_TYPE = 'text/javascript; charset=utf-8';
const ICS_TYPE = 'text/calendar; charset=utf-8';

/** Предел тела запроса. */
const MAX_BODY_BYTES = 1024 * 1024;

/** Предел размера импортируемого .ics файла. */
const MAX_ICS_BYTES = 8 * 1024 * 1024;

/** Границы для текстовых полей. */
const TITLE_MAX = 200;
const TEXT_MAX = 2000;
const NAME_MAX = 60;

/** Сколько дней разворачиваются повторения за один запрос. */
const MAX_RANGE_DAYS = 800;

/** Сколько событий отдаёт агент за один раз. */
const MAX_AGENT_EVENTS = 200;

/** Палитра календарей — синие цвета логотипа MiniMax. */
const CALENDAR_COLORS = ['#017cff', '#02aeff', '#76b9ed', '#4d7cff', '#00c2a8', '#f5a623'];

/**
 * @typedef {Object} Calendar
 * @property {string} id
 * @property {string} name
 * @property {string} color
 * @property {'local' | 'import'} source
 * @property {boolean} hidden
 * @property {string} createdAt
 */

/**
 * @typedef {Object} Event
 * @property {string} id
 * @property {string} calendarId
 * @property {string} title
 * @property {string} description
 * @property {string} location
 * @property {string} start
 * @property {string} end
 * @property {boolean} allDay
 * @property {string | null} rrule
 * @property {string[]} exdates
 * @property {string | null} icsUid
 * @property {string | null} recurrenceId
 * @property {'local' | 'import'} source
 * @property {boolean} overridden
 * @property {boolean} hidden
 * @property {string | null} raw
 * @property {string} briefing
 * @property {string | null} briefingAt
 * @property {string} createdAt
 * @property {string} updatedAt
 */

/**
 * @typedef {Object} Settings
 * @property {string} timezone
 * @property {number} weekStart
 * @property {string} workStart
 * @property {string} workEnd
 * @property {string} defaultCalendarId
 */

/**
 * @typedef {Object} State
 * @property {number} schemaVersion
 * @property {Settings} settings
 * @property {Calendar[]} calendars
 * @property {Event[]} events
 */

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const clientRoot = join(context.pluginRoot, 'miniapp', 'client');
  /** @type {Record<string, { body: Buffer, type: string }>} */
  const assets = {
    [SURFACE_PATH]: { body: await readFile(join(clientRoot, 'index.html')), type: HTML_TYPE },
    '/assets/styles.css': { body: await readFile(join(clientRoot, 'styles.css')), type: CSS_TYPE },
    '/assets/i18n.js': { body: await readFile(join(clientRoot, 'i18n.js')), type: JS_TYPE },
    '/assets/motion.js': { body: await readFile(join(clientRoot, 'motion.js')), type: JS_TYPE },
    '/assets/app.js': { body: await readFile(join(clientRoot, 'app.js')), type: JS_TYPE },
  };

  const store = createStore(context);
  /** @type {Set<import('node:http').ServerResponse>} */
  const liveClients = new Set();

  /**
   * Отправляет событие всем открытым страницам.
   *
   * @param {string} event
   * @param {unknown} data
   */
  const broadcast = (event, data) => {
    if (!liveClients.size) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of liveClients) {
      try {
        client.write(payload);
      } catch {
        liveClients.delete(client);
      }
    }
  };

  // Любое изменение — со страницы или от агента — доходит до открытых страниц.
  store.onChange(async (state) => {
    broadcast('state', publicState(state));
  });

  const runner = createAgentRunner(context, store, broadcast);

  const server = createServer((request, response) => {
    handleRequest(request, response, context, assets, store, liveClients, runner).catch((error) => {
      context.logger.error('miniapp.request.failed', { message: String((error && error.message) || error) });
      if (!response.headersSent) {
        sendJson(response, 500, { error: 'internal_error', message: 'Запрос не удалось выполнить.' });
      } else {
        response.end();
      }
    });
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });
  context.logger.info('miniapp.runtime.listening', { surface: SURFACE_PATH });

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve) => {
      // Открытая страница держит соединение, её надо закрыть первой.
      for (const client of liveClients) {
        try {
          client.end();
        } catch {
          /* сокет уже закрыт */
        }
      }
      liveClients.clear();
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:http').ServerResponse} response
 * @param {MiniAppContext} context
 * @param {Record<string, { body: Buffer, type: string }>} assets
 * @param {ReturnType<typeof createStore>} store
 * @param {Set<import('node:http').ServerResponse>} liveClients
 * @param {ReturnType<typeof createAgentRunner>} runner
 */
async function handleRequest(request, response, context, assets, store, liveClients, runner) {
  const url = new URL(request.url ?? '/', 'http://miniapp.local');
  const pathname = url.pathname;
  const method = (request.method ?? 'GET').toUpperCase();

  const apiAt = pathname.indexOf('/api/');
  if (apiAt !== -1) {
    await handleApi(method, pathname.slice(apiAt), url, request, response, store, liveClients, runner);
    return;
  }

  if (pathname === MCP_PATH || pathname.endsWith(MCP_PATH)) {
    await handleMcp(method, request, response, store);
    return;
  }

  if (method !== 'GET' && method !== 'HEAD') {
    sendJson(response, 405, { error: 'method_not_allowed', message: 'Этот метод не поддерживается.' });
    return;
  }

  const asset = assets[pathname] || assets[SURFACE_PATH];
  response.writeHead(200, {
    'content-type': asset.type,
    'content-length': String(asset.body.length),
    'cache-control': 'no-store',
  });
  response.end(method === 'HEAD' ? undefined : asset.body);
}

/* ------------------------------------------------------------------ MCP --- */

/** Описание инструментов, которые агент видит. */
const MCP_TOOLS = [
  {
    name: 'list_events',
    description:
      'События пользователя из локального календаря за период. Повторяющиеся события развёрнуты: каждое повторение приходит отдельной строкой. Позови сначала, когда спрашивают про план на день или неделю.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Первый день периода, YYYY-MM-DD. По умолчанию — сегодня.' },
        to: { type: 'string', description: 'Последний день периода, YYYY-MM-DD. По умолчанию — конец текущего месяца.' },
        calendar: { type: 'string', description: 'Id календаря, если нужен только один.' },
        limit: { type: 'number', description: 'Сколько событий вернуть максимум. По умолчанию 100.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'upcoming_events',
    description:
      'Ближайшие события и свободные окна между ними. Используй, когда спрашивают «когда я свободен» или «что дальше».',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'number', description: 'На сколько дней вперёд смотреть. По умолчанию 7.' },
        limit: { type: 'number', description: 'Сколько событий вернуть максимум. По умолчанию 50.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'add_event',
    description:
      'Создаёт событие в календаре. Повторение можно задать простыми словами: "каждый понедельник", "ежедневно", "по будням", "каждую неделю".',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Название события.' },
        start: { type: 'string', description: 'Начало в местном времени, YYYY-MM-DDTHH:mm. Для события на весь день — YYYY-MM-DD.' },
        end: { type: 'string', description: 'Конец, YYYY-MM-DDTHH:mm. Если не указан, для встречи — через час.' },
        all_day: { type: 'boolean', description: 'Событие на весь день.' },
        calendar: { type: 'string', description: 'Id или название календаря.' },
        location: { type: 'string', description: 'Место встречи.' },
        description: { type: 'string', description: 'Описание, agenda события.' },
        repeat: { type: 'string', description: 'Повторение простыми словами, например "каждый понедельник".' },
      },
      required: ['title', 'start'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_event',
    description:
      'Меняет событие. Импортированное событие не переписывается: для него создаётся локальное переопределение, оригинал остаётся как был.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Id события.' },
        title: { type: 'string' },
        start: { type: 'string' },
        end: { type: 'string' },
        all_day: { type: 'boolean' },
        calendar: { type: 'string' },
        location: { type: 'string' },
        description: { type: 'string' },
        repeat: { type: 'string' },
        occurrence_start: {
          type: 'string',
          description:
            'Начало конкретного вхождения повтора, YYYY-MM-DDTHH:mm. Тогда правится только это вхождение, а остальные остаются как были.',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'remove_event',
    description: 'Убирает событие. Импортированное событие скрывается у пользователя, но остаётся в исходном календаре.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Id события.' },
        occurrence_start: {
          type: 'string',
          description:
            'Начало конкретного вхождения повтора, YYYY-MM-DDTHH:mm. Тогда убирается только это вхождение.',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_calendars',
    description: 'Календари пользователя: название, цвет, источник и число событий.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'add_calendar',
    description: 'Создаёт календарь с названием и цветом.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Название календаря.' },
        color: { type: 'string', description: 'Цвет в виде #rrggbb. Если не указан, берётся из палитры.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'import_ics',
    description:
      'Импортирует .ics файл с этого компьютера. События попадают в отдельный календарь-зеркало и не трогают исходный календарь пользователя.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Полный путь к .ics файлу на этом компьютере.' },
        name: { type: 'string', description: 'Название календаря для импорта. Если не указано, берётся имя файла.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'export_ics',
    description:
      'Выгружает события за период в новый .ics файл. Файл возвращается текстом, существующие календари не меняются.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Первый день периода, YYYY-MM-DD.' },
        to: { type: 'string', description: 'Последний дня периода, YYYY-MM-DD.' },
      },
      required: ['from', 'to'],
      additionalProperties: false,
    },
  },
];

/**
 * Минимальная реализация MCP через Streamable HTTP.
 *
 * @param {string} method
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:http').ServerResponse} response
 * @param {ReturnType<typeof createStore>} store
 */
async function handleMcp(method, request, response, store) {
  if (method === 'DELETE') {
    response.writeHead(204);
    response.end();
    return;
  }
  if (method !== 'POST') {
    response.writeHead(405, {
      'content-type': 'application/json; charset=utf-8',
      allow: 'POST, DELETE',
    });
    response.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Этот MCP-эндпоинт принимает только POST.' },
      }),
    );
    return;
  }

  const payload = await readBody(request);
  if (!payload || typeof payload !== 'object') {
    sendJson(response, 400, {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    });
    return;
  }

  const messages = Array.isArray(payload) ? payload : [payload];
  const answers = [];
  for (const message of messages) {
    const answer = await dispatchMcpMessage(message, store);
    if (answer) answers.push(answer);
  }

  if (!answers.length) {
    response.writeHead(202, { 'content-type': 'application/json; charset=utf-8' });
    response.end();
    return;
  }

  sendJson(response, 200, Array.isArray(payload) ? answers : answers[0]);
}

/**
 * @param {any} message
 * @param {ReturnType<typeof createStore>} store
 * @returns {Promise<any>}
 */
async function dispatchMcpMessage(message, store) {
  if (!message || typeof message !== 'object') return null;
  const { id, method, params } = message;
  if (id === undefined || id === null) return null;

  switch (method) {
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion:
            params && typeof params.protocolVersion === 'string' ? params.protocolVersion : MCP_PROTOCOL_FALLBACK,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'calendar', version: SERVER_VERSION },
          instructions:
            'Это локальный календарь пользователя — зеркало его .ics файлов плюс его собственные события. ' +
            'Прежде чем отвечать про план, позови list_events: повторяющиеся события приходят уже развёрнутыми, ' +
            'по одному входу на каждое повторение. Для вопросов «когда я свободен» зови upcoming_events: ' +
            'он возвращает и ближайшие события, и свободные окна между ними. ' +
            'Импортированные события — это зеркало: правь их через update_event, и календарь сделает локальное ' +
            'переопределение, не трогая исходный файл. Если не знаешь, что событие значит, и у него нет описания, ' +
            'предложи подготовить справку по теме: файлы и задачи пользователя читаются агентом. ' +
            'Адреса почты и телефоны в ответах маскируются.',
        },
      };
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
    case 'tools/call':
      return { jsonrpc: '2.0', id, result: await callMcpTool(params, store) };
    default:
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unknown method: ${String(method)}` },
      };
  }
}

/**
 * @param {any} params
 * @param {ReturnType<typeof createStore>} store
 */
async function callMcpTool(params, store) {
  const name = params && typeof params.name === 'string' ? params.name : '';
  const args =
    params && params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
      ? params.arguments
      : {};
  const state = await store.load();

  if (name === 'list_events') {
    const today = localDateKey();
    const from = isValidDateKey(args.from) ? args.from : today;
    const to = isValidDateKey(args.to) ? args.to : addDays(from, 30);
    if (daysBetween(from, to) > MAX_RANGE_DAYS) {
      return { content: [{ type: 'text', text: 'Период слишком длинный, не больше 800 дней.' }], isError: true };
    }
    const calendarId = await resolveCalendarId(state, args.calendar);
    let occurrences = expandAll(state, from, to);
    if (calendarId) occurrences = occurrences.filter((item) => item.calendarId === calendarId);
    const limit = clampNumber(args.limit, 1, MAX_AGENT_EVENTS, 100);
    const shown = occurrences.slice(0, limit);
    const text = shown.length
      ? `События с ${from} по ${to}: ${shown.length}\n${shown.map((item) => describeOccurrence(item, state)).join('\n')}`
      : `С ${from} по ${to} событий нет.`;
    return {
      content: [{ type: 'text', text }],
      structuredContent: {
        from,
        to,
        total: occurrences.length,
        events: shown.map((item) => maskOccurrence(item, state)),
      },
      isError: false,
    };
  }

  if (name === 'upcoming_events') {
    const today = localDateKey();
    const days = clampNumber(args.days, 1, 90, 7);
    const to = addDays(today, days);
    const limit = clampNumber(args.limit, 1, MAX_AGENT_EVENTS, 50);
    const occurrences = expandAll(state, today, to).slice(0, limit);
    const slots = computeSlots(state, today, to, { skipPast: true });
    const lines = [];
    if (occurrences.length) {
      lines.push('Ближайшие события:');
      for (const item of occurrences) lines.push(describeOccurrence(item, state));
    } else {
      lines.push(`С ${today} по ${to} событий нет.`);
    }
    if (slots.length) {
      lines.push('Свободные окна (в рабочие часы):');
      for (const slot of slots.slice(0, 20)) lines.push(`- ${slot.start.replace('T', ' ')} — ${slot.end.replace('T', ' ')}`);
    }
    return {
      content: [{ type: 'text', text: lines.join('\n') }],
      structuredContent: {
        from: today,
        to,
        events: occurrences.map((item) => maskOccurrence(item, state)),
        slots,
      },
      isError: false,
    };
  }

  if (name === 'add_event') {
    const parsed = validateEventInput(
      {
        title: args.title,
        start: args.start,
        end: args.end,
        allDay: args.all_day,
        calendarId: args.calendar,
        location: args.location,
        description: args.description,
        repeat: args.repeat,
      },
      state,
      false,
    );
    if (!parsed.ok) return toolError(parsed.message);
    const created = await store.createEvent(parsed.value);
    return {
      content: [{ type: 'text', text: `Событие создано: "${created.title}" — ${created.start}. id: ${created.id}` }],
      structuredContent: { event: publicEvent(created) },
      isError: false,
    };
  }

  if (name === 'update_event') {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    if (!id) return toolError('Нужен id события.');
    /** @type {Record<string, unknown>} */
    const patch = {};
    if (args.title !== undefined) patch.title = args.title;
    if (args.start !== undefined) patch.start = args.start;
    if (args.end !== undefined) patch.end = args.end;
    if (args.all_day !== undefined) patch.allDay = Boolean(args.all_day);
    if (args.calendar !== undefined) patch.calendarId = args.calendar;
    if (args.location !== undefined) patch.location = args.location;
    if (args.description !== undefined) patch.description = args.description;
    if (args.repeat !== undefined) patch.repeat = args.repeat;
    if (args.occurrence_start !== undefined) patch.occurrenceStart = args.occurrence_start;
    const parsed = validateEventInput(patch, state, true);
    if (!parsed.ok) return toolError(parsed.message);
    const result = await store.updateEvent(id, parsed.value);
    if (!result.ok) return toolError(result.message);
    return {
      content: [
        {
          type: 'text',
          text:
            `Событие изменено: "${result.event.title}" — ${result.event.start}. id: ${result.event.id}` +
            (result.event.overridden ? ' (локальное переопределение импортированного события).' : ''),
        },
      ],
      structuredContent: { event: publicEvent(result.event) },
      isError: false,
    };
  }

  if (name === 'remove_event') {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    if (!id) return toolError('Нужен id события.');
    const occurrence = typeof args.occurrence_start === 'string' ? args.occurrence_start.trim() : '';
    const result = await store.removeEvent(id, occurrence || undefined);
    if (!result.ok) return toolError(result.message);
    return {
      content: [
        {
          type: 'text',
          text: result.excluded
            ? `Вхождение убрано: ${occurrence}. id: ${id}`
            : `Событие убрано. id: ${id}`,
        },
      ],
      structuredContent: { id, excluded: Boolean(result.excluded) },
      isError: false,
    };
  }

  if (name === 'list_calendars') {
    const calendars = state.calendars.map((calendar) => {
      const count = state.events.filter((event) => event.calendarId === calendar.id && !event.hidden).length;
      return { ...publicCalendar(calendar), count };
    });
    const text = calendars.length
      ? `Календари: ${calendars.length}\n${calendars
          .map((item) => `- ${item.name} (${item.source === 'import' ? 'импорт' : 'свой'}, ${item.count} событий)`)
          .join('\n')}`
      : 'Календарей пока нет.';
    return { content: [{ type: 'text', text }], structuredContent: { calendars }, isError: false };
  }

  if (name === 'add_calendar') {
    const nameValue = typeof args.name === 'string' ? args.name.trim() : '';
    if (!nameValue) return toolError('Нужно название календаря.');
    if (nameValue.length > NAME_MAX) return toolError('Название календаря слишком длинное.');
    const calendar = await store.createCalendar({
      name: nameValue,
      color: typeof args.color === 'string' ? args.color : '',
      source: 'local',
    });
    return {
      content: [{ type: 'text', text: `Календарь создан: "${calendar.name}". id: ${calendar.id}` }],
      structuredContent: { calendar: publicCalendar(calendar) },
      isError: false,
    };
  }

  if (name === 'import_ics') {
    const path = typeof args.path === 'string' ? args.path.trim() : '';
    if (!path) return toolError('Нужен путь к .ics файлу.');
    let text;
    try {
      const info = await stat(path);
      if (!info.isFile()) return toolError('Это не файл.');
      if (info.size > MAX_ICS_BYTES) return toolError('Файл слишком большой.');
      if (!/\.ics$/i.test(path)) return toolError('Ожидался файл .ics.');
      text = await readFile(path, 'utf8');
    } catch {
      return toolError('Не удалось прочитать файл по этому пути.');
    }
    const calendarName = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : fileNameOf(path);
    const result = await importIcs(store, text, calendarName);
    const reasons = result.reasons || [];
    const reasonText = reasons.length
      ? `\nПропущено: ${reasons.slice(0, 5).join('; ')}${reasons.length > 5 ? `; и ещё ${reasons.length - 5}` : ''}`
      : '';
    return {
      content: [
        {
          type: 'text',
          text:
            `Импортировано событий: ${result.imported}, пропущено: ${result.skipped}. ` +
            `Календарь "${result.calendar.name}" — id: ${result.calendar.id}.` +
            (result.warnings.length ? `\nЗамечания: ${result.warnings.join('; ')}` : '') +
            reasonText,
        },
      ],
      structuredContent: {
        imported: result.imported,
        skipped: result.skipped,
        warnings: result.warnings,
        calendar: publicCalendar(result.calendar),
      },
      isError: false,
    };
  }

  if (name === 'export_ics') {
    const from = isValidDateKey(args.from) ? args.from : localDateKey();
    const to = isValidDateKey(args.to) ? args.to : addDays(from, 30);
    const content = exportIcs(state, from, to);
    return {
      content: [{ type: 'text', text: `Готово событий: ${content.count}. Файл .ics:\n${content.text}` }],
      structuredContent: { from, to, count: content.count, content: content.text },
      isError: false,
    };
  }

  return { content: [{ type: 'text', text: `Неизвестный инструмент: ${name}` }], isError: true };
}

/**
 * Ответ инструмента с ошибкой.
 * @param {string} message
 */
function toolError(message) {
  return { content: [{ type: 'text', text: message }], isError: true };
}

/* ----------------------------------------------------------------- REST --- */

/**
 * @param {string} method
 * @param {string} apiPath
 * @param {URL} url
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:http').ServerResponse} response
 * @param {ReturnType<typeof createStore>} store
 * @param {Set<import('node:http').ServerResponse>} liveClients
 * @param {ReturnType<typeof createAgentRunner>} runner
 */
async function handleApi(method, apiPath, url, request, response, store, liveClients, runner) {
  const accept = String(request.headers.accept || '');

  // Канал живых обновлений: страница слушает поток и перерисовывается сама.
  if (method === 'GET' && (apiPath === '/api/stream' || (apiPath === '/api/events' && accept.includes('text/event-stream')))) {
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    response.write(`retry: 2000\n\n`);
    const state = await store.load();
    response.write(`event: state\ndata: ${JSON.stringify(publicState(state))}\n\n`);
    liveClients.add(response);
    request.on('close', () => {
      liveClients.delete(response);
    });
    return;
  }

  if (method === 'GET' && apiPath === '/api/state') {
    const state = await store.load();
    const payload = publicState(state);
    const notice = store.notice;
    if (notice) payload.notice = notice;
    sendJson(response, 200, payload);
    return;
  }

  if (method === 'GET' && apiPath === '/api/events') {
    const state = await store.load();
    const from = isValidDateKey(url.searchParams.get('from')) ? String(url.searchParams.get('from')) : localDateKey();
    const to = isValidDateKey(url.searchParams.get('to')) ? String(url.searchParams.get('to')) : addDays(from, 30);
    const calendar = url.searchParams.get('calendar');
    let occurrences = expandAll(state, from, to);
    if (calendar) {
      const calendarId = await resolveCalendarId(state, calendar);
      if (calendarId) occurrences = occurrences.filter((item) => item.calendarId === calendarId);
    }
    sendJson(response, 200, { from, to, events: occurrences });
    return;
  }

  if (method === 'GET' && apiPath === '/api/slots') {
    const state = await store.load();
    const from = isValidDateKey(url.searchParams.get('from')) ? String(url.searchParams.get('from')) : localDateKey();
    const to = isValidDateKey(url.searchParams.get('to')) ? String(url.searchParams.get('to')) : addDays(from, 7);
    sendJson(response, 200, { from, to, slots: computeSlots(state, from, to) });
    return;
  }

  if (method === 'GET' && apiPath === '/api/today') {
    const state = await store.load();
    const today = localDateKey();
    const occurrences = expandAll(state, today, today);
    const slots = computeSlots(state, today, today, { skipPast: true });
    const needsDecision = occurrences.filter((item) => needsPreparation(item));
    const upcoming = expandAll(state, addDays(today, 1), addDays(today, 60)).slice(0, 3);
    sendJson(response, 200, {
      date: today,
      events: occurrences,
      slots,
      needsDecision,
      upcoming,
      settings: state.settings,
    });
    return;
  }

  if (method === 'GET' && apiPath === '/api/export') {
    const state = await store.load();
    const from = isValidDateKey(url.searchParams.get('from')) ? String(url.searchParams.get('from')) : localDateKey();
    const to = isValidDateKey(url.searchParams.get('to')) ? String(url.searchParams.get('to')) : addDays(from, 30);
    const content = exportIcs(state, from, to);
    response.writeHead(200, {
      'content-type': ICS_TYPE,
      'content-disposition': `attachment; filename="calendar-${from}_${to}.ics"`,
      'cache-control': 'no-store',
    });
    response.end(content.text);
    return;
  }

  if (method === 'POST' && apiPath === '/api/events') {
    const body = await readJson(request);
    const state = await store.load();
    const parsed = validateEventInput(body, state, false);
    if (!parsed.ok) {
      sendJson(response, 400, { error: 'invalid_event', message: parsed.message });
      return;
    }
    const created = await store.createEvent(parsed.value);
    sendJson(response, 201, { event: publicEvent(created) });
    return;
  }

  const eventMatch = /^\/api\/events\/([^/]+)$/.exec(apiPath);
  if (eventMatch && method === 'PATCH') {
    const id = decodeURIComponent(eventMatch[1]);
    const body = await readJson(request);
    const state = await store.load();
    const parsed = validateEventInput(body, state, true);
    if (!parsed.ok) {
      sendJson(response, 400, { error: 'invalid_event', message: parsed.message });
      return;
    }
    const result = await store.updateEvent(id, parsed.value);
    if (!result.ok) {
      sendJson(response, 404, { error: 'not_found', message: result.message });
      return;
    }
    sendJson(response, 200, { event: publicEvent(result.event) });
    return;
  }

  if (eventMatch && method === 'DELETE') {
    const id = decodeURIComponent(eventMatch[1]);
    const occurrence = url.searchParams.get('occurrence');
    const result = await store.removeEvent(id, occurrence ? String(occurrence) : undefined);
    if (!result.ok) {
      sendJson(response, 404, { error: 'not_found', message: result.message });
      return;
    }
    sendJson(response, 200, { ok: true, hidden: Boolean(result.hidden), excluded: Boolean(result.excluded) });
    return;
  }

  if (method === 'POST' && apiPath === '/api/calendars') {
    const body = await readJson(request);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) {
      sendJson(response, 400, { error: 'invalid_calendar', message: 'Нужно название календаря.' });
      return;
    }
    if (name.length > NAME_MAX) {
      sendJson(response, 400, { error: 'invalid_calendar', message: 'Название календаря слишком длинное.' });
      return;
    }
    const calendar = await store.createCalendar({
      name,
      color: typeof body.color === 'string' ? body.color : '',
      source: 'local',
    });
    sendJson(response, 201, { calendar: publicCalendar(calendar) });
    return;
  }

  const calendarMatch = /^\/api\/calendars\/([^/]+)$/.exec(apiPath);
  if (calendarMatch && method === 'PATCH') {
    const id = decodeURIComponent(calendarMatch[1]);
    const body = await readJson(request);
    const result = await store.updateCalendar(id, body);
    if (!result.ok) {
      sendJson(response, 404, { error: 'not_found', message: result.message });
      return;
    }
    sendJson(response, 200, { calendar: publicCalendar(result.calendar) });
    return;
  }

  if (calendarMatch && method === 'DELETE') {
    const id = decodeURIComponent(calendarMatch[1]);
    const result = await store.removeCalendar(id);
    if (!result.ok) {
      sendJson(response, 404, { error: 'not_found', message: result.message });
      return;
    }
    sendJson(response, 200, { ok: true });
    return;
  }

  if (method === 'PATCH' && apiPath === '/api/settings') {
    const body = await readJson(request);
    const state = await store.load();
    const parsed = validateSettingsInput(body, state);
    if (!parsed.ok) {
      sendJson(response, 400, { error: 'invalid_settings', message: parsed.message });
      return;
    }
    const settings = await store.updateSettings(parsed.value);
    sendJson(response, 200, { settings });
    return;
  }

  if (method === 'POST' && apiPath === '/api/import') {
    const body = await readJson(request);
    let text = '';
    if (typeof body.content === 'string') {
      text = body.content;
    } else if (typeof body.path === 'string' && body.path.trim()) {
      const path = body.path.trim();
      try {
        const info = await stat(path);
        if (!info.isFile()) throw new Error('not a file');
        if (info.size > MAX_ICS_BYTES) throw new Error('too large');
        text = await readFile(path, 'utf8');
      } catch {
        sendJson(response, 400, { error: 'invalid_import', message: 'Не удалось прочитать файл по этому пути.' });
        return;
      }
    } else {
      sendJson(response, 400, { error: 'invalid_import', message: 'Нужен текст файла или путь к нему.' });
      return;
    }
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'Импорт';
    const result = await importIcs(store, text, name);
    sendJson(response, 200, {
      imported: result.imported,
      skipped: result.skipped,
      warnings: result.warnings,
      calendar: publicCalendar(result.calendar),
    });
    return;
  }

  if (method === 'POST' && apiPath === '/api/reset') {
    await store.reset();
    sendJson(response, 200, { ok: true });
    return;
  }

  if (method === 'POST' && apiPath === '/api/import/purge') {
    await store.purgeImported();
    sendJson(response, 200, { ok: true });
    return;
  }

  if (method === 'POST' && apiPath === '/api/prepare') {
    const body = await readJson(request);
    const eventId = typeof body.eventId === 'string' ? body.eventId.trim() : '';
    if (!eventId) {
      sendJson(response, 400, { error: 'invalid_event', message: 'Нужен id события.' });
      return;
    }
    const occurrence = typeof body.occurrenceStart === 'string' ? body.occurrenceStart.trim() : '';
    const result = await runner.start(eventId, occurrence || undefined);
    if (!result.ok) {
      sendJson(response, 404, { error: 'not_found', message: result.message });
      return;
    }
    sendJson(response, 200, { requestId: result.requestId });
    return;
  }

  const cancelMatch = /^\/api\/prepare\/([^/]+)\/cancel$/.exec(apiPath);
  if (cancelMatch && method === 'POST') {
    const requestId = decodeURIComponent(cancelMatch[1]);
    runner.cancel(requestId);
    sendJson(response, 200, { ok: true });
    return;
  }

  sendJson(response, 404, { error: 'not_found', message: 'Такого адреса у календаря нет.' });
}

/* -------------------------------------------------------------- Домен --- */

/**
 * Публичное состояние: то, что видит страница.
 * @param {State} state
 */
function publicState(state) {
  return {
    schemaVersion: state.schemaVersion,
    settings: state.settings,
    calendars: state.calendars.map((calendar) => publicCalendar(calendar)),
    events: state.events.map((event) => publicEvent(event)),
  };
}

/**
 * @param {Calendar} calendar
 */
function publicCalendar(calendar) {
  return {
    id: calendar.id,
    name: calendar.name,
    color: calendar.color,
    source: calendar.source,
    hidden: Boolean(calendar.hidden),
    createdAt: calendar.createdAt,
  };
}

/**
 * @param {Event} event
 */
function publicEvent(event) {
  return {
    id: event.id,
    calendarId: event.calendarId,
    title: event.title,
    description: event.description || '',
    location: event.location || '',
    start: event.start,
    end: event.end,
    allDay: Boolean(event.allDay),
    rrule: event.rrule || null,
    exdates: Array.isArray(event.exdates) ? event.exdates : [],
    icsUid: event.icsUid || null,
    recurrenceId: event.recurrenceId || null,
    parentId: event.parentId || null,
    replaces: event.replaces || null,
    excluded: Boolean(event.excluded),
    source: event.source,
    overridden: Boolean(event.overridden),
    hidden: Boolean(event.hidden),
    raw: event.raw || null,
    briefing: event.briefing || '',
    briefingAt: event.briefingAt || null,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt,
  };
}

/**
 * Событие без личных данных: адреса почты и телефоны закрыты.
 * @param {any} occurrence
 * @param {State} state
 */
function maskOccurrence(occurrence, state) {
  const masked = { ...occurrence };
  masked.title = maskPrivate(occurrence.title);
  masked.description = maskPrivate(occurrence.description);
  masked.location = maskPrivate(occurrence.location);
  masked.briefing = maskPrivate(occurrence.briefing || '');
  const calendar = state.calendars.find((item) => item.id === occurrence.calendarId);
  if (calendar) masked.calendarName = maskPrivate(calendar.name);
  return masked;
}

/**
 * Прячет адреса почты и телефоны в свободном тексте.
 * @param {string} text
 * @returns {string}
 */
export function maskPrivate(text) {
  return String(text ?? '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (match) => {
      const at = match.indexOf('@');
      return `${match.slice(0, 1)}***${match.slice(at)}`;
    })
    .replace(/\+?\d[\d\s()-]{6,}\d/g, (match) => {
      const digits = match.replace(/\D/g, '');
      if (digits.length < 7) return match;
      const tail = digits.slice(-4);
      const head = digits.slice(0, Math.min(2, digits.length - 4));
      return `${head}***${tail}`;
    });
}

/**
 * Строка события для агента.
 * @param {any} occurrence
 * @param {State} state
 */
function describeOccurrence(occurrence, state) {
  const calendar = state.calendars.find((item) => item.id === occurrence.calendarId);
  const parts = [`- ${occurrence.start.replace('T', ' ')} — ${maskPrivate(occurrence.title)}`];
  if (occurrence.location) parts.push(`место: ${maskPrivate(occurrence.location)}`);
  if (calendar) parts.push(`календарь: ${calendar.name}`);
  parts.push(`источник: ${occurrence.source === 'import' ? 'импорт' : 'своё'}`);
  if (occurrence.isRecurring) parts.push('повторяется');
  if (occurrence.needsPreparation) parts.push('нужна подготовка');
  return parts.join(' | ');
}

/**
 * Разворачивает все события периода: повторения становятся отдельными
 * вхождениями, а переопределения импортированных заменяют нужное вхождение.
 *
 * @param {State} state
 * @param {string} from
 * @param {string} to
 */
function expandAll(state, from, to) {
  /** @type {Map<string, any>} */
  const overrides = new Map();
  /** @type {Event[]} */
  const bases = [];
  /** @type {Event[]} */
  const replacements = [];

  // Локальная копия целого события прячет оригинал: обе показывать нельзя.
  /** @type {Map<string, any>} */
  const replacementByTarget = new Map();
  for (const event of state.events) {
    if (!event.hidden && event.replaces) replacementByTarget.set(event.replaces, event);
  }

  // Серия ищется по UID из файла: у переопределения своего UID нет.
  /** @type {Map<string, string>} */
  const seriesIdByUid = new Map();
  for (const event of state.events) {
    if (event.hidden || event.recurrenceId || event.parentId || event.excluded) continue;
    const effective = replacementByTarget.get(event.id) || event;
    if (effective.icsUid) seriesIdByUid.set(effective.icsUid, effective.id);
  }

  for (const event of state.events) {
    if (event.hidden) continue;
    if (event.replaces) {
      replacements.push(event);
      continue;
    }
    if (replacementByTarget.has(event.id)) continue; // оригинал заменён локальной копией
    const seriesId = event.parentId || (event.recurrenceId ? seriesIdByUid.get(event.icsUid) : null);
    if (event.recurrenceId && seriesId) {
      overrides.set(`${seriesId}|${event.recurrenceId}`, event);
      continue;
    }
    bases.push(event);
  }

  /** @type {Map<string, any>} */
  const byKey = new Map();
  /** @type {any[]} */
  const out = [];

  /** @type {(base: any) => void} */
  const pushBase = (base) => {
    const occurrences = expandEvent(base, from, to);
    for (const occurrence of occurrences) {
      const key = `${base.id}|${occurrence.start}`;
      const item = {
        ...publicEvent(base),
        start: occurrence.start,
        end: occurrence.end,
        occurrenceId: occurrence.occurrenceId,
        occurrenceStart: occurrence.start,
        occurrenceEnd: occurrence.end,
        isRecurring: occurrence.isRecurring,
        needsPreparation: needsPreparation(base),
        calendarName: calendarNameOf(state, base.calendarId),
        calendarColor: calendarColorOf(state, base.calendarId),
      };
      byKey.set(key, { item, index: out.length });
      out.push(item);
    }
  };

  for (const base of bases) pushBase(base);

  // Переопределение заменяет своё вхождение. Если событие перенесли на другое
  // время, исходное вхождение убирается, а переопределение встаёт на новое.
  for (const [key, override] of overrides) {
    const found = byKey.get(key);
    if (override.excluded) {
      // Вхождение удалено у себя: в периоде его больше нет.
      if (found) out[found.index] = null;
      continue;
    }
    const overrideItem = {
      ...publicEvent(override),
      occurrenceId: `${override.id}::${override.start}`,
      occurrenceStart: override.start,
      occurrenceEnd: override.end,
      isRecurring: true,
      needsPreparation: needsPreparation(override),
      calendarName: calendarNameOf(state, override.calendarId),
      calendarColor: calendarColorOf(state, override.calendarId),
    };
    if (found) {
      if (override.start !== override.recurrenceId) {
        // Вхождение перенесли: старое место освобождается.
        out[found.index] = withinRange(overrideItem, from, to) ? overrideItem : null;
      } else {
        out[found.index] = { ...found.item, ...overrideItem, occurrenceId: found.item.occurrenceId };
      }
      continue;
    }
    // Вхождение вне периода: показываем переопределение, только если оно само в периоде.
    if (withinRange(overrideItem, from, to)) out.push(overrideItem);
  }

  // Локальная копия целого события: своя серия поверх чужой.
  for (const replacement of replacements) {
    const occurrences = expandEvent(replacement, from, to);
    for (const occurrence of occurrences) {
      out.push({
        ...publicEvent(replacement),
        start: occurrence.start,
        end: occurrence.end,
        occurrenceId: occurrence.occurrenceId,
        occurrenceStart: occurrence.start,
        occurrenceEnd: occurrence.end,
        isRecurring: occurrence.isRecurring,
        needsPreparation: needsPreparation(replacement),
        calendarName: calendarNameOf(state, replacement.calendarId),
        calendarColor: calendarColorOf(state, replacement.calendarId),
      });
    }
  }

  const visible = out.filter((item) => item !== null);
  visible.sort((a, b) => (a.start === b.start ? a.title.localeCompare(b.title) : a.start < b.start ? -1 : 1));
  return visible;
}

/**
 * Какой слот серии правит пользователь: конкретное вхождение.
 *
 * @param {State} state
 * @param {Event} found
 * @param {string | undefined} occurrenceStart
 * @returns {string | null}
 */
export function resolveSlot(state, found, occurrenceStart) {
  if (!occurrenceStart) return null;
  const wanted = String(occurrenceStart);
  // Само переопределение знает свой слот.
  if (found.recurrenceId) return found.recurrenceId;
  // Перенесённое вхождение из файла: слот лежит в отдельной записи.
  if (found.icsUid) {
    const twin = state.events.find(
      (event) => event.icsUid === found.icsUid && event.recurrenceId && event.start === wanted,
    );
    if (twin) return twin.recurrenceId;
  }
  return wanted;
}

/**
 * Серия, к которой относится событие.
 *
 * @param {State} state
 * @param {Event} found
 * @returns {string}
 */
export function seriesIdOf(state, found) {
  if (found.parentId) return found.parentId;
  if (found.icsUid) {
    const base = state.events.find(
      (event) => event.icsUid === found.icsUid && !event.recurrenceId && !event.parentId && !event.replaces,
    );
    if (base) return base.id;
  }
  return found.id;
}

/**
 * Убирает прежнюю запись о том же вхождении: в состоянии не копится мусор.
 *
 * @param {Event[]} events
 * @param {Event} event
 * @returns {Event[]}
 */
export function replaceSlot(events, event) {
  return events.filter(
    (item) =>
      !(item.parentId && item.parentId === event.parentId && item.recurrenceId === event.recurrenceId && item.id !== event.id),
  );
}

/**
 * Запись «у нас этого вхождения нет».
 *
 * @param {Event} found
 * @param {string} seriesId
 * @param {string} slot
 * @param {string} now
 * @returns {Event}
 */
export function makeExclusion(found, seriesId, slot, now) {
  return {
    id: randomUUID(),
    calendarId: found.calendarId,
    title: found.title,
    description: '',
    location: '',
    start: slot,
    end: slot,
    allDay: Boolean(found.allDay),
    rrule: null,
    exdates: [],
    icsUid: found.icsUid || null,
    recurrenceId: slot,
    parentId: seriesId,
    replaces: null,
    excluded: true,
    source: 'local',
    overridden: true,
    hidden: false,
    raw: null,
    briefing: '',
    briefingAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * @param {State} state
 * @param {string} id
 * @returns {string}
 */
function calendarNameOf(state, id) {
  const calendar = state.calendars.find((item) => item.id === id);
  return calendar ? calendar.name : '';
}

/**
 * @param {State} state
 * @param {string} id
 * @returns {string}
 */
function calendarColorOf(state, id) {
  const calendar = state.calendars.find((item) => item.id === id);
  return calendar ? calendar.color : '#017cff';
}

/**
 * Событие, к которому нечего подготовиться: ни описания, ни места.
 * @param {{ description?: string, location?: string }} event
 * @returns {boolean}
 */
export function needsPreparation(event) {
  const description = String((event && event.description) || '').trim();
  const location = String((event && event.location) || '').trim();
  return !description && !location;
}

/**
 * Свободные окна в рабочие часы: всё, что не занято событиями.
 *
 * @param {State} state
 * @param {string} from
 * @param {string} to
 * @param {{ skipPast?: boolean }} [options] skipPast — выбросить окна, которые уже прошли
 */
export function computeSlots(state, from, to, options) {
  const slots = [];
  const workStart = state.settings.workStart || '09:00';
  const workEnd = state.settings.workEnd || '18:00';
  const occurrences = expandAll(state, from, to);
  const now = Date.now();
  const skipPast = Boolean(options && options.skipPast);

  let day = from;
  let guard = 0;
  while (day <= to && guard < MAX_RANGE_DAYS) {
    guard += 1;
    const dayStart = dateAt(day, workStart);
    const dayEnd = dateAt(day, workEnd);
    if (dayEnd.getTime() > dayStart.getTime()) {
      /** @type {{ start: number, end: number }[]} */
      const busy = [];
      for (const item of occurrences) {
        const itemStart = isoDateKey(item.start);
        const itemEnd = isoDateKey(item.end) || itemStart;
        if (item.allDay) {
          if (itemStart === day || (itemStart < day && itemEnd > day)) {
            busy.push({ start: dayStart.getTime(), end: dayEnd.getTime() });
          }
          continue;
        }
        if (itemStart !== day) continue;
        const fromMs = parseLocalIso(item.start).getTime();
        const toMs = parseLocalIso(item.end).getTime();
        busy.push({ start: fromMs, end: toMs > fromMs ? toMs : fromMs + 60000 });
      }
      busy.sort((a, b) => a.start - b.start);
      let cursor = dayStart.getTime();
      for (const item of busy) {
        const start = Math.max(cursor, item.start);
        const end = Math.min(item.end, dayEnd.getTime());
        if (end <= start) continue;
        if (start > cursor) {
          const slotStart = new Date(cursor);
          const slotEnd = new Date(start);
          if (!skipPast || slotEnd.getTime() > now) slots.push({ start: localIso(slotStart), end: localIso(slotEnd) });
        }
        cursor = Math.max(cursor, item.end);
      }
      if (cursor < dayEnd.getTime()) {
        const slotEnd = new Date(dayEnd.getTime());
        if (!skipPast || slotEnd.getTime() > now) slots.push({ start: localIso(new Date(cursor)), end: localIso(slotEnd) });
      }
    }
    day = addDays(day, 1);
  }
  return slots;
}

/**
 * Находит календарь по id или по названию.
 * @param {State} state
 * @param {unknown} value
 * @returns {Promise<string>}
 */
async function resolveCalendarId(state, value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const wanted = value.trim().toLowerCase();
  const byId = state.calendars.find((calendar) => calendar.id === wanted);
  if (byId) return byId.id;
  const byName = state.calendars.find((calendar) => calendar.name.toLowerCase() === wanted);
  if (byName) return byName.id;
  const partial = state.calendars.find((calendar) => calendar.name.toLowerCase().includes(wanted));
  return partial ? partial.id : '';
}

/**
 * Имя файла без пути и без расширения.
 * @param {string} path
 * @returns {string}
 */
function fileNameOf(path) {
  const parts = String(path).split(/[\\/]/);
  const last = parts[parts.length - 1] || 'Импорт';
  return last.replace(/\.ics$/i, '') || 'Импорт';
}

/**
 * Разбирает .ics и раскладывает события по календарю-зеркалу.
 *
 * @param {ReturnType<typeof createStore>} store
 * @param {string} text
 * @param {string} calendarName
 */
async function importIcs(store, text, calendarName) {
  const parsed = parseIcsFile(text);
  let calendar = (await store.load()).calendars.find(
    (item) => item.source === 'import' && item.name.toLowerCase() === calendarName.toLowerCase(),
  );
  if (calendar) {
    await store.replaceCalendarEvents(calendar.id, parsed.events);
  } else {
    calendar = await store.createCalendar({ name: calendarName, color: '', source: 'import' });
    await store.replaceCalendarEvents(calendar.id, parsed.events);
  }
  return {
    imported: parsed.events.length,
    skipped: parsed.skipped.length,
    reasons: parsed.skipped.map((item) => item.reason),
    warnings: parsed.warnings,
    calendar,
  };
}

/**
 * Разбирает текст .ics файла.
 *
 * Поддерживается безопасное подмножество: VEVENT с UID, SUMMARY, DESCRIPTION,
 * LOCATION, DTSTART, DTEND, DURATION, RRULE (FREQ, INTERVAL, COUNT, UNTIL,
 * BYDAY), EXDATE и RECURRENCE-ID. Всё остальное — VALARM, ATTENDEE,
 * ORGANIZER, FREEBUSY, VTIMEZONE — не ломает разбор, а сохраняется как есть.
 *
 * @param {string} text
 * @returns {{ events: Event[], skipped: { reason: string }[], warnings: string[] }}
 */
export function parseIcsFile(text) {
  const lines = unfold(text);
  /** @type {Event[]} */
  const events = [];
  /** @type {{ reason: string }[]} */
  const skipped = [];
  /** @type {string[]} */
  const warnings = [];
  /** @type {{ uid: string, slot: string }[]} */
  const cancelledSlots = [];
  /** @type {string[]} */
  let current = [];
  let inEvent = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === 'BEGIN:VEVENT') {
      inEvent = true;
      current = [];
      continue;
    }
    if (trimmed === 'END:VEVENT') {
      inEvent = false;
      const parsed = parseVevent(current, warnings);
      if (parsed.event) events.push(parsed.event);
      else {
        skipped.push({ reason: parsed.reason || 'событие не понято' });
        // Отменённое вхождение серии убирает свой день из повторов — как EXDATE.
        if (parsed.cancelled && parsed.slot && parsed.uid) cancelledSlots.push({ uid: parsed.uid, slot: parsed.slot });
      }
      current = [];
      continue;
    }
    if (inEvent) current.push(line);
  }

  for (const item of cancelledSlots) {
    const base = events.find((event) => event.icsUid === item.uid && !event.recurrenceId);
    if (base && !base.exdates.includes(item.slot)) base.exdates.push(item.slot);
  }

  return { events, skipped, warnings };
}

/**
 * @param {string[]} lines
 * @param {string[]} warnings
 * @returns {{ event: Event | null, reason?: string, cancelled?: boolean, uid?: string | null, slot?: string | null }}
 */
function parseVevent(lines, warnings) {
  /** @type {Record<string, string[]>} */
  const props = {};
  /** @type {Record<string, Record<string, string>>} */
  const params = {};
  let raw = '';

  for (const line of lines) {
    raw += `${raw ? '\r\n' : ''}${line}`;
    const parsed = parseContentLine(line);
    if (!parsed) continue;
    if (!props[parsed.name]) props[parsed.name] = [];
    props[parsed.name].push(parsed.value);
    params[parsed.name] = parsed.params;
  }

  const uid = props.UID && props.UID[0] ? props.UID[0].trim() : '';

  // Отменённое событие в живую повестку не попадает: это зеркало чужого календаря,
  // и показывать отменённую встречу как обычную — значит обманывать пользователя.
  const status = props.STATUS && props.STATUS[0] ? props.STATUS[0].trim().toUpperCase() : '';
  const recurrenceRaw = props['RECURRENCE-ID'] && props['RECURRENCE-ID'][0] ? props['RECURRENCE-ID'][0] : '';
  const recurrence = recurrenceRaw ? parseIcsDate(recurrenceRaw, params['RECURRENCE-ID'] || {}) : null;
  if (status === 'CANCELLED') {
    return {
      event: null,
      reason: 'событие отменено в календаре-источнике (STATUS:CANCELLED)',
      cancelled: true,
      uid: uid || null,
      slot: recurrence ? recurrence.iso : null,
    };
  }

  const startRaw = props.DTSTART && props.DTSTART[0] ? props.DTSTART[0] : '';
  if (!startRaw) return { event: null, reason: 'нет DTSTART' };
  const start = parseIcsDate(startRaw, params.DTSTART || {});
  if (!start) return { event: null, reason: 'DTSTART не прочитан' };

  const endRaw = props.DTEND && props.DTEND[0] ? props.DTEND[0] : '';
  let end = endRaw ? parseIcsDate(endRaw, params.DTEND || {}) : null;
  if (!end && props.DURATION && props.DURATION[0]) {
    const minutes = parseDuration(props.DURATION[0]);
    if (minutes) {
      const endDate = new Date(parseLocalIso(start.iso).getTime() + minutes * 60000);
      end = { iso: start.allDay ? addDays(start.dateKey, Math.max(1, Math.round(minutes / 1440))) : localIso(endDate), allDay: start.allDay, dateKey: start.allDay ? addDays(start.dateKey, Math.max(1, Math.round(minutes / 1440))) : localDateKey(endDate) };
    }
  }
  if (!end) {
    end = start.allDay
      ? { iso: addDays(start.dateKey, 1), allDay: true, dateKey: addDays(start.dateKey, 1) }
      : { iso: shiftTime(start.iso, 60), allDay: false, dateKey: start.dateKey };
  }

  const rruleRaw = props.RRULE && props.RRULE[0] ? props.RRULE[0] : '';
  let rrule = null;
  if (rruleRaw) {
    const rule = parseRrule(rruleRaw);
    rrule = rule.supported ? normalizeRrule(rruleRaw) : rruleRaw.toUpperCase();
    if (!rule.supported) warnings.push(rule.reason || 'правило повторения не поддержано');
  }

  /** @type {string[]} */
  const exdates = [];
  for (const value of props.EXDATE || []) {
    for (const part of value.split(',')) {
      const parsedDate = parseIcsDate(part.trim(), params.EXDATE || {});
      if (parsedDate) exdates.push(parsedDate.iso);
    }
  }

  const unsupported = Object.keys(props).filter(
    (name) => !['UID', 'SUMMARY', 'DESCRIPTION', 'LOCATION', 'DTSTART', 'DTEND', 'DURATION', 'RRULE', 'EXDATE', 'RECURRENCE-ID'].includes(name),
  );
  // STATUS мы понимаем: отменённое событие пропускаем, остальные статусы просто храним как есть.
  const noisy = unsupported.filter((name) => name !== 'STATUS');
  if (noisy.length) {
    warnings.push(`свойства ${noisy.join(', ')} сохранены как есть`);
  }

  const now = new Date().toISOString();
  return {
    event: {
      id: randomUUID(),
      calendarId: '',
      title: props.SUMMARY && props.SUMMARY[0] ? unescapeText(props.SUMMARY[0]).trim() : '(без названия)',
      description: props.DESCRIPTION && props.DESCRIPTION[0] ? unescapeText(props.DESCRIPTION[0]).trim() : '',
      location: props.LOCATION && props.LOCATION[0] ? unescapeText(props.LOCATION[0]).trim() : '',
      start: start.iso,
      end: end.iso,
      allDay: Boolean(start.allDay),
      rrule,
      exdates,
      icsUid: uid || null,
      recurrenceId: recurrence ? recurrence.iso : null,
      parentId: null,
      replaces: null,
      excluded: false,
      source: 'import',
      overridden: false,
      hidden: false,
      raw: unsupported.length ? raw : null,
      briefing: '',
      briefingAt: null,
      createdAt: now,
      updatedAt: now,
    },
  };
}

/**
 * Готовит .ics файл за период.
 * @param {State} state
 * @param {string} from
 * @param {string} to
 */
export function exportIcs(state, from, to) {
  const occurrences = expandAll(state, from, to);
  const events = occurrences.map((item) => ({
    uid: item.icsUid || `${item.id}@minimax-code-calendar`,
    title: item.title,
    description: item.description,
    location: item.location,
    start: item.start,
    end: item.end,
    allDay: item.allDay,
    rrule: item.rrule,
  }));
  return { text: buildIcs(events), count: events.length };
}

/* --------------------------------------------------------- Проверки ввода --- */

/**
 * @param {unknown} value
 * @param {number} min
 * @param {number} max
 * @param {number} fallback
 * @returns {number}
 */
function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

/**
 * Проверяет и приводит поля события.
 *
 * @param {any} body
 * @param {State} state
 * @param {boolean} partial
 * @returns {{ ok: boolean, value?: Record<string, unknown>, message?: string }}
 */
export function validateEventInput(body, state, partial) {
  const input = body && typeof body === 'object' ? body : {};
  /** @type {Record<string, unknown>} */
  const value = {};

  // Название
  if (!partial || input.title !== undefined) {
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!title) return { ok: false, message: 'У события должно быть название.' };
    if (title.length > TITLE_MAX) return { ok: false, message: 'Название слишком длинное.' };
    value.title = title;
  }

  // Начало
  const hasStart = !partial || input.start !== undefined;
  let start = '';
  if (hasStart) {
    start = typeof input.start === 'string' ? input.start.trim() : '';
    if (!start) return { ok: false, message: 'Нужно время начала.' };
    if (!isValidLocalIso(start) && !isValidDateKey(start)) {
      return { ok: false, message: 'Время начала должно быть вида 2026-03-12T09:00.' };
    }
  }

  // Событие без времени считаем событием на весь день
  const allDay = input.allDay !== undefined ? Boolean(input.allDay) : hasStart && isValidDateKey(start);
  if (!partial || input.allDay !== undefined) value.allDay = allDay;

  // Конец
  const hasEnd = !partial || input.end !== undefined;
  if (hasEnd) {
    const given = typeof input.end === 'string' ? input.end.trim() : '';
    if (given && !isValidLocalIso(given) && !isValidDateKey(given)) {
      return { ok: false, message: 'Время конца должно быть вида 2026-03-12T10:00.' };
    }
    let end = given;
    if (!end) {
      // Без конца встреча длится час, а событие на весь день — один день.
      end = allDay ? addDays(isoDateKey(start), 1) : shiftTime(start, 60);
    } else if (allDay) {
      end = isValidDateKey(end) ? end : addDays(isoDateKey(start), 1);
      if (end <= isoDateKey(start)) {
        return { ok: false, message: 'Событие не может закончиться раньше, чем начаться.' };
      }
    } else if (isValidLocalIso(start) && isValidLocalIso(end) && minutesBetween(start, end) < 0) {
      return { ok: false, message: 'Событие не может закончиться раньше, чем начаться.' };
    }
    value.end = end;
  }

  // Событие на весь день хранится без времени
  if (hasStart) value.start = allDay ? isoDateKey(start) : start;

  if (input.location !== undefined || !partial) {
    const location = typeof input.location === 'string' ? input.location.trim() : '';
    if (location.length > TEXT_MAX) return { ok: false, message: 'Место слишком длинное.' };
    value.location = location;
  }

  if (input.description !== undefined || !partial) {
    const description = typeof input.description === 'string' ? input.description.trim() : '';
    if (description.length > TEXT_MAX) return { ok: false, message: 'Описание слишком длинное.' };
    value.description = description;
  }

  // Календарь
  const wantedCalendar = input.calendarId !== undefined ? input.calendarId : input.calendar;
  if (wantedCalendar !== undefined && typeof wantedCalendar === 'string' && wantedCalendar.trim()) {
    const wanted = wantedCalendar.trim();
    const found = state.calendars.find(
      (calendar) => calendar.id === wanted || calendar.name.toLowerCase() === wanted.toLowerCase(),
    );
    if (!found) return { ok: false, message: 'Такого календаря нет.' };
    value.calendarId = found.id;
  } else if (!partial) {
    value.calendarId = state.settings.defaultCalendarId || (state.calendars[0] ? state.calendars[0].id : '');
  }

  // Повторение
  if (input.repeat !== undefined || input.rrule !== undefined) {
    const raw = input.repeat !== undefined ? input.repeat : input.rrule;
    if (typeof raw === 'string' && raw.trim()) {
      const words = parseRepeatWords(raw);
      if (words) value.rrule = words;
      else if (/^FREQ=/i.test(raw.trim())) value.rrule = normalizeRrule(raw.trim());
      else return { ok: false, message: 'Не понял, как повторять. Скажите «каждый понедельник», «ежедневно» или «по будням».' };
    } else {
      value.rrule = null;
    }
  }

  if (!partial && value.calendarId === '') {
    return { ok: false, message: 'Создайте календарь, в который положить событие.' };
  }

  // Какое именно вхождение правится и вся ли серия целиком.
  if (partial) {
    if (input.occurrenceStart !== undefined) {
      const slot = typeof input.occurrenceStart === 'string' ? input.occurrenceStart.trim() : '';
      if (slot) {
        if (!isValidLocalIso(slot) && !isValidDateKey(slot)) {
          return { ok: false, message: 'Вхождение должно быть вида 2026-03-12T09:00.' };
        }
        value.occurrenceStart = slot;
      }
    }
    if (input.scope !== undefined) {
      const scope = String(input.scope);
      if (scope !== 'series' && scope !== 'occurrence') {
        return { ok: false, message: 'Не понял, что править: одно событие или всю серию.' };
      }
      value.scope = scope;
    }
  }

  return { ok: true, value };
}

/**
 * @param {any} body
 * @param {State} state
 * @returns {{ ok: boolean, value?: Record<string, unknown>, message?: string }}
 */
export function validateSettingsInput(body, state) {
  const input = body && typeof body === 'object' ? body : {};
  /** @type {Record<string, unknown>} */
  const value = {};

  if (input.timezone !== undefined) {
    const timezone = typeof input.timezone === 'string' ? input.timezone.trim() : '';
    if (timezone.length > 60) return { ok: false, message: 'Название часового пояса слишком длинное.' };
    value.timezone = timezone;
  }

  if (input.weekStart !== undefined) {
    const weekStart = Number(input.weekStart);
    if (!Number.isInteger(weekStart) || weekStart < 1 || weekStart > 7) {
      return { ok: false, message: 'Начало недели — от 1 (понедельник) до 7 (воскресенье).' };
    }
    value.weekStart = weekStart;
  }

  for (const key of ['workStart', 'workEnd']) {
    if (input[key] === undefined) continue;
    const time = typeof input[key] === 'string' ? input[key].trim() : '';
    if (!/^\d{2}:\d{2}$/.test(time) || time.slice(0, 2) > '23' || time.slice(3, 5) > '59') {
      return { ok: false, message: 'Рабочие часы должны быть вида 09:00.' };
    }
    value[key] = time;
  }

  if (input.defaultCalendarId !== undefined) {
    const wanted = typeof input.defaultCalendarId === 'string' ? input.defaultCalendarId.trim() : '';
    if (wanted) {
      const found = state.calendars.find((calendar) => calendar.id === wanted);
      if (!found) return { ok: false, message: 'Такого календаря нет.' };
      value.defaultCalendarId = found.id;
    } else {
      value.defaultCalendarId = '';
    }
  }

  return { ok: true, value };
}

/* ------------------------------------------------------------- Хранилище --- */

/**
 * @param {MiniAppContext} context
 */
function createStore(context) {
  const file = join(context.dataDir, 'calendar.json');
  const backupFile = `${file}.bak`;
  const corruptFile = `${file}.corrupt`;
  /** @type {State | null} */
  let cache = null;
  /** @type {Promise<void>} */
  let writeChain = Promise.resolve();
  /** @type {Set<(state: State) => void>} */
  const listeners = new Set();
  /** @type {{ kind: 'backup' | 'empty' } | null} */
  let recovery = null;

  /**
   * @param {State} state
   */
  const persist = async (state) => {
    const tmp = `${file}.tmp`;
    const payload = JSON.stringify(state, null, 2);
    writeChain = writeChain
      .catch(() => undefined)
      .then(async () => {
        // Предыдущее состояние остаётся рядом, чтобы случайная потеря была отменима.
        try {
          await copyFile(file, backupFile);
        } catch {
          /* копия — по возможности */
        }
        await writeFile(tmp, payload, 'utf8');
        await rename(tmp, file);
      });
    await writeChain;
  };

  /**
   * @param {State} state
   */
  const notify = async (state) => {
    if (!listeners.size) return;
    for (const listener of listeners) {
      try {
        listener(state);
      } catch {
        /* сломанный слушатель не должен ломать само изменение */
      }
    }
  };

  /**
   * Читает состояние. Битый файл не затирается: он откладывается в сторону,
   * а календарь поднимается из резервной копии.
   *
   * @returns {Promise<State>}
   */
  const load = async () => {
    if (cache) return cache;
    /** @type {State} */
    let state = emptyState();
    let raw = '';
    try {
      raw = await readFile(file, 'utf8');
    } catch {
      cache = state;
      return cache;
    }
    try {
      state = normalizeState(JSON.parse(raw));
    } catch {
      try {
        await writeFile(corruptFile, raw, 'utf8');
      } catch {
        /* файл может быть недоступен — тогда просто читаем копию */
      }
      try {
        const backup = await readFile(backupFile, 'utf8');
        state = normalizeState(JSON.parse(backup));
        recovery = { kind: 'backup' };
      } catch {
        state = emptyState();
        recovery = { kind: 'empty' };
      }
    }
    cache = state;
    return cache;
  };

  /**
   * @param {(state: State) => void} listener
   */
  const onChange = (listener) => {
    listeners.add(listener);
  };

  /**
   * @param {(state: State) => Promise<State>} mutator
   */
  const change = async (mutator) => {
    const state = await load();
    const next = await mutator(state);
    cache = next;
    await persist(next);
    await notify(next);
    return next;
  };

  /**
   * @param {Partial<Calendar> & { name: string }} input
   * @returns {Promise<Calendar>}
   */
  const createCalendar = async (input) => {
    const state = await load();
    const used = new Set(state.calendars.map((calendar) => calendar.color));
    let color = typeof input.color === 'string' && /^#[0-9a-f]{6}$/i.test(input.color.trim()) ? input.color.trim() : '';
    if (!color) {
      color = CALENDAR_COLORS.find((item) => !used.has(item)) || CALENDAR_COLORS[state.calendars.length % CALENDAR_COLORS.length];
    }
    const calendar = {
      id: randomUUID(),
      name: input.name,
      color,
      source: input.source === 'import' ? 'import' : 'local',
      hidden: false,
      createdAt: new Date().toISOString(),
    };
    await change((current) => ({
      ...current,
      calendars: [...current.calendars, calendar],
      settings: {
        ...current.settings,
        defaultCalendarId: current.settings.defaultCalendarId || calendar.id,
      },
    }));
    return calendar;
  };

  /**
   * @param {string} id
   * @param {any} patch
   */
  const updateCalendar = async (id, patch) => {
    const state = await load();
    const found = state.calendars.find((calendar) => calendar.id === id);
    if (!found) return { ok: false, message: 'Календарь не найден.' };
    /** @type {Partial<Calendar>} */
    const next = { ...found };
    if (typeof patch.name === 'string') {
      const name = patch.name.trim();
      if (!name) return { ok: false, message: 'Название календаря не может быть пустым.' };
      if (name.length > NAME_MAX) return { ok: false, message: 'Название календаря слишком длинное.' };
      next.name = name;
    }
    if (typeof patch.color === 'string') {
      const color = patch.color.trim();
      if (!/^#[0-9a-f]{6}$/i.test(color)) return { ok: false, message: 'Цвет должен быть вида #017cff.' };
      next.color = color;
    }
    if (patch.hidden !== undefined) next.hidden = Boolean(patch.hidden);
    await change((current) => ({
      ...current,
      calendars: current.calendars.map((calendar) => (calendar.id === id ? next : calendar)),
    }));
    return { ok: true, calendar: next };
  };

  /**
   * @param {string} id
   */
  const removeCalendar = async (id) => {
    const state = await load();
    if (!state.calendars.some((calendar) => calendar.id === id)) return { ok: false, message: 'Календарь не найден.' };
    await change((current) => ({
      ...current,
      calendars: current.calendars.filter((calendar) => calendar.id !== id),
      events: current.events.filter((event) => event.calendarId !== id),
      settings: {
        ...current.settings,
        defaultCalendarId: current.settings.defaultCalendarId === id ? '' : current.settings.defaultCalendarId,
      },
    }));
    return { ok: true };
  };

  /**
   * @param {string} calendarId
   * @param {Event[]} events
   */
  const replaceCalendarEvents = async (calendarId, events) => {
    await change((current) => ({
      ...current,
      events: [
        ...current.events.filter((event) => event.calendarId !== calendarId),
        ...events.map((event) => ({ ...event, calendarId })),
      ],
    }));
  };

  /**
   * @param {Record<string, unknown>} input
   */
  const createEvent = async (input) => {
    const now = new Date().toISOString();
    const event = {
      id: randomUUID(),
      calendarId: String(input.calendarId || ''),
      title: String(input.title || ''),
      description: String(input.description || ''),
      location: String(input.location || ''),
      start: String(input.start || ''),
      end: String(input.end || ''),
      allDay: Boolean(input.allDay),
      rrule: input.rrule === undefined || input.rrule === null ? null : String(input.rrule),
      exdates: [],
      icsUid: null,
      recurrenceId: null,
      parentId: null,
      replaces: null,
      excluded: false,
      source: 'local',
      overridden: false,
      hidden: false,
      raw: null,
      briefing: '',
      briefingAt: null,
      createdAt: now,
      updatedAt: now,
    };
    await change((current) => ({ ...current, events: [...current.events, event] }));
    return event;
  };

  /**
   * Меняет событие. Чужое событие не переписывается: для него создаётся
   * локальная копия — одно вхождение или вся серия, а оригинал остаётся как был.
   *
   * @param {string} id
   * @param {Record<string, unknown>} patch
   */
  const updateEvent = async (id, patch) => {
    const state = await load();
    const found = state.events.find((event) => event.id === id);
    if (!found) return { ok: false, message: 'Событие не найдено.' };
    const now = new Date().toISOString();

    // Если начало двигают, а конец не трогают, конец сдвигается на ту же величину.
    const shiftEnd = (baseStart, baseEnd, nextStart) => {
      if (nextStart === baseStart) return baseEnd;
      if (isValidLocalIso(baseStart) && isValidLocalIso(baseEnd) && isValidLocalIso(nextStart)) {
        return shiftTime(baseEnd, minutesBetween(baseStart, nextStart));
      }
      if (isValidDateKey(baseStart) && isValidDateKey(baseEnd) && isValidDateKey(nextStart)) {
        return addDays(baseEnd, daysBetween(baseStart, nextStart));
      }
      return baseEnd;
    };

    const nextStart = patch.start !== undefined ? String(patch.start) : found.start;
    const nextEnd = patch.end !== undefined ? String(patch.end) : shiftEnd(found.start, found.end, nextStart);
    const title = patch.title !== undefined ? String(patch.title) : found.title;
    const description = patch.description !== undefined ? String(patch.description) : found.description;
    const location = patch.location !== undefined ? String(patch.location) : found.location;
    const allDay = patch.allDay !== undefined ? Boolean(patch.allDay) : found.allDay;
    const calendarId = patch.calendarId !== undefined ? String(patch.calendarId) : found.calendarId;

    // «Вся серия» — правим целиком, иначе правим одно вхождение.
    const slot = patch.scope === 'series' ? null : resolveSlot(state, found, patch.occurrenceStart);

    // Своё событие: правим на месте.
    if (found.source === 'local' && !found.overridden && !found.excluded) {
      if (slot && found.rrule) {
        // Повторяющееся: правим одно вхождение, остальные остаются как были.
        const override = {
          ...found,
          id: randomUUID(),
          title,
          description,
          location,
          start: nextStart,
          end: nextEnd,
          allDay,
          calendarId,
          rrule: null,
          parentId: found.id,
          recurrenceId: slot,
          overridden: true,
          updatedAt: now,
        };
        await change((current) => ({ ...current, events: [...replaceSlot(current.events, override), override] }));
        return { ok: true, event: override };
      }
      const next = {
        ...found,
        title,
        description,
        location,
        start: nextStart,
        end: nextEnd,
        allDay,
        calendarId,
        rrule: patch.rrule !== undefined ? patch.rrule : found.rrule,
        updatedAt: now,
      };
      await change((current) => ({
        ...current,
        events: current.events.map((event) => (event.id === id ? next : event)),
      }));
      return { ok: true, event: next };
    }

    // Чужое событие: поверх оригинала живёт локальная копия.
    if (slot) {
      const override = {
        ...found,
        id: randomUUID(),
        title,
        description,
        location,
        start: nextStart,
        end: nextEnd,
        allDay,
        calendarId,
        rrule: null,
        parentId: seriesIdOf(state, found),
        recurrenceId: slot,
        replaces: null,
        excluded: false,
        overridden: true,
        updatedAt: now,
      };
      await change((current) => ({ ...current, events: [...replaceSlot(current.events, override), override] }));
      return { ok: true, event: override };
    }

    // Вся серия целиком: своя копия поверх чужой, перенесённые вхождения — тоже.
    const replacement = {
      ...found,
      id: randomUUID(),
      title,
      description,
      location,
      start: nextStart,
      end: nextEnd,
      allDay,
      calendarId,
      rrule: patch.rrule !== undefined ? patch.rrule : found.rrule,
      replaces: found.id,
      parentId: null,
      recurrenceId: null,
      excluded: false,
      source: 'local',
      overridden: true,
      updatedAt: now,
    };
    await change((current) => ({
      ...current,
      events: [
        ...current.events.map((event) =>
          found.icsUid && event.icsUid === found.icsUid && event.recurrenceId
            ? { ...event, hidden: true, updatedAt: now }
            : event,
        ),
        replacement,
      ],
    }));
    return { ok: true, event: replacement };
  };

  /**
   * Убирает событие. Чужое событие не стирается: его просто не видно у себя.
   *
   * @param {string} id
   * @param {string} [occurrenceStart]
   */
  const removeEvent = async (id, occurrenceStart) => {
    const state = await load();
    const found = state.events.find((event) => event.id === id);
    if (!found) return { ok: false, message: 'Событие не найдено.' };
    const now = new Date().toISOString();
    const slot = resolveSlot(state, found, occurrenceStart);

    // Одно вхождение: вместо него остаётся запись «у нас этого нет».
    if (slot) {
      const exclusion = makeExclusion(found, seriesIdOf(state, found), slot, now);
      await change((current) => ({ ...current, events: [...replaceSlot(current.events, exclusion), exclusion] }));
      return { ok: true, excluded: true };
    }

    // Чужое событие целиком: прячем у себя, оригинал не трогаем.
    if (found.source === 'import' && !found.overridden) {
      await change((current) => ({
        ...current,
        events: current.events.map((event) => (event.id === id ? { ...event, hidden: true, updatedAt: now } : event)),
      }));
      return { ok: true, hidden: true };
    }

    // Своё событие: удаляем насовсем.
    await change((current) => ({ ...current, events: current.events.filter((event) => event.id !== id) }));
    return { ok: true, hidden: false };
  };

  /**
   * @param {Record<string, unknown>} patch
   */
  const updateSettings = async (patch) => {
    const state = await load();
    const next = { ...state.settings, ...patch };
    await change((current) => ({ ...current, settings: next }));
    return next;
  };

  /**
   * Пишет справку в событие.
   *
   * @param {string} eventId
   * @param {string} text
   * @returns {Promise<boolean>} true — справка легла в событие; false — события уже нет.
   */
  const setBriefing = async (eventId, text) => {
    let saved = false;
    await change((current) => ({
      ...current,
      events: current.events.map((event) => {
        if (event.id !== eventId) return event;
        saved = true;
        return { ...event, briefing: text, briefingAt: new Date().toISOString() };
      }),
    }));
    return saved;
  };

  const reset = async () => {
    await change(() => emptyState());
  };

  /**
   * Убирает всё, что пришло извне: импортированные календари и их события.
   * Свои календари и свои события остаются.
   */
  const purgeImported = async () => {
    await change((current) => {
      const importedIds = new Set(current.calendars.filter((calendar) => calendar.source === 'import').map((calendar) => calendar.id));
      return {
        ...current,
        calendars: current.calendars.filter((calendar) => !importedIds.has(calendar.id)),
        events: current.events.filter((event) => !importedIds.has(event.calendarId)),
        settings: {
          ...current.settings,
          defaultCalendarId: importedIds.has(current.settings.defaultCalendarId) ? '' : current.settings.defaultCalendarId,
        },
      };
    });
  };

  return {
    load,
    onChange,
    createCalendar,
    updateCalendar,
    removeCalendar,
    replaceCalendarEvents,
    createEvent,
    updateEvent,
    removeEvent,
    updateSettings,
    setBriefing,
    reset,
    purgeImported,
    get notice() {
      return recovery;
    },
  };
}

/**
 * @returns {State}
 */
function emptyState() {
  return {
    schemaVersion: 1,
    settings: {
      timezone: 'Europe/Moscow',
      weekStart: 1,
      workStart: '09:00',
      workEnd: '18:00',
      defaultCalendarId: '',
    },
    calendars: [],
    events: [],
  };
}

/**
 * Приводит файл к нашей форме: неизвестное и битое не ломает календарь.
 * @param {any} raw
 * @returns {State}
 */
export function normalizeState(raw) {
  const base = emptyState();
  if (!raw || typeof raw !== 'object') return base;
  const settings = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
  const weekStart = Number(settings.weekStart);
  base.settings = {
    timezone: typeof settings.timezone === 'string' && settings.timezone ? settings.timezone : base.settings.timezone,
    weekStart: Number.isInteger(weekStart) && weekStart >= 1 && weekStart <= 7 ? weekStart : base.settings.weekStart,
    workStart: typeof settings.workStart === 'string' && /^\d{2}:\d{2}$/.test(settings.workStart) ? settings.workStart : base.settings.workStart,
    workEnd: typeof settings.workEnd === 'string' && /^\d{2}:\d{2}$/.test(settings.workEnd) ? settings.workEnd : base.settings.workEnd,
    defaultCalendarId: typeof settings.defaultCalendarId === 'string' ? settings.defaultCalendarId : '',
  };

  base.calendars = Array.isArray(raw.calendars)
    ? raw.calendars
        .filter((calendar) => calendar && typeof calendar.id === 'string')
        .map((calendar) => ({
          id: calendar.id,
          name: typeof calendar.name === 'string' && calendar.name ? calendar.name : 'Календарь',
          color: typeof calendar.color === 'string' && /^#[0-9a-f]{6}$/i.test(calendar.color) ? calendar.color : CALENDAR_COLORS[0],
          source: calendar.source === 'import' ? 'import' : 'local',
          hidden: Boolean(calendar.hidden),
          createdAt: typeof calendar.createdAt === 'string' ? calendar.createdAt : new Date().toISOString(),
        }))
    : [];

  base.events = Array.isArray(raw.events)
    ? raw.events
        .filter((event) => event && typeof event.id === 'string' && typeof event.start === 'string')
        .map((event) => ({
          id: event.id,
          calendarId: typeof event.calendarId === 'string' ? event.calendarId : '',
          title: typeof event.title === 'string' && event.title ? event.title : '(без названия)',
          description: typeof event.description === 'string' ? event.description : '',
          location: typeof event.location === 'string' ? event.location : '',
          start: event.start,
          end: typeof event.end === 'string' && event.end ? event.end : event.start,
          allDay: Boolean(event.allDay),
          rrule: typeof event.rrule === 'string' && event.rrule ? event.rrule : null,
          exdates: Array.isArray(event.exdates) ? event.exdates.filter((value) => typeof value === 'string') : [],
          icsUid: typeof event.icsUid === 'string' ? event.icsUid : null,
          recurrenceId: typeof event.recurrenceId === 'string' ? event.recurrenceId : null,
          parentId: typeof event.parentId === 'string' ? event.parentId : null,
          replaces: typeof event.replaces === 'string' ? event.replaces : null,
          excluded: Boolean(event.excluded),
          source: event.source === 'import' ? 'import' : 'local',
          overridden: Boolean(event.overridden),
          hidden: Boolean(event.hidden),
          raw: typeof event.raw === 'string' ? event.raw : null,
          briefing: typeof event.briefing === 'string' ? event.briefing : '',
          briefingAt: typeof event.briefingAt === 'string' ? event.briefingAt : null,
          createdAt: typeof event.createdAt === 'string' ? event.createdAt : new Date().toISOString(),
          updatedAt: typeof event.updatedAt === 'string' ? event.updatedAt : new Date().toISOString(),
        }))
    : [];

  return base;
}

/* ---------------------------------------------------------- Запуск агента --- */

/**
 * Готовит справку к событию: агент читает файлы и задачи пользователя и
 * пишет короткую записку, которую видно на карточке события.
 *
 * @param {MiniAppContext} context
 * @param {ReturnType<typeof createStore>} store
 * @param {(event: string, data: unknown) => void} broadcast
 */
function createAgentRunner(context, store, broadcast) {
  /** @type {Map<string, { controller: AbortController, eventId: string }>} */
  const running = new Map();

  /**
   * @param {any} event
   * @returns {string}
   */
  const buildPrompt = (event) => {
    const lines = [
      'Ты готовишь справку к событию из календаря пользователя.',
      '',
      `Событие: ${event.title}`,
      `Когда: ${event.start}${event.end && event.end !== event.start ? ` — ${event.end}` : ''}`,
    ];
    if (event.location) lines.push(`Место: ${event.location}`);
    if (event.description) lines.push(`Описание: ${event.description}`);
    if (event.calendarName) lines.push(`Календарь: ${event.calendarName}`);
    lines.push(
      '',
      'Что нужно сделать:',
      '1. Поищи в рабочей папке пользователя файлы и заметки по теме события (через поиск по файлам и свои инструменты).',
      '2. Собери короткую справку: о чём событие, что пользователю нужно подготовить, какие материалы уже есть.',
      '3. Если ничего не нашлось — так и напиши, не выдумывай.',
      '4. Ответь по-русски, списком, не длиннее 15 строк.',
      '',
      `Id события: ${event.id}`,
    );
    return lines.join('\n');
  };

  /**
   * @param {string} eventId
   * @param {string} [occurrenceStart]
   */
  const start = async (eventId, occurrenceStart) => {
    const state = await store.load();
    const found = state.events.find((event) => event.id === eventId);
    if (!found) return { ok: false, message: 'Событие не найдено.' };
    if (running.size >= 3) return { ok: false, message: 'Слишком много подготовок одновременно.' };

    const requestId = randomUUID();
    const controller = new AbortController();
    running.set(requestId, { controller, eventId });
    broadcast('agent', { requestId, state: 'running', text: '' });

    const event = {
      ...found,
      calendarName: calendarNameOf(state, found.calendarId),
    };
    // Повтор: агент готовит справку к тому вхождению, которое нажали.
    if (occurrenceStart) {
      const day = String(occurrenceStart).slice(0, 10);
      const slot = resolveSlot(state, found, occurrenceStart);
      const occurrences = expandEvent(found, day, day);
      const occurrence = occurrences.find((item) => item.start === slot) || occurrences[0];
      if (occurrence) {
        event.start = occurrence.start;
        event.end = occurrence.end;
      }
    }
    const prompt = buildPrompt(event);

    void run(requestId, prompt, controller, eventId);
    return { ok: true, requestId };
  };

  /**
   * @param {string} requestId
   * @param {string} prompt
   * @param {AbortController} controller
   * @param {string} eventId
   */
  const run = async (requestId, prompt, controller, eventId) => {
    let text = '';
    try {
      /** @type {any} */
      const result = await context.agent.run(
        { text: prompt },
        {
          signal: controller.signal,
          onEvent: (event) => {
            const type = event && typeof event.type === 'string' ? event.type : '';
            if (type !== 'text.delta') return;
            text += String(event.text || '');
            broadcast('agent', { requestId, state: 'running', text });
          },
        },
      );
      const finalText = result && typeof result.text === 'string' && result.text ? result.text : text;
      if (finalText) {
        const saved = await store.setBriefing(eventId, finalText.slice(0, 4000));
        if (!saved) {
          // Событие удалили, пока Агент готовил справку: тексту некуда лечь.
          broadcast('agent', { requestId, state: 'error', text: 'Событие удалено, справка не сохранена.' });
        } else {
          broadcast('agent', { requestId, state: 'done', text: finalText });
        }
      } else {
        broadcast('agent', { requestId, state: 'done', text: '' });
      }
    } catch (error) {
      const code = String((error && error.code) || 'unknown');
      const message = String((error && error.message) || error || 'Не удалось подготовить.');
      // Пользователь остановил подготовку — это не поломка.
      if (code === 'REQUEST_CANCELLED' || code === 'ABORT_ERR' || /cancell?ed/i.test(message)) {
        broadcast('agent', { requestId, state: 'cancelled', text: '' });
      } else {
        broadcast('agent', { requestId, state: 'error', text: message.slice(0, 500) });
      }
    } finally {
      running.delete(requestId);
    }
  };

  /**
   * @param {string} requestId
   */
  const cancel = (requestId) => {
    const entry = running.get(requestId);
    if (!entry) return;
    entry.controller.abort();
    running.delete(requestId);
    broadcast('agent', { requestId, state: 'cancelled', text: '' });
  };

  return { start, cancel };
}

/* ------------------------------------------------------------- Помощники --- */

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<any>}
 */
async function readJson(request) {
  const raw = await readBody(request);
  if (!raw || typeof raw !== 'object') return {};
  return raw;
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<string>}
 */
async function readBody(request) {
  /** @type {Buffer[]} */
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error('body_too_large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return '';
  try {
    return JSON.parse(text);
  } catch {
    return '';
  }
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {unknown} payload
 */
function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(body)),
    'cache-control': 'no-store',
  });
  response.end(body);
}
