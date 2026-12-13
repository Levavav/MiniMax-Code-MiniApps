(() => {
  'use strict';

  const BASE = new URL('.', window.location.href).pathname.replace(/\/+$/, '');
  const api = (path) => `${BASE}/api${path}`;
  const i18n = window.CalendarI18n;
  const t = (key, params) => i18n.t(key, params);
  // Тексты, которые уходят Агенту, всегда остаются русскими.
  const tRu = (key, params) => (typeof i18n.tRu === 'function' ? i18n.tRu(key, params) : i18n.t(key, params));

  // Помощники моушна лежат в отдельном файле, чтобы тесты проверяли их без
  // браузера. Календарь работает и тогда, когда файла нет.
  const motion = window.CalendarMotion || {
    clamp01: (value) => Math.min(1, Math.max(0, Number(value) || 0)),
    easeOutCubic: (progress) => Math.min(1, Math.max(0, Number(progress) || 0)),
    easeSpring: (progress) => Math.min(1, Math.max(0, Number(progress) || 0)),
    minutesOfDay: () => 0,
    durationMinutes: () => 0,
    slotMinutes: () => 0,
    fitsInWindow: () => false,
    mondayIndex: () => 0,
    weekdayIndex: () => 0,
    monthGridOffset: () => 0,
    staggerDelay: () => 0,
    runProgress: () => 0,
    prefersReducedMotion: () => false,
  };

  const VIEW_KEY = 'calendar:view';
  const THEME_KEY = 'calendar:theme';
  const THEME_MODES = ['auto', 'light', 'dark'];
  const TABS = ['today', 'grid', 'calendars', 'settings'];
  const GRID_MODES = ['week', 'month'];
  const PALETTE = ['#017cff', '#02aeff', '#76b9ed', '#04b54b', '#f56811', '#f73646', '#8a5cf6', '#171717'];
  const UPCOMING_DAYS = 60;
  const UPCOMING_LIMIT = 3;

  const state = {
    settings: {
      timezone: 'Europe/Moscow',
      weekStart: 1,
      workStart: '09:00',
      workEnd: '18:00',
      defaultCalendarId: '',
    },
    calendars: [],
    events: [],
    today: { date: '', events: [], slots: [], needsDecision: [] },
    upcoming: [],
    range: { from: '', to: '', events: [] },
    tab: 'today',
    gridMode: 'week',
    anchor: '',
    loading: true,
    error: '',
    /** @type {Map<string, { requestId: string, eventId: string, state: string, text: string, fill: boolean }>} */
    runs: new Map(),
    settingsDirty: false,
  };

  /** Событие, которое сейчас правится в окне. */
  let editingId = '';
  /** Вхождение серии, которое сейчас правится: начало повтора. */
  let editingOccurrenceStart = '';
  /** Календарь, который переименовывается прямо в списке. */
  let renamingCalendarId = '';
  /** Календарь, для которого раскрыта палитра цветов. */
  let paletteCalendarId = '';
  /** Показывается ли строка создания календаря. */
  let newCalendarOpen = false;
  /** Черновик названия, пока его правят прямо в списке. */
  let renameDraft = '';
  /** Черновик названия нового календаря. */
  let newCalendarDraft = '';

  const el = {
    refresh: document.getElementById('refresh'),
    langToggle: document.getElementById('lang-toggle'),
    langLabel: document.getElementById('lang-label'),
    themeToggle: document.getElementById('theme-toggle'),
    themeLabel: document.getElementById('theme-label'),
    newEvent: document.getElementById('new-event'),
    errorBanner: document.getElementById('error-banner'),
    errorText: document.getElementById('error-text'),
    retry: document.getElementById('retry'),
    todayDay: document.getElementById('today-day'),
    todayFull: document.getElementById('today-full'),
    todayCount: document.getElementById('today-count'),
    todayTimeline: document.getElementById('today-timeline'),
    todaySlots: document.getElementById('today-slots'),
    todaySlotsHint: document.getElementById('today-slots-hint'),
    todayDecision: document.getElementById('today-decision'),
    todayNext: document.getElementById('today-next'),
    gridPrev: document.getElementById('grid-prev'),
    gridNext: document.getElementById('grid-next'),
    gridToday: document.getElementById('grid-today'),
    gridRange: document.getElementById('grid-range'),
    gridMode: document.getElementById('grid-mode'),
    gridHead: document.getElementById('grid-head'),
    gridBody: document.getElementById('grid-body'),
    gridEmpty: document.getElementById('grid-empty'),
    calendarAdd: document.getElementById('calendar-add'),
    calendarImport: document.getElementById('calendar-import'),
    calendarExport: document.getElementById('calendar-export'),
    importFile: document.getElementById('import-file'),
    calendars: document.getElementById('calendars'),
    settingDefaultCalendar: document.getElementById('setting-default-calendar'),
    settingWeekStart: document.getElementById('setting-week-start'),
    settingTimezone: document.getElementById('setting-timezone'),
    settingWorkStart: document.getElementById('setting-work-start'),
    settingWorkEnd: document.getElementById('setting-work-end'),
    settingsSave: document.getElementById('settings-save'),
    settingsSaved: document.getElementById('settings-saved'),
    settingsDeleteImported: document.getElementById('settings-delete-imported'),
    settingsReset: document.getElementById('settings-reset'),
    eventDialog: document.getElementById('event-dialog'),
    eventDialogTitle: document.getElementById('event-dialog-title'),
    eventForm: document.getElementById('event-form'),
    eventTitle: document.getElementById('event-title'),
    eventTitleError: document.getElementById('event-title-error'),
    eventCalendar: document.getElementById('event-calendar'),
    eventStart: document.getElementById('event-start'),
    eventEnd: document.getElementById('event-end'),
    eventAllDay: document.getElementById('event-all-day'),
    eventLocation: document.getElementById('event-location'),
    eventDescription: document.getElementById('event-description'),
    eventRepeat: document.getElementById('event-repeat'),
    eventRepeatField: document.getElementById('event-repeat-field'),
    eventScope: document.getElementById('event-scope'),
    eventScopeField: document.getElementById('event-scope-field'),
    eventError: document.getElementById('event-error'),
    eventDelete: document.getElementById('event-delete'),
    eventPrepare: document.getElementById('event-prepare'),
    eventToChat: document.getElementById('event-to-chat'),
    dayDialog: document.getElementById('day-dialog'),
    dayDialogDate: document.getElementById('day-dialog-date'),
    dayDialogEvents: document.getElementById('day-dialog-events'),
    dayDialogAdd: document.getElementById('day-dialog-add'),
    confirmDialog: document.getElementById('confirm-dialog'),
    confirmTitle: document.getElementById('confirm-title'),
    confirmText: document.getElementById('confirm-text'),
    confirmOk: document.getElementById('confirm-ok'),
    toast: document.getElementById('toast'),
    toastText: document.getElementById('toast-text'),
  };

  /** Элемент, которому нужно вернуть фокус после закрытия окна. */
  const focusBefore = new WeakMap();
  let toastTimer = 0;
  let refreshTimer = 0;

  /* ---------------- Уведомления ---------------- */

  /**
   * Всплывающее сообщение в углу: коротко, без перезагрузки страницы.
   * @param {string} message
   */
  function toast(message) {
    const text = String(message || '').trim();
    if (!text) return;
    el.toastText.textContent = text;
    el.toast.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      el.toast.hidden = true;
    }, 3600);
  }

  /* ---------------- Хранилище ---------------- */

  function readStore(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function writeStore(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      /* выбор необязателен */
    }
  }

  function saveView() {
    writeStore(VIEW_KEY, JSON.stringify({ tab: state.tab, gridMode: state.gridMode, anchor: state.anchor }));
  }

  function restoreView() {
    const raw = readStore(VIEW_KEY);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      if (TABS.includes(parsed.tab)) state.tab = parsed.tab;
      if (GRID_MODES.includes(parsed.gridMode)) state.gridMode = parsed.gridMode;
      if (typeof parsed.anchor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.anchor)) state.anchor = parsed.anchor;
    } catch {
      /* испорченное значение просто игнорируем */
    }
  }

  /* ---------------- Тема и язык ---------------- */

  function themeMode() {
    const stored = readStore(THEME_KEY);
    return THEME_MODES.includes(stored) ? stored : 'auto';
  }

  function renderThemeLabel() {
    const mode = themeMode();
    el.themeLabel.textContent = t('btn.theme', { mode: t(`btn.theme.${mode}`) });
    el.themeToggle.setAttribute('aria-label', t('btn.theme.aria', { mode: t(`btn.theme.${mode}`) }));
  }

  function applyTheme(mode) {
    if (mode === 'auto') {
      document.documentElement.removeAttribute('data-theme');
    } else {
      document.documentElement.setAttribute('data-theme', mode);
    }
    writeStore(THEME_KEY, mode);
    renderThemeLabel();
  }

  function cycleTheme() {
    const current = themeMode();
    const next = THEME_MODES[(THEME_MODES.indexOf(current) + 1) % THEME_MODES.length];
    applyTheme(next);
  }

  function renderLangLabel() {
    const next = i18n.nextLocale();
    el.langLabel.textContent = t(next === 'ru' ? 'locale.code.ru' : 'locale.code.en');
    el.langToggle.setAttribute('aria-label', t('btn.lang.aria', { name: i18n.getLocaleName() }));
  }

  function toggleLocale() {
    i18n.setLocale(i18n.nextLocale());
  }

  /* ---------------- Переводы ---------------- */

  function applyTranslations() {
    document.title = t('app.title');
    for (const node of document.querySelectorAll('[data-i18n]')) {
      node.textContent = t(node.dataset.i18n);
    }
    for (const node of document.querySelectorAll('[data-i18n-placeholder]')) {
      node.setAttribute('placeholder', t(node.dataset.i18nPlaceholder));
    }
    for (const node of document.querySelectorAll('[data-i18n-aria]')) {
      node.setAttribute('aria-label', t(node.dataset.i18nAria));
    }
    renderThemeLabel();
    renderLangLabel();
  }

  /* ---------------- Даты ---------------- */

  function todayKey() {
    const now = new Date();
    const offset = now.getTimezoneOffset();
    return new Date(now.getTime() - offset * 60000).toISOString().slice(0, 10);
  }

  function addDays(key, days) {
    const parts = String(key || '').slice(0, 10).split('-').map(Number);
    if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) return todayKey();
    const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + Number(days || 0)));
    return date.toISOString().slice(0, 10);
  }

  function monthKey(key) {
    return String(key || '').slice(0, 7);
  }

  function startOfWeek(key, weekStart) {
    const index = motion.weekdayIndex(key, weekStart);
    return addDays(key, index < 0 ? 0 : -index);
  }

  function startOfMonth(key) {
    return `${monthKey(key)}-01`;
  }

  function endOfMonth(key) {
    const parts = monthKey(key).split('-').map(Number);
    if (parts.length !== 2 || parts.some((part) => !Number.isFinite(part))) return todayKey();
    return new Date(Date.UTC(parts[0], parts[1], 0)).toISOString().slice(0, 10);
  }

  function weekStartIndex() {
    return ((Number(state.settings.weekStart) || 1) - 1 + 7) % 7;
  }

  /** Период, который показывает сетка. */
  function gridRange() {
    if (state.gridMode === 'month') {
      const first = startOfMonth(state.anchor);
      const offset = motion.monthGridOffset(first, state.settings.weekStart);
      const from = addDays(first, -offset);
      return { from, to: addDays(from, 41) };
    }
    const from = startOfWeek(state.anchor, state.settings.weekStart);
    return { from, to: addDays(from, 6) };
  }

  function rangeLabel(range) {
    if (state.gridMode === 'month') {
      const parts = monthKey(state.anchor).split('-');
      return t('grid.range.month', { month: t(`month.full.${Number(parts[1]) - 1}`), year: parts[0] });
    }
    return t('grid.range.week', { from: i18n.formatDate(range.from), to: i18n.formatDate(range.to) });
  }

  /* ---------------- События ---------------- */

  function eventStart(event) {
    return String((event && (event.occurrenceStart || event.start)) || '');
  }

  function eventEnd(event) {
    return String((event && (event.occurrenceEnd || event.end)) || '');
  }

  function eventDate(event) {
    return eventStart(event).slice(0, 10);
  }

  function isAllDay(event) {
    return Boolean(event && event.allDay) || eventStart(event).length < 16;
  }

  function byStart(left, right) {
    const a = eventStart(left);
    const b = eventStart(right);
    if (a === b) return String(left.title || '').localeCompare(String(right.title || ''));
    return a < b ? -1 : 1;
  }

  function findEvent(id) {
    const key = String(id || '');
    return state.events.find((event) => String(event.id || '') === key) || null;
  }

  /**
   * Ищет конкретное вхождение повтора, а не первое событие с таким же id.
   * @param {string} eventId
   * @param {string} occurrenceStart
   * @returns {any}
   */
  function findOccurrence(eventId, occurrenceStart) {
    const key = String(eventId || '');
    const slot = String(occurrenceStart || '');
    const pool = []
      .concat(Array.isArray(state.today.events) ? state.today.events : [])
      .concat(Array.isArray(state.upcoming) ? state.upcoming : [])
      .concat(Array.isArray(state.range.events) ? state.range.events : []);
    const match = pool.find((event) => String(event.id || '') === key && (!slot || eventStart(event) === slot));
    return match || findEvent(key);
  }

  function calendarById(id) {
    const key = String(id || '');
    return state.calendars.find((calendar) => String(calendar.id || '') === key) || null;
  }

  function calendarVisible(id) {
    const calendar = calendarById(id);
    return calendar ? !calendar.hidden : true;
  }

  function calendarColor(id) {
    const calendar = calendarById(id);
    const color = calendar && typeof calendar.color === 'string' ? calendar.color : '';
    return /^#[0-9a-fA-F]{6}$/.test(color) ? color : PALETTE[0];
  }

  /** Повтор события: нормализованный rrule превращается в обычное слово. */
  function repeatFromRrule(rrule) {
    const text = String(rrule || '').trim().toUpperCase();
    if (!text) return '';
    if (text.includes('BYDAY=')) {
      const days = text
        .split('BYDAY=')[1]
        .split(';')[0]
        .split(',')
        .map((day) => day.trim());
      if (days.length === 1) {
        const map = {
          MO: 'every monday',
          TU: 'every tuesday',
          WE: 'every wednesday',
          TH: 'every thursday',
          FR: 'every friday',
          SA: 'every saturday',
          SU: 'every sunday',
        };
        if (map[days[0]]) return map[days[0]];
      }
      if (days.join(',') === 'MO,TU,WE,TH,FR') return 'every weekday';
    }
    if (text.includes('FREQ=DAILY')) return 'daily';
    if (text.includes('FREQ=MONTHLY')) return 'monthly';
    if (text.includes('FREQ=YEARLY')) return 'yearly';
    if (text.includes('FREQ=WEEKLY')) return 'weekly';
    return '';
  }

  /* ---------------- Запросы к сервису ---------------- */

  async function request(path, options) {
    const response = await fetch(api(path), {
      headers: { 'content-type': 'application/json' },
      ...options,
    });
    let payload = {};
    try {
      payload = await response.json();
    } catch {
      payload = {};
    }
    if (!response.ok) {
      throw new Error(payload.message || t('error.generic'));
    }
    return payload;
  }

  function applyState(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.settings && typeof payload.settings === 'object') {
      state.settings = {
        timezone: String(payload.settings.timezone || ''),
        weekStart: Number(payload.settings.weekStart) || 1,
        workStart: String(payload.settings.workStart || '09:00'),
        workEnd: String(payload.settings.workEnd || '18:00'),
        defaultCalendarId: String(payload.settings.defaultCalendarId || ''),
      };
    }
    if (Array.isArray(payload.calendars)) {
      state.calendars = payload.calendars.filter((item) => item && typeof item === 'object');
    }
    if (Array.isArray(payload.events)) {
      state.events = payload.events.filter((item) => item && typeof item === 'object');
    }
  }

  async function loadState() {
    state.loading = true;
    render();
    try {
      const payload = await request('/state');
      applyState(payload);
      state.error = '';
    } catch (error) {
      state.error = error instanceof Error ? error.message : t('error.load');
    } finally {
      state.loading = false;
      render();
    }
  }

  async function loadToday() {
    try {
      const payload = await request('/today');
      state.today = {
        date: String(payload.date || todayKey()),
        events: Array.isArray(payload.events) ? payload.events : [],
        slots: Array.isArray(payload.slots) ? payload.slots : [],
        needsDecision: Array.isArray(payload.needsDecision) ? payload.needsDecision : [],
      };
      state.error = '';
    } catch (error) {
      state.error = error instanceof Error ? error.message : t('error.load');
    }
    render();
  }

  async function loadUpcoming() {
    const from = addDays(todayKey(), 1);
    const to = addDays(todayKey(), UPCOMING_DAYS);
    try {
      const payload = await request(`/events?from=${from}&to=${to}`);
      const events = Array.isArray(payload.events) ? payload.events : [];
      state.upcoming = events
        .filter((event) => calendarVisible(event.calendarId))
        .sort(byStart)
        .slice(0, UPCOMING_LIMIT);
    } catch {
      state.upcoming = [];
    }
    render();
  }

  async function loadRange() {
    const range = gridRange();
    state.range = { from: range.from, to: range.to, events: [] };
    try {
      const payload = await request(`/events?from=${range.from}&to=${range.to}`);
      const events = Array.isArray(payload.events) ? payload.events : [];
      state.range.events = events.filter((event) => calendarVisible(event.calendarId)).sort(byStart);
      state.error = '';
    } catch (error) {
      state.range.events = [];
      state.error = error instanceof Error ? error.message : t('error.load');
    }
    render();
  }

  async function refreshData() {
    const jobs = [loadToday(), loadUpcoming()];
    if (state.tab === 'grid') jobs.push(loadRange());
    await Promise.all(jobs);
  }

  function scheduleRefresh() {
    window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => {
      void refreshData();
    }, 250);
  }

  /* ---------------- Живой канал ---------------- */

  /** @type {EventSource | null} */
  let liveSource = null;

  function openLiveUpdates() {
    if (typeof EventSource === 'undefined') return;
    if (liveSource) return;
    try {
      liveSource = new EventSource(`${BASE}/api/events`);
    } catch {
      liveSource = null;
      return;
    }

    // Сервис присылает всё состояние после каждого изменения.
    liveSource.addEventListener('state', (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (!payload || typeof payload !== 'object') return;
        applyState(payload);
        state.error = '';
        render();
        scheduleRefresh();
      } catch {
        /* сломанное событие не должно ломать страницу */
      }
    });

    // Ответы Агента приходят сюда же.
    liveSource.addEventListener('agent', (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (!payload || typeof payload !== 'object') return;
        const requestId = String(payload.requestId || '');
        if (!requestId) return;
        const run = state.runs.get(requestId);
        if (!run) return;
        const next = String(payload.state || run.state);
        if (typeof payload.text === 'string') run.text = payload.text;
        run.state = next;
        if (next === 'done' && run.fill) void fillDescription(run);
        render();
      } catch {
        /* сломанное событие не должно ломать страницу */
      }
    });
  }

  function closeLiveUpdates() {
    if (!liveSource) return;
    try {
      liveSource.close();
    } catch {
      /* уже закрыт */
    }
    liveSource = null;
  }

  /* ---------------- Агент ---------------- */

  function runForEvent(eventId) {
    const key = String(eventId || '');
    for (const run of state.runs.values()) {
      if (run.eventId === key) return run;
    }
    return null;
  }

  async function startPrepare(eventId, fill, occurrenceStart) {
    const id = String(eventId || '');
    if (!id) return;
    try {
      const payload = await request('/prepare', {
        method: 'POST',
        body: JSON.stringify({ eventId: id, occurrenceStart: String(occurrenceStart || '') }),
      });
      const requestId = String(payload.requestId || '');
      if (!requestId) throw new Error(t('error.generic'));
      state.runs.set(requestId, {
        requestId,
        eventId: id,
        occurrenceStart: String(occurrenceStart || ''),
        state: 'running',
        text: '',
        fill: Boolean(fill),
      });
      render();
    } catch (error) {
      toast(t('toast.error', { message: error instanceof Error ? error.message : t('error.generic') }));
    }
  }

  async function stopPrepare(eventId) {
    const run = runForEvent(eventId);
    if (!run) return;
    try {
      await request(`/prepare/${encodeURIComponent(run.requestId)}/cancel`, { method: 'POST' });
    } catch (error) {
      toast(t('toast.error', { message: error instanceof Error ? error.message : t('error.generic') }));
    }
  }

  /** Готовит описание события тем текстом, который прислал Агент. */
  async function fillDescription(run) {
    const text = String(run.text || '').trim();
    if (!text) return;
    const event = findEvent(run.eventId);
    if (event && String(event.description || '').trim()) return;
    try {
      await request(`/events/${encodeURIComponent(run.eventId)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          description: text,
          occurrenceStart: run.occurrenceStart || '',
          scope: 'occurrence',
        }),
      });
      toast(t('toast.event.updated'));
      await refreshData();
    } catch (error) {
      toast(t('toast.error', { message: error instanceof Error ? error.message : t('error.generic') }));
    }
  }

  /** Текст, который уходит в чат Host. */
  function chatPrompt(event) {
    const lines = [tRu('chat.prompt', { title: String(event.title || '') })];
    const date = eventDate(event);
    const when = isAllDay(event)
      ? i18n.formatDate(date)
      : `${i18n.formatDate(date)}, ${i18n.formatTimeOfDay(eventStart(event))}`;
    lines.push(tRu('chat.prompt.when', { when }));
    if (event.location) lines.push(tRu('chat.prompt.where', { location: String(event.location) }));
    lines.push(tRu('chat.prompt.tail'));
    return lines.join('\n');
  }

  async function toChat(event) {
    if (!event) return;
    const composer = window.miniapp && window.miniapp.host ? window.miniapp.host.composer : null;
    if (!composer || typeof composer.append !== 'function') {
      toast(t('toast.toChat.unavailable'));
      return;
    }
    try {
      await composer.append(chatPrompt(event));
      toast(t('toast.toChat'));
    } catch (error) {
      const code = error && typeof error.code === 'string' ? error.code : '';
      toast(code === 'USER_CANCELLED' ? t('toast.toChat.cancelled') : t('toast.toChat.unavailable'));
    }
  }

  /* ---------------- Вспомогательные элементы ---------------- */

  function buildEmpty(text) {
    const box = document.createElement('div');
    box.className = 'empty';
    const line = document.createElement('p');
    line.className = 'empty__text';
    line.textContent = String(text || '');
    box.appendChild(line);
    return box;
  }

  function buildEmptyItem(text) {
    const item = document.createElement('li');
    item.appendChild(buildEmpty(text));
    return item;
  }

  /** Значок источника события: знак и текст для программ чтения с экрана. */
  function buildBadge(className, mark, label) {
    const badge = document.createElement('span');
    badge.className = className;
    const glyph = document.createElement('span');
    glyph.setAttribute('aria-hidden', 'true');
    glyph.textContent = mark;
    const text = document.createElement('span');
    text.className = 'visually-hidden';
    text.textContent = label;
    badge.appendChild(glyph);
    badge.appendChild(text);
    badge.title = label;
    return badge;
  }

  function buildSourceBadge(event) {
    const imported = String(event.source || '') === 'import';
    return imported
      ? buildBadge('badge badge--import', '↓', t('badge.import'))
      : buildBadge('badge badge--local', '✎', t('badge.local'));
  }

  /** Значок локальной правки: событие у пользователя своё. */
  function buildOverrideBadge(event) {
    if (!event || !event.overridden) return null;
    return buildBadge('badge badge--local', '✎', t('badge.overridden'));
  }

  /** Панель Агента под событием. */
  function buildAgentPanel(event) {
    const run = runForEvent(event.id);
    // Служба хранит бриф в самом событии: он переживает перезагрузку страницы.
    const saved = String((event && event.briefing) || '').trim();
    if (!run && !saved) return null;

    const panel = document.createElement('div');
    panel.className = 'agent';

    const status = document.createElement('p');
    status.className = 'agent__status';
    status.setAttribute('aria-live', 'polite');
    const dot = document.createElement('span');
    dot.className = 'agent__dot';
    dot.setAttribute('aria-hidden', 'true');
    const statusText = document.createElement('span');

    let text = '';
    if (run) {
      if (run.state === 'running') {
        panel.classList.add('agent--running');
        statusText.textContent = t('agent.running');
      } else if (run.state === 'done') {
        panel.classList.add('agent--done');
        statusText.textContent = t('agent.done');
        text = run.text;
      } else if (run.state === 'error') {
        panel.classList.add('agent--error');
        statusText.textContent = t('agent.error');
        // Причина сбоя приходит вместе с состоянием: её надо показать, а не прятать.
        text = run.text;
      } else {
        statusText.textContent = t('agent.cancelled');
      }
    } else {
      panel.classList.add('agent--done');
      statusText.textContent = t('agent.done');
      text = saved;
    }

    status.appendChild(dot);
    status.appendChild(statusText);
    panel.appendChild(status);

    if (text) {
      const brief = document.createElement('p');
      brief.className = 'agent__text';
      brief.textContent = text;
      panel.appendChild(brief);
    } else if (run && run.state === 'done') {
      const brief = document.createElement('p');
      brief.className = 'agent__text';
      brief.textContent = t('agent.empty');
      panel.appendChild(brief);
    }
    return panel;
  }

  /** Карточка события: время, название, место, значки и действия. */
  function buildEventCard(event) {
    const item = document.createElement('li');
    item.className = 'event';
    const run = runForEvent(event.id);
    if (run && run.state === 'running') item.classList.add('event--running');

    const time = document.createElement('div');
    time.className = 'event__time';
    const clock = document.createElement('span');
    clock.className = 'event__clock';
    clock.textContent = isAllDay(event) ? t('today.allDay') : i18n.formatTimeOfDay(eventStart(event));
    const range = document.createElement('span');
    range.className = 'event__range';
    if (!isAllDay(event)) {
      const end = i18n.formatTimeOfDay(eventEnd(event));
      if (end) range.textContent = t('time.range', { end });
    }
    time.appendChild(clock);
    time.appendChild(range);

    const body = document.createElement('div');
    body.className = 'event__body';

    const title = document.createElement('p');
    title.className = 'event__title';
    title.textContent = String(event.title || '');
    body.appendChild(title);

    const meta = document.createElement('p');
    meta.className = 'event__meta';
    if (event.location) {
      const place = document.createElement('span');
      place.textContent = String(event.location);
      meta.appendChild(place);
    }
    meta.appendChild(buildSourceBadge(event));
    const overrideBadge = buildOverrideBadge(event);
    if (overrideBadge) meta.appendChild(overrideBadge);
    if (event.isRecurring) {
      meta.appendChild(buildBadge('badge badge--recurring', '↻', t('badge.recurring')));
    }
    if (meta.childNodes.length) body.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'event__actions';

    const prepare = document.createElement('button');
    prepare.type = 'button';
    prepare.className = 'btn btn--secondary btn--sm';
    prepare.dataset.eventId = String(event.id || '');
    prepare.dataset.occurrenceStart = eventStart(event);
    prepare.dataset.action = run && run.state === 'running' ? 'stop' : 'prepare';
    prepare.textContent = run && run.state === 'running' ? t('btn.stop') : t('btn.prepare');
    actions.appendChild(prepare);

    const chat = document.createElement('button');
    chat.type = 'button';
    chat.className = 'btn btn--ghost btn--sm';
    chat.dataset.eventId = String(event.id || '');
    chat.dataset.occurrenceStart = eventStart(event);
    chat.dataset.action = 'to-chat';
    chat.textContent = t('btn.toChat');
    actions.appendChild(chat);

    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'btn btn--ghost btn--sm';
    edit.dataset.eventId = String(event.id || '');
    edit.dataset.occurrenceStart = eventStart(event);
    edit.dataset.action = 'edit';
    edit.textContent = t('btn.edit');
    actions.appendChild(edit);

    body.appendChild(actions);

    const agent = buildAgentPanel(event);
    if (agent) body.appendChild(agent);

    item.appendChild(time);
    item.appendChild(body);
    return item;
  }

  /* ---------------- Отрисовка: сегодня ---------------- */

  function renderToday() {
    const date = state.today.date || todayKey();
    el.todayDay.textContent = String(Number(date.slice(8, 10)) || '');
    el.todayFull.textContent = i18n.formatLongDate(date);

    const events = state.today.events.filter((event) => calendarVisible(event.calendarId)).sort(byStart);
    el.todayCount.textContent = t('today.count', { count: events.length });

    el.todayTimeline.textContent = '';
    if (state.loading) {
      const item = document.createElement('li');
      const skeleton = document.createElement('div');
      skeleton.className = 'skeleton';
      for (let i = 0; i < 3; i += 1) {
        const row = document.createElement('div');
        row.className = 'skeleton__row';
        skeleton.appendChild(row);
      }
      item.appendChild(skeleton);
      el.todayTimeline.appendChild(item);
    } else if (!events.length) {
      el.todayTimeline.appendChild(buildEmptyItem(t('today.timeline.empty')));
    } else {
      for (const event of events) el.todayTimeline.appendChild(buildEventCard(event));
    }

    el.todaySlotsHint.textContent = t('today.slots.hint', {
      from: i18n.formatTimeOfDay(state.settings.workStart),
      to: i18n.formatTimeOfDay(state.settings.workEnd),
    });
    el.todaySlots.textContent = '';
    const slots = Array.isArray(state.today.slots) ? state.today.slots : [];
    if (!slots.length) {
      el.todaySlots.appendChild(buildEmpty(t('today.slots.empty')));
    } else {
      for (const slot of slots) {
        const row = document.createElement('div');
        row.className = 'slot';
        const range = document.createElement('span');
        range.className = 'slot__range';
        range.textContent = `${i18n.formatTimeOfDay(slot.start)} ${t('time.range', { end: i18n.formatTimeOfDay(slot.end) })}`;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn--secondary btn--sm';
        button.dataset.action = 'slot';
        button.dataset.start = String(slot.start || '');
        button.dataset.end = String(slot.end || '');
        button.textContent = t('today.slot.add');
        row.appendChild(range);
        row.appendChild(button);
        el.todaySlots.appendChild(row);
      }
    }

    el.todayDecision.textContent = '';
    const decision = state.today.needsDecision.filter((event) => calendarVisible(event.calendarId));
    if (!decision.length) {
      el.todayDecision.appendChild(buildEmpty(t('today.decision.empty')));
    } else {
      for (const event of decision) {
        const row = document.createElement('div');
        row.className = 'decision__item';
        const text = document.createElement('div');
        text.className = 'decision__text';
        const title = document.createElement('span');
        title.className = 'decision__title';
        title.textContent = String(event.title || '');
        const hint = document.createElement('span');
        hint.className = 'decision__hint';
        hint.textContent = t('today.decision.hint');
        text.appendChild(title);
        text.appendChild(hint);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn--secondary btn--sm';
        button.dataset.action = 'prepare-fill';
        button.dataset.eventId = String(event.id || '');
        button.dataset.occurrenceStart = eventStart(event);
        const run = runForEvent(event.id);
        button.textContent = run && run.state === 'running' ? t('btn.stop') : t('today.decision.fill');
        row.appendChild(text);
        row.appendChild(button);
        el.todayDecision.appendChild(row);
      }
    }

    el.todayNext.textContent = '';
    if (!state.upcoming.length) {
      el.todayNext.appendChild(buildEmptyItem(t('today.next.empty')));
    } else {
      for (const event of state.upcoming) el.todayNext.appendChild(buildEventCard(event));
    }
  }

  /* ---------------- Отрисовка: сетка ---------------- */

  function renderGrid() {
    const range = gridRange();
    el.gridRange.textContent = rangeLabel(range);

    for (const button of el.gridMode.querySelectorAll('[data-mode]')) {
      button.setAttribute('aria-pressed', String(button.dataset.mode === state.gridMode));
    }

    el.gridHead.textContent = '';
    const first = weekStartIndex();
    for (let i = 0; i < 7; i += 1) {
      const cell = document.createElement('div');
      cell.className = 'grid__weekday';
      cell.textContent = t(`weekday.short.${(first + i) % 7}`);
      el.gridHead.appendChild(cell);
    }

    const byDate = new Map();
    for (const event of state.range.events) {
      const date = eventDate(event);
      if (!date) continue;
      if (!byDate.has(date)) byDate.set(date, []);
      byDate.get(date).push(event);
    }

    const days = state.gridMode === 'month' ? 42 : 7;
    const today = todayKey();
    el.gridBody.textContent = '';
    for (let i = 0; i < days; i += 1) {
      const date = addDays(range.from, i);
      const cell = document.createElement('div');
      cell.className = 'day';
      const outside = state.gridMode === 'month' && monthKey(date) !== monthKey(state.anchor);
      if (outside) cell.classList.add('day--outside');
      if (date === today) cell.classList.add('day--today');

      const head = document.createElement('div');
      head.className = 'day__head';
      const num = document.createElement('button');
      num.type = 'button';
      num.className = 'day__num';
      num.dataset.action = 'day';
      num.dataset.date = date;
      num.textContent = String(Number(date.slice(8, 10)) || '');
      num.setAttribute(
        'aria-label',
        outside ? t('grid.day.outside', { date: i18n.formatDate(date) }) : t('grid.day.open', { date: i18n.formatDate(date) }),
      );
      head.appendChild(num);
      if (date === today) {
        const tag = document.createElement('span');
        tag.className = 'day__tag';
        tag.textContent = t('grid.today');
        head.appendChild(tag);
      }
      cell.appendChild(head);

      const list = document.createElement('ul');
      list.className = 'day__events';
      for (const event of byDate.get(date) || []) {
        const item = document.createElement('li');
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'event-chip';
        chip.dataset.action = 'event';
        chip.dataset.eventId = String(event.id || '');
        chip.dataset.occurrenceStart = eventStart(event);
        const time = document.createElement('span');
        time.className = 'event-chip__time';
        time.textContent = isAllDay(event) ? '' : i18n.formatTimeOfDay(eventStart(event));
        const title = document.createElement('span');
        title.className = 'event-chip__title';
        title.textContent = String(event.title || '');
        chip.appendChild(time);
        chip.appendChild(title);
        item.appendChild(chip);
        list.appendChild(item);
      }
      cell.appendChild(list);
      el.gridBody.appendChild(cell);
    }

    el.gridEmpty.textContent = '';
    if (!state.range.events.length && !state.loading) {
      el.gridEmpty.appendChild(buildEmpty(t('grid.empty')));
    }
  }

  /* ---------------- Отрисовка: календари ---------------- */

  function renderCalendars() {
    el.calendars.textContent = '';

    if (newCalendarOpen) {
      const row = document.createElement('li');
      row.className = 'calendar';
      const input = document.createElement('input');
      input.className = 'calendar__new-name';
      input.id = 'new-calendar-name';
      input.maxLength = 60;
      input.value = newCalendarDraft;
      input.setAttribute('placeholder', t('calendars.name.placeholder'));
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'btn btn--primary btn--sm';
      add.dataset.action = 'calendar-create';
      add.textContent = t('btn.add');
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'btn btn--ghost btn--sm';
      cancel.dataset.action = 'calendar-create-cancel';
      cancel.textContent = t('btn.cancel');
      row.appendChild(input);
      row.appendChild(add);
      row.appendChild(cancel);
      el.calendars.appendChild(row);
    }

    if (!state.calendars.length) {
      el.calendars.appendChild(buildEmptyItem(t('calendars.empty')));
      return;
    }

    for (const calendar of state.calendars) {
      const id = String(calendar.id || '');
      const item = document.createElement('li');
      item.className = 'calendar';
      item.dataset.calendarId = id;

      const swatch = document.createElement('span');
      swatch.className = 'calendar__swatch';
      swatch.style.background = calendarColor(id);
      item.appendChild(swatch);

      const body = document.createElement('div');
      body.className = 'calendar__body';

      if (renamingCalendarId === id) {
        const input = document.createElement('input');
        input.className = 'calendar__rename';
        input.value = renameDraft;
        input.setAttribute('aria-label', t('calendars.name.label'));
        body.appendChild(input);
      } else {
        const name = document.createElement('p');
        name.className = 'calendar__name';
        name.textContent = String(calendar.name || '');
        body.appendChild(name);
      }

      const meta = document.createElement('p');
      meta.className = 'calendar__meta';
      const count = state.events.filter((event) => String(event.calendarId || '') === id).length;
      meta.appendChild(
        buildBadge(
          String(calendar.source || '') === 'import' ? 'badge badge--import' : 'badge badge--local',
          String(calendar.source || '') === 'import' ? '↓' : '✎',
          String(calendar.source || '') === 'import' ? t('calendars.source.import') : t('calendars.source.local'),
        ),
      );
      const countText = document.createElement('span');
      countText.textContent = t('calendars.count', { count });
      meta.appendChild(countText);
      if (calendar.hidden) {
        const hidden = document.createElement('span');
        hidden.className = 'badge';
        hidden.textContent = t('calendars.hidden');
        meta.appendChild(hidden);
      }
      if (id && id === state.settings.defaultCalendarId) {
        const isDefault = document.createElement('span');
        isDefault.className = 'badge';
        isDefault.textContent = t('calendars.default');
        meta.appendChild(isDefault);
      }
      body.appendChild(meta);
      item.appendChild(body);

      const actions = document.createElement('div');
      actions.className = 'calendar__actions';

      if (renamingCalendarId === id) {
        const save = document.createElement('button');
        save.type = 'button';
        save.className = 'btn btn--primary btn--sm';
        save.dataset.action = 'calendar-rename-save';
        save.dataset.calendarId = id;
        save.textContent = t('btn.save');
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'btn btn--ghost btn--sm';
        cancel.dataset.action = 'calendar-rename-cancel';
        cancel.textContent = t('btn.cancel');
        actions.appendChild(save);
        actions.appendChild(cancel);
      } else {
        const rename = document.createElement('button');
        rename.type = 'button';
        rename.className = 'btn btn--ghost btn--sm';
        rename.dataset.action = 'calendar-rename';
        rename.dataset.calendarId = id;
        rename.textContent = t('btn.rename');

        const colour = document.createElement('button');
        colour.type = 'button';
        colour.className = 'btn btn--ghost btn--sm';
        colour.dataset.action = 'calendar-colour';
        colour.dataset.calendarId = id;
        colour.textContent = t('btn.color');

        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'btn btn--ghost btn--sm';
        toggle.dataset.action = 'calendar-toggle';
        toggle.dataset.calendarId = id;
        toggle.textContent = calendar.hidden ? t('btn.show') : t('btn.hide');

        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'btn btn--link btn--link--danger';
        remove.dataset.action = 'calendar-delete';
        remove.dataset.calendarId = id;
        remove.textContent = t('btn.delete');

        actions.appendChild(rename);
        actions.appendChild(colour);
        actions.appendChild(toggle);
        actions.appendChild(remove);
      }
      item.appendChild(actions);

      if (paletteCalendarId === id) {
        const palette = document.createElement('div');
        palette.className = 'calendar__palette';
        palette.setAttribute('role', 'group');
        palette.setAttribute('aria-label', t('calendars.color.label'));
        for (const color of PALETTE) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'swatch';
          button.style.background = color;
          button.dataset.action = 'calendar-colour-pick';
          button.dataset.calendarId = id;
          button.dataset.color = color;
          button.setAttribute('aria-label', t('calendars.color.pick', { name: color }));
          button.setAttribute('aria-pressed', String(calendarColor(id).toLowerCase() === color.toLowerCase()));
          palette.appendChild(button);
        }
        item.appendChild(palette);
      }

      el.calendars.appendChild(item);
    }
  }

  /* ---------------- Отрисовка: настройки ---------------- */

  function renderSettings() {
    // Пока пользователь правит форму, её не перезаписываем.
    if (state.settingsDirty) return;

    const select = el.settingDefaultCalendar;
    select.textContent = '';
    if (!state.calendars.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = t('calendars.empty');
      option.disabled = true;
      select.appendChild(option);
    } else {
      for (const calendar of state.calendars) {
        const option = document.createElement('option');
        option.value = String(calendar.id || '');
        option.textContent = String(calendar.name || '');
        select.appendChild(option);
      }
      if (!state.settings.defaultCalendarId || !calendarById(state.settings.defaultCalendarId)) {
        select.value = String(state.calendars[0].id || '');
      } else {
        select.value = state.settings.defaultCalendarId;
      }
    }
    el.settingWeekStart.value = String(state.settings.weekStart || 1);
    el.settingTimezone.value = String(state.settings.timezone || '');
    el.settingWorkStart.value = String(state.settings.workStart || '09:00');
    el.settingWorkEnd.value = String(state.settings.workEnd || '18:00');
  }

  /* ---------------- Отрисовка: общее ---------------- */

  function renderError() {
    el.errorBanner.hidden = !state.error;
    if (state.error) el.errorText.textContent = state.error;
  }

  function renderTabs() {
    for (const tab of document.querySelectorAll('[role="tab"]')) {
      const selected = tab.dataset.tab === state.tab;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    for (const panel of document.querySelectorAll('[role="tabpanel"]')) {
      panel.hidden = panel.id !== `panel-${state.tab}`;
    }
  }

  function syncDialogActions() {
    if (!editingId || !el.eventDialog.open) return;
    const run = runForEvent(editingId);
    el.eventPrepare.textContent = run && run.state === 'running' ? t('btn.stop') : t('btn.prepare');
    el.eventPrepare.dataset.action = run && run.state === 'running' ? 'stop' : 'prepare';
  }

  function render() {
    renderTabs();
    renderToday();
    renderGrid();
    renderCalendars();
    renderSettings();
    renderError();
    syncDialogActions();
  }

  /* ---------------- Окна ---------------- */

  function openDialog(dialog) {
    if (!dialog || dialog.open) return;
    focusBefore.set(dialog, document.activeElement);
    try {
      dialog.showModal();
    } catch {
      dialog.setAttribute('open', '');
    }
  }

  function closeDialog(dialog) {
    if (!dialog || !dialog.open) return;
    try {
      dialog.close();
    } catch {
      dialog.removeAttribute('open');
    }
  }

  /** Подтверждение действия без window.confirm. */
  function confirmAction(options) {
    const title = options && options.title ? options.title : t('dialog.confirm.title');
    const text = options && options.text ? options.text : '';
    const label = options && options.confirmLabel ? options.confirmLabel : t('btn.delete');
    return new Promise((resolve) => {
      el.confirmTitle.textContent = title;
      el.confirmText.textContent = text;
      el.confirmOk.textContent = label;
      el.confirmDialog.returnValue = 'cancel';
      const onClose = () => {
        el.confirmDialog.removeEventListener('close', onClose);
        resolve(el.confirmDialog.returnValue === 'confirm');
      };
      el.confirmDialog.addEventListener('close', onClose);
      openDialog(el.confirmDialog);
    });
  }

  function toInputValue(value) {
    const text = String(value || '');
    if (text.length >= 16) return text.slice(0, 16);
    if (text.length === 10) return `${text}T00:00`;
    return '';
  }

  function defaultStart() {
    const now = new Date();
    now.setMinutes(0, 0, 0);
    now.setHours(now.getHours() + 1);
    const offset = now.getTimezoneOffset();
    return new Date(now.getTime() - offset * 60000).toISOString().slice(0, 16);
  }

  function fillCalendarSelect(select, selected) {
    select.textContent = '';
    if (!state.calendars.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = t('calendars.empty');
      select.appendChild(option);
      return;
    }
    for (const calendar of state.calendars) {
      const option = document.createElement('option');
      option.value = String(calendar.id || '');
      option.textContent = String(calendar.name || '');
      select.appendChild(option);
    }
    const wanted = String(selected || state.settings.defaultCalendarId || '');
    if (wanted && calendarById(wanted)) {
      select.value = wanted;
    } else {
      select.value = String(state.calendars[0].id || '');
    }
  }

  function openEventDialog(event, preset) {
    const source = event || null;
    editingId = source ? String(source.id || '') : '';
    editingOccurrenceStart = source ? eventStart(source) : '';
    el.eventDialogTitle.textContent = source ? t('dialog.event.edit') : t('dialog.event.new');
    fillCalendarSelect(el.eventCalendar, source ? source.calendarId : state.settings.defaultCalendarId);
    el.eventTitle.value = source ? String(source.title || '') : '';
    el.eventLocation.value = source ? String(source.location || '') : '';
    el.eventDescription.value = source ? String(source.description || '') : '';
    el.eventStart.value = toInputValue(source ? eventStart(source) : (preset && preset.start) || defaultStart());
    el.eventEnd.value = toInputValue(source ? eventEnd(source) : (preset && preset.end) || '');
    el.eventAllDay.checked = source ? isAllDay(source) : false;
    el.eventRepeat.value = source ? repeatFromRrule(source.rrule) : '';
    // Что правим: одно вхождение или вся серия повторов.
    el.eventScope.value = 'occurrence';
    el.eventScopeField.hidden = !source;
    updateScopeFields();
    el.eventDelete.hidden = !source;
    el.eventPrepare.hidden = !source;
    el.eventToChat.hidden = !source;
    el.eventPrepare.dataset.eventId = editingId;
    el.eventPrepare.dataset.occurrenceStart = editingOccurrenceStart;
    el.eventToChat.dataset.eventId = editingId;
    el.eventToChat.dataset.occurrenceStart = editingOccurrenceStart;
    el.eventError.hidden = true;
    el.eventTitleError.hidden = true;
    openDialog(el.eventDialog);
    el.eventTitle.focus();
  }

  function showEventError(message) {
    el.eventError.textContent = String(message || t('error.generic'));
    el.eventError.hidden = false;
  }

  /** Правило повтора нужно, только когда правится вся серия. */
  function updateScopeFields() {
    const single = el.eventScope.value === 'occurrence';
    el.eventRepeatField.hidden = single && !el.eventScopeField.hidden;
  }

  async function saveEvent() {
    const title = el.eventTitle.value.trim();
    if (!title) {
      el.eventTitleError.textContent = t('field.required');
      el.eventTitleError.hidden = false;
      el.eventTitle.focus();
      return;
    }
    const startValue = el.eventStart.value;
    if (!startValue) {
      showEventError(t('field.required'));
      el.eventStart.focus();
      return;
    }
    const allDay = el.eventAllDay.checked;
    const endValue = el.eventEnd.value;
    const payload = {
      title,
      start: allDay ? startValue.slice(0, 10) : startValue,
      allDay,
      calendarId: el.eventCalendar.value,
      location: el.eventLocation.value.trim(),
      description: el.eventDescription.value,
    };
    if (endValue) payload.end = allDay ? endValue.slice(0, 10) : endValue;
    // Повтор приходит всегда: пустое значение снимает повтор, а не оставляет его.
    payload.repeat = el.eventRepeat.value;
    // Правка вхождения: какое именно место в серии меняем.
    if (editingId) {
      payload.occurrenceStart = editingOccurrenceStart;
      payload.scope = el.eventScope.value;
    }

    try {
      if (editingId) {
        await request(`/events/${encodeURIComponent(editingId)}`, { method: 'PATCH', body: JSON.stringify(payload) });
        toast(t('toast.event.updated'));
      } else {
        await request('/events', { method: 'POST', body: JSON.stringify(payload) });
        toast(t('toast.event.created'));
      }
      closeDialog(el.eventDialog);
      editingId = '';
      await refreshData();
    } catch (error) {
      showEventError(error instanceof Error ? error.message : t('error.generic'));
    }
  }

  async function deleteEvent() {
    const event = findEvent(editingId);
    const title = event ? String(event.title || '') : '';
    const ok = await confirmAction({
      title: t('dialog.delete.title'),
      text: t('dialog.delete.text', { title }),
      confirmLabel: t('btn.delete'),
    });
    if (!ok) return;
    try {
      // В режиме серии убирается всё повторение, иначе — одно вхождение.
      const whole = el.eventScope.value === 'series' || !editingOccurrenceStart;
      const query = whole ? '' : `?occurrence=${encodeURIComponent(editingOccurrenceStart)}`;
      await request(`/events/${encodeURIComponent(editingId)}${query}`, { method: 'DELETE' });
      toast(t('toast.event.deleted'));
      closeDialog(el.eventDialog);
      editingId = '';
      editingOccurrenceStart = '';
      await refreshData();
    } catch (error) {
      showEventError(error instanceof Error ? error.message : t('error.generic'));
    }
  }

  function eventsForDate(date) {
    const key = String(date || '');
    return state.range.events.filter((event) => eventDate(event) === key).sort(byStart);
  }

  function openDayDialog(date) {
    state.dayDate = String(date || '');
    el.dayDialogDate.textContent = i18n.formatLongDate(state.dayDate);
    el.dayDialogEvents.textContent = '';
    const events = eventsForDate(state.dayDate);
    if (!events.length) {
      el.dayDialogEvents.appendChild(buildEmptyItem(t('dialog.day.empty')));
    } else {
      for (const event of events) el.dayDialogEvents.appendChild(buildEventCard(event));
    }
    openDialog(el.dayDialog);
  }

  /* ---------------- Действия с календарями ---------------- */

  async function createCalendar(name) {
    const title = String(name || '').trim();
    if (!title) return;
    try {
      await request('/calendars', { method: 'POST', body: JSON.stringify({ name: title }) });
      toast(t('toast.calendar.created'));
      newCalendarOpen = false;
      newCalendarDraft = '';
      await loadState();
    } catch (error) {
      toast(t('toast.error', { message: error instanceof Error ? error.message : t('error.generic') }));
    }
  }

  async function renameCalendar(id, name) {
    const title = String(name || '').trim();
    renamingCalendarId = '';
    renameDraft = '';
    if (!title) {
      render();
      return;
    }
    try {
      await request(`/calendars/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ name: title }) });
      toast(t('toast.calendar.updated'));
      await loadState();
    } catch (error) {
      toast(t('toast.error', { message: error instanceof Error ? error.message : t('error.generic') }));
    }
  }

  async function setCalendarColor(id, color) {
    paletteCalendarId = '';
    try {
      await request(`/calendars/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ color }) });
      await loadState();
    } catch (error) {
      toast(t('toast.error', { message: error instanceof Error ? error.message : t('error.generic') }));
    }
  }

  async function toggleCalendar(id) {
    const calendar = calendarById(id);
    if (!calendar) return;
    try {
      await request(`/calendars/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ hidden: !calendar.hidden }),
      });
      await loadState();
      await refreshData();
    } catch (error) {
      toast(t('toast.error', { message: error instanceof Error ? error.message : t('error.generic') }));
    }
  }

  async function deleteCalendar(id) {
    const calendar = calendarById(id);
    if (!calendar) return;
    const ok = await confirmAction({
      title: t('calendars.delete.title'),
      text: t('calendars.delete.text', { name: String(calendar.name || '') }),
      confirmLabel: t('btn.delete'),
    });
    if (!ok) return;
    try {
      await request(`/calendars/${encodeURIComponent(id)}`, { method: 'DELETE' });
      toast(t('toast.calendar.deleted'));
      await loadState();
      await refreshData();
    } catch (error) {
      toast(t('toast.error', { message: error instanceof Error ? error.message : t('error.generic') }));
    }
  }

  /* ---------------- Импорт и экспорт ---------------- */

  function readFileText(file) {
    if (file && typeof file.text === 'function') return file.text();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error(t('error.generic')));
      reader.readAsText(file);
    });
  }

  async function importFile(file) {
    if (!file) return;
    const name = file.name ? file.name : 'calendar.ics';
    try {
      const content = await readFileText(file);
      const payload = await request('/import', { method: 'POST', body: JSON.stringify({ content, name }) });
      toast(
        t('toast.import.done', {
          imported: Number(payload.imported) || 0,
          skipped: Number(payload.skipped) || 0,
        }),
      );
      await loadState();
      await refreshData();
    } catch (error) {
      toast(t('toast.error', { message: error instanceof Error ? error.message : t('error.generic') }));
    }
  }

  async function exportPeriod() {
    const range = gridRange();
    const name = `calendar-${range.from}-${range.to}.ics`;
    try {
      const response = await fetch(`${BASE}/api/export?from=${range.from}&to=${range.to}`);
      if (!response.ok) throw new Error(t('error.generic'));
      const text = await response.text();
      const blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast(t('toast.export.done', { name }));
    } catch (error) {
      toast(t('toast.error', { message: error instanceof Error ? error.message : t('error.generic') }));
    }
  }

  /* ---------------- Настройки ---------------- */

  async function saveSettings() {
    const payload = {
      timezone: el.settingTimezone.value.trim(),
      weekStart: Number(el.settingWeekStart.value) || 1,
      workStart: el.settingWorkStart.value || '09:00',
      workEnd: el.settingWorkEnd.value || '18:00',
      defaultCalendarId: el.settingDefaultCalendar.value,
    };
    try {
      const result = await request('/settings', { method: 'PATCH', body: JSON.stringify(payload) });
      if (result && result.settings) applyState({ settings: result.settings });
      state.settingsDirty = false;
      el.settingsSaved.textContent = t('settings.saved');
      el.settingsSaved.hidden = false;
      window.setTimeout(() => {
        el.settingsSaved.hidden = true;
      }, 2600);
      toast(t('toast.saved'));
      await refreshData();
    } catch (error) {
      toast(t('toast.error', { message: error instanceof Error ? error.message : t('error.generic') }));
    }
  }

  /** Пробует служебный путь службы. Если его нет — возвращает false. */
  async function tryPost(path) {
    try {
      const response = await fetch(api(path), { method: 'POST', headers: { 'content-type': 'application/json' } });
      return response.ok;
    } catch {
      return false;
    }
  }

  /** Удаляет всё, что пришло из файлов .ics. */
  async function deleteImported() {
    const ok = await confirmAction({
      title: t('settings.deleteImported.title'),
      text: t('settings.deleteImported.text'),
      confirmLabel: t('btn.delete'),
    });
    if (!ok) return;
    try {
      const purged = await tryPost('/import/purge');
      if (!purged) {
        // Служба не знает этого пути: убираем импортированное по частям.
        const importedEvents = state.events.filter((event) => String(event.source || '') === 'import');
        for (const event of importedEvents) {
          await request(`/events/${encodeURIComponent(String(event.id || ''))}`, { method: 'DELETE' });
        }
        const importedCalendars = state.calendars.filter((calendar) => String(calendar.source || '') === 'import');
        for (const calendar of importedCalendars) {
          await request(`/calendars/${encodeURIComponent(String(calendar.id || ''))}`, { method: 'DELETE' });
        }
      }
      toast(t('toast.imported.deleted'));
      await loadState();
      await refreshData();
    } catch (error) {
      toast(t('toast.error', { message: error instanceof Error ? error.message : t('error.generic') }));
    }
  }

  /** Сбрасывает календарь: остаётся один чистый календарь. */
  async function resetEverything() {
    const ok = await confirmAction({
      title: t('settings.reset.title'),
      text: t('settings.reset.text'),
      confirmLabel: t('btn.delete'),
    });
    if (!ok) return;
    try {
      const reset = await tryPost('/reset');
      if (!reset) {
        // Служба не знает этого пути: убираем календари по одному.
        for (const calendar of state.calendars) {
          await request(`/calendars/${encodeURIComponent(String(calendar.id || ''))}`, { method: 'DELETE' });
        }
      }
      const created = await request('/calendars', {
        method: 'POST',
        body: JSON.stringify({ name: t('calendars.default.name') }),
      });
      const calendar = created && created.calendar ? created.calendar : null;
      await request('/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          defaultCalendarId: calendar ? String(calendar.id || '') : '',
          weekStart: 1,
          workStart: '09:00',
          workEnd: '18:00',
        }),
      });
      toast(t('toast.reset.done'));
      await loadState();
      await refreshData();
    } catch (error) {
      toast(t('toast.error', { message: error instanceof Error ? error.message : t('error.generic') }));
    }
  }

  /* ---------------- Вкладки и период ---------------- */

  function setTab(next) {
    if (!TABS.includes(next)) return;
    state.tab = next;
    saveView();
    if (next === 'settings') {
      state.settingsDirty = false;
    }
    render();
    if (next === 'grid') void loadRange();
  }

  function shiftPeriod(direction) {
    if (state.gridMode === 'month') {
      const parts = monthKey(state.anchor).split('-').map(Number);
      const date = new Date(Date.UTC(parts[0], parts[1] - 1 + Number(direction || 0), 1));
      state.anchor = `${date.toISOString().slice(0, 7)}-01`;
    } else {
      state.anchor = addDays(state.anchor, 7 * Number(direction || 0));
    }
    saveView();
    void loadRange();
  }

  function initTabs() {
    const tablist = document.querySelector('[role="tablist"]');
    if (!tablist) return;
    tablist.addEventListener('keydown', (event) => {
      const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
      const index = tabs.indexOf(document.activeElement);
      if (index < 0) return;
      let next = -1;
      if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = tabs.length - 1;
      if (next < 0) return;
      event.preventDefault();
      tabs[next].focus();
      setTab(tabs[next].dataset.tab);
    });
  }

  /* ---------------- События страницы ---------------- */

  function initEvents() {
    el.refresh.addEventListener('click', () => {
      void loadState().then(() => refreshData());
    });
    el.retry.addEventListener('click', () => {
      void loadState().then(() => refreshData());
    });
    el.themeToggle.addEventListener('click', () => cycleTheme());
    el.langToggle.addEventListener('click', () => toggleLocale());
    el.newEvent.addEventListener('click', () => openEventDialog(null, null));

    for (const tab of document.querySelectorAll('[role="tab"]')) {
      tab.addEventListener('click', () => setTab(tab.dataset.tab));
    }

    el.gridPrev.addEventListener('click', () => shiftPeriod(-1));
    el.gridNext.addEventListener('click', () => shiftPeriod(1));
    el.gridToday.addEventListener('click', () => {
      state.anchor = todayKey();
      saveView();
      void loadRange();
    });
    for (const button of el.gridMode.querySelectorAll('[data-mode]')) {
      button.addEventListener('click', () => {
        state.gridMode = button.dataset.mode === 'month' ? 'month' : 'week';
        saveView();
        void loadRange();
      });
    }

    el.calendarAdd.addEventListener('click', () => {
      newCalendarOpen = !newCalendarOpen;
      render();
      if (newCalendarOpen) {
        const input = document.getElementById('new-calendar-name');
        if (input) input.focus();
      }
    });
    el.calendarImport.addEventListener('click', () => el.importFile.click());
    el.calendarExport.addEventListener('click', () => void exportPeriod());
    el.importFile.addEventListener('change', () => {
      const file = el.importFile.files && el.importFile.files[0] ? el.importFile.files[0] : null;
      el.importFile.value = '';
      void importFile(file);
    });

    el.settingsSave.addEventListener('click', () => void saveSettings());
    el.settingsDeleteImported.addEventListener('click', () => void deleteImported());
    el.settingsReset.addEventListener('click', () => void resetEverything());
    for (const field of [el.settingDefaultCalendar, el.settingWeekStart, el.settingTimezone, el.settingWorkStart, el.settingWorkEnd]) {
      field.addEventListener('input', () => {
        state.settingsDirty = true;
      });
      field.addEventListener('change', () => {
        state.settingsDirty = true;
      });
    }

    el.eventForm.addEventListener('submit', (event) => {
      event.preventDefault();
      void saveEvent();
    });
    el.eventDelete.addEventListener('click', () => void deleteEvent());
    el.eventScope.addEventListener('change', () => {
      updateScopeFields();
    });
    el.eventStart.addEventListener('change', () => {
      // Конец не должен наступать раньше начала.
      const start = el.eventStart.value;
      if (!start) return;
      if (!el.eventEnd.value || el.eventEnd.value < start) {
        const date = new Date(`${start}:00`);
        date.setHours(date.getHours() + 1);
        const offset = date.getTimezoneOffset();
        el.eventEnd.value = new Date(date.getTime() - offset * 60000).toISOString().slice(0, 16);
      }
    });

    el.dayDialogAdd.addEventListener('click', () => {
      const date = state.dayDate || todayKey();
      closeDialog(el.dayDialog);
      openEventDialog(null, { start: `${date}T09:00`, end: `${date}T10:00` });
    });

    for (const button of document.querySelectorAll('[data-close]')) {
      button.addEventListener('click', () => {
        const dialog = document.getElementById(button.dataset.close);
        if (dialog) closeDialog(dialog);
      });
    }

    // Действия кнопок, которые строятся в JavaScript.
    document.addEventListener('click', (event) => {
      const target = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
      if (!target) return;
      const action = target.dataset.action;
      const eventId = String(target.dataset.eventId || '');
      const calendarId = String(target.dataset.calendarId || '');

      if (action === 'prepare') {
        void startPrepare(eventId, false, target.dataset.occurrenceStart);
      } else if (action === 'stop') {
        void stopPrepare(eventId);
      } else if (action === 'prepare-fill') {
        const run = runForEvent(eventId);
        if (run && run.state === 'running') void stopPrepare(eventId);
        else void startPrepare(eventId, true, target.dataset.occurrenceStart);
      } else if (action === 'to-chat') {
        void toChat(findOccurrence(eventId, target.dataset.occurrenceStart));
      } else if (action === 'edit' || action === 'event') {
        openEventDialog(findOccurrence(eventId, target.dataset.occurrenceStart), null);
      } else if (action === 'slot') {
        openEventDialog(null, { start: target.dataset.start, end: target.dataset.end });
      } else if (action === 'day') {
        openDayDialog(target.dataset.date);
      } else if (action === 'calendar-rename') {
        renamingCalendarId = calendarId;
        renameDraft = String((calendarById(calendarId) || {}).name || '');
        paletteCalendarId = '';
        render();
        const input = document.querySelector('.calendar__rename');
        if (input) input.focus();
      } else if (action === 'calendar-rename-cancel') {
        renamingCalendarId = '';
        renameDraft = '';
        render();
      } else if (action === 'calendar-rename-save') {
        const item = target.closest('.calendar');
        const input = item ? item.querySelector('.calendar__rename') : null;
        void renameCalendar(calendarId, input ? input.value : renameDraft);
      } else if (action === 'calendar-colour') {
        paletteCalendarId = paletteCalendarId === calendarId ? '' : calendarId;
        render();
      } else if (action === 'calendar-colour-pick') {
        void setCalendarColor(calendarId, String(target.dataset.color || ''));
      } else if (action === 'calendar-toggle') {
        void toggleCalendar(calendarId);
      } else if (action === 'calendar-delete') {
        void deleteCalendar(calendarId);
      } else if (action === 'calendar-create') {
        const item = target.closest('.calendar');
        const input = item ? item.querySelector('.calendar__new-name') : null;
        void createCalendar(input ? input.value : newCalendarDraft);
      } else if (action === 'calendar-create-cancel') {
        newCalendarOpen = false;
        newCalendarDraft = '';
        render();
      }
    });

    // Черновики названий переживают перерисовку списка.
    document.addEventListener('input', (event) => {
      const target = event.target;
      if (!target || !target.classList) return;
      if (target.classList.contains('calendar__rename')) renameDraft = target.value;
      if (target.classList.contains('calendar__new-name')) newCalendarDraft = target.value;
    });

    // Фокус возвращается на то место, откуда окно было открыто.
    for (const dialog of document.querySelectorAll('dialog')) {
      dialog.addEventListener('close', () => {
        const previous = focusBefore.get(dialog);
        focusBefore.delete(dialog);
        if (previous && typeof previous.focus === 'function' && document.contains(previous)) previous.focus();
      });
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        saveView();
        // Пока на страницу не смотрят, соединение можно закрыть.
        closeLiveUpdates();
        return;
      }
      openLiveUpdates();
      void loadState().then(() => refreshData());
    });

    // Окно может вернуться без смены видимости — тогда данные просто устарели.
    window.addEventListener('focus', () => {
      void loadState().then(() => refreshData());
    });
  }

  /* ---------------- Запуск ---------------- */

  function boot() {
    i18n.setLocale(i18n.detect());
    applyTranslations();
    applyTheme(themeMode());
    state.anchor = todayKey();
    restoreView();
    initTabs();
    initEvents();
    openLiveUpdates();
    i18n.onChange(() => {
      applyTranslations();
      render();
    });
    void loadState().then(() => refreshData());
  }

  boot();
})();
