(() => {
  'use strict';

  /**
   * Словарь всех видимых строк. Ключи плоские, чтобы пропуск был заметен сразу:
   * запасная таблица — английская, а последний запасной вариант — сам ключ.
   */
  const DICT = {
    ru: {
      'app.title': 'Календарь',
      'app.subtitle': 'События из файлов .ics, свободные окна и помощь Агента.',
      'skip.link': 'Перейти к содержимому',

      'btn.refresh': 'Обновить',
      'btn.theme': 'Тема: {mode}',
      'btn.theme.auto': 'авто',
      'btn.theme.light': 'светлая',
      'btn.theme.dark': 'тёмная',
      'btn.theme.aria': 'Переключить тему оформления. Сейчас: {mode}',
      'btn.lang.aria': 'Сменить язык интерфейса. Сейчас: {name}',
      'btn.newEvent': 'Новое событие',
      'btn.close': 'Закрыть',
      'btn.cancel': 'Отмена',
      'btn.save': 'Сохранить',
      'btn.delete': 'Удалить',
      'btn.today': 'Сегодня',
      'btn.prev.aria': 'Предыдущий период',
      'btn.next.aria': 'Следующий период',
      'btn.retry': 'Повторить',
      'btn.prepare': 'Подготовить',
      'btn.stop': 'Остановить',
      'btn.toChat': 'В чат',
      'btn.add': 'Добавить',
      'btn.edit': 'Изменить',
      'btn.rename': 'Переименовать',
      'btn.color': 'Цвет',
      'btn.hide': 'Скрыть',
      'btn.show': 'Показать',
      'btn.import': 'Импорт .ics',
      'btn.export': 'Экспорт .ics',
      'btn.addCalendar': 'Новый календарь',
      'btn.addEvent': 'Добавить событие',

      'tabs.label': 'Разделы календаря',
      'tab.today': 'Сегодня',
      'tab.grid': 'Неделя / Месяц',
      'tab.calendars': 'Календари',
      'tab.settings': 'Настройки',

      'today.heading': 'Сегодня',
      'today.date': 'Текущая дата',
      'today.timeline': 'События дня',
      'today.timeline.empty': 'На сегодня событий нет.',
      'today.slots': 'Свободные окна',
      'today.slots.empty': 'Свободных окон нет.',
      'today.slots.hint': 'Рабочие часы: {from} — {to}',
      'today.slot.add': 'Запланировать',
      'today.decision': 'Нужно ваше решение',
      'today.decision.empty': 'Все события подготовлены.',
      'today.decision.hint': 'У события нет описания и места — готовить нечего.',
      'today.decision.fill': 'Подготовить описание',
      'today.next': 'Следующие события',
      'today.next.empty': 'Впереди пока пусто.',
      'today.allDay': 'Весь день',
      'today.count': 'Событий: {count}',
      'time.range': '— {end}',

      'grid.week': 'Неделя',
      'grid.month': 'Месяц',
      'grid.today': 'Сегодня',
      'grid.empty': 'В этом периоде событий нет.',
      'grid.range.week': '{from} — {to}',
      'grid.range.month': '{month} {year}',
      'grid.day': 'День {date}',
      'grid.day.events': 'Событий: {count}',
      'grid.day.add': 'Добавить событие',
      'grid.day.outside': 'День соседнего месяца: {date}',
      'grid.day.open': 'Открыть события дня: {date}',
      'grid.view.aria': 'Вид календаря',

      'calendars.heading': 'Календари',
      'calendars.empty': 'Календарей пока нет.',
      'calendars.source.local': 'Локальный',
      'calendars.source.import': 'Импорт',
      'calendars.count': 'Событий: {count}',
      'calendars.hidden': 'Скрыт',
      'calendars.default': 'По умолчанию',
      'calendars.default.name': 'Личный',
      'calendars.name.label': 'Название',
      'calendars.name.placeholder': 'Название календаря',
      'calendars.new': 'Новый календарь',
      'calendars.import': 'Импорт .ics',
      'calendars.export': 'Экспорт .ics',
      'calendars.import.done': 'Импортировано: {imported}, пропущено: {skipped}.',
      'calendars.export.done': 'Файл {name} сохранён.',
      'calendars.color.label': 'Цвет календаря',
      'calendars.color.pick': 'Выбрать цвет: {name}',
      'calendars.delete.title': 'Удалить календарь?',
      'calendars.delete.text': 'Календарь «{name}» и все его события будут удалены.',

      'settings.heading': 'Настройки',
      'settings.defaultCalendar': 'Календарь по умолчанию',
      'settings.weekStart': 'Первый день недели',
      'settings.weekStart.monday': 'Понедельник',
      'settings.weekStart.sunday': 'Воскресенье',
      'settings.timezone': 'Часовой пояс',
      'settings.timezone.hint': 'Метка для Агента. Время в календаре остаётся местным.',
      'settings.workHours': 'Рабочие часы',
      'settings.workStart': 'Начало',
      'settings.workEnd': 'Конец',
      'settings.save': 'Сохранить',
      'settings.saved': 'Сохранено',
      'settings.danger': 'Опасные действия',
      'settings.deleteImported': 'Удалить всё импортированное',
      'settings.deleteImported.hint': 'Удаляет импортированные события и импортированные календари.',
      'settings.reset': 'Сбросить всё',
      'settings.reset.hint': 'Удаляет все календари и события и создаёт чистый календарь.',
      'settings.deleteImported.title': 'Удалить импортированное?',
      'settings.deleteImported.text': 'Все импортированные события и календари будут удалены.',
      'settings.reset.title': 'Сбросить календарь?',
      'settings.reset.text': 'Все календари и события будут удалены, останется чистый календарь.',

      'field.title': 'Название',
      'field.title.placeholder': 'О чём это событие',
      'field.calendar': 'Календарь',
      'field.start': 'Начало',
      'field.end': 'Конец',
      'field.allDay': 'Весь день',
      'field.location': 'Место',
      'field.location.placeholder': 'Где это происходит',
      'field.description': 'Описание',
      'field.description.placeholder': 'Заметки к событию',
      'field.repeat': 'Повтор',
      'field.scope': 'Что правим',
      'field.required': 'Нужно название события',

      'scope.occurrence': 'Только это событие',
      'scope.series': 'Всю серию повторов',

      'repeat.none': 'Не повторять',
      'repeat.daily': 'Каждый день',
      'repeat.weekly': 'Каждую неделю',
      'repeat.weekdays': 'По будням',
      'repeat.monthly': 'Ежемесячно',
      'repeat.yearly': 'Ежегодно',
      'repeat.monday': 'Каждый понедельник',
      'repeat.tuesday': 'Каждый вторник',
      'repeat.wednesday': 'Каждую среду',
      'repeat.thursday': 'Каждый четверг',
      'repeat.friday': 'Каждую пятницу',
      'repeat.saturday': 'Каждую субботу',
      'repeat.sunday': 'Каждое воскресенье',

      'dialog.event.new': 'Новое событие',
      'dialog.event.edit': 'Событие',
      'dialog.event.delete': 'Удалить событие',
      'dialog.delete.title': 'Удалить событие?',
      'dialog.delete.text': 'Событие «{title}» будет удалено.',
      'dialog.day.title': 'События дня',
      'dialog.day.empty': 'В этот день событий нет.',
      'dialog.day.add': 'Добавить событие',
      'dialog.confirm.title': 'Подтвердите действие',

      'agent.running': 'Агент готовит…',
      'agent.done': 'Агент закончил',
      'agent.error': 'Агент не смог подготовить',
      'agent.cancelled': 'Подготовка остановлена',
      'agent.briefing': 'Бриф Агента',
      'agent.empty': 'Агент не ответил.',

      'badge.import': 'Импортированное событие',
      'badge.local': 'Локальное событие',
      'badge.recurring': 'Повторяющееся событие',
      'badge.overridden': 'Изменено у вас',

      'toast.saved': 'Настройки сохранены.',
      'toast.toChat': 'Событие отправлено в чат.',
      'toast.toChat.unavailable': 'Чат сейчас недоступен.',
      'toast.toChat.cancelled': 'Отправка отменена.',
      'toast.import.done': 'Импортировано: {imported}, пропущено: {skipped}.',
      'toast.export.done': 'Файл {name} сохранён.',
      'toast.event.created': 'Событие создано.',
      'toast.event.updated': 'Событие обновлено.',
      'toast.event.deleted': 'Событие удалено.',
      'toast.calendar.created': 'Календарь создан.',
      'toast.calendar.updated': 'Календарь обновлён.',
      'toast.calendar.deleted': 'Календарь удалён.',
      'toast.imported.deleted': 'Импортированные данные удалены.',
      'toast.reset.done': 'Календарь сброшен.',
      'toast.error': 'Не получилось: {message}',

      'chat.prompt': 'Событие: {title}',
      'chat.prompt.when': 'Когда: {when}',
      'chat.prompt.where': 'Где: {location}',
      'chat.prompt.tail': 'Подготовь краткий бриф по этому событию: что нужно знать и с чем прийти.',

      'error.title': 'Ошибка',
      'error.load': 'Не удалось загрузить календарь.',
      'error.generic': 'Что-то пошло не так.',
      'error.offline': 'Нет связи с сервисом календаря.',

      'locale.ru': 'Русский',
      'locale.en': 'Английский',
      'locale.code.ru': 'RU',
      'locale.code.en': 'EN',

      'weekday.short.0': 'Пн',
      'weekday.short.1': 'Вт',
      'weekday.short.2': 'Ср',
      'weekday.short.3': 'Чт',
      'weekday.short.4': 'Пт',
      'weekday.short.5': 'Сб',
      'weekday.short.6': 'Вс',
      'weekday.full.0': 'Понедельник',
      'weekday.full.1': 'Вторник',
      'weekday.full.2': 'Среда',
      'weekday.full.3': 'Четверг',
      'weekday.full.4': 'Пятница',
      'weekday.full.5': 'Суббота',
      'weekday.full.6': 'Воскресенье',

      'month.full.0': 'Январь',
      'month.full.1': 'Февраль',
      'month.full.2': 'Март',
      'month.full.3': 'Апрель',
      'month.full.4': 'Май',
      'month.full.5': 'Июнь',
      'month.full.6': 'Июль',
      'month.full.7': 'Август',
      'month.full.8': 'Сентябрь',
      'month.full.9': 'Октябрь',
      'month.full.10': 'Ноябрь',
      'month.full.11': 'Декабрь',
    },

    en: {
      'app.title': 'Calendar',
      'app.subtitle': 'Events from .ics files, free windows and the Agent at hand.',
      'skip.link': 'Skip to the content',

      'btn.refresh': 'Refresh',
      'btn.theme': 'Theme: {mode}',
      'btn.theme.auto': 'auto',
      'btn.theme.light': 'light',
      'btn.theme.dark': 'dark',
      'btn.theme.aria': 'Change the colour scheme. Now: {mode}',
      'btn.lang.aria': 'Change the language of the interface. Now: {name}',
      'btn.newEvent': 'New event',
      'btn.close': 'Close',
      'btn.cancel': 'Cancel',
      'btn.save': 'Save',
      'btn.delete': 'Delete',
      'btn.today': 'Today',
      'btn.prev.aria': 'Previous period',
      'btn.next.aria': 'Next period',
      'btn.retry': 'Try again',
      'btn.prepare': 'Prepare',
      'btn.stop': 'Stop',
      'btn.toChat': 'To chat',
      'btn.add': 'Add',
      'btn.edit': 'Edit',
      'btn.rename': 'Rename',
      'btn.color': 'Colour',
      'btn.hide': 'Hide',
      'btn.show': 'Show',
      'btn.import': 'Import .ics',
      'btn.export': 'Export .ics',
      'btn.addCalendar': 'New calendar',
      'btn.addEvent': 'Add event',

      'tabs.label': 'Sections of the calendar',
      'tab.today': 'Today',
      'tab.grid': 'Week / Month',
      'tab.calendars': 'Calendars',
      'tab.settings': 'Settings',

      'today.heading': 'Today',
      'today.date': 'Current date',
      'today.timeline': 'Events of the day',
      'today.timeline.empty': 'There are no events today.',
      'today.slots': 'Free windows',
      'today.slots.empty': 'There are no free windows.',
      'today.slots.hint': 'Working hours: {from} — {to}',
      'today.slot.add': 'Schedule',
      'today.decision': 'Needs your decision',
      'today.decision.empty': 'Every event is prepared.',
      'today.decision.hint': 'The event has no description and no place — there is nothing to prepare.',
      'today.decision.fill': 'Prepare the description',
      'today.next': 'Next events',
      'today.next.empty': 'Nothing ahead yet.',
      'today.allDay': 'All day',
      'today.count': 'Events: {count}',
      'time.range': '— {end}',

      'grid.week': 'Week',
      'grid.month': 'Month',
      'grid.today': 'Today',
      'grid.empty': 'There are no events in this period.',
      'grid.range.week': '{from} — {to}',
      'grid.range.month': '{month} {year}',
      'grid.day': 'Day {date}',
      'grid.day.events': 'Events: {count}',
      'grid.day.add': 'Add an event',
      'grid.day.outside': 'Day of the neighbouring month: {date}',
      'grid.day.open': 'Open the events of the day: {date}',
      'grid.view.aria': 'View of the calendar',

      'calendars.heading': 'Calendars',
      'calendars.empty': 'There are no calendars yet.',
      'calendars.source.local': 'Local',
      'calendars.source.import': 'Import',
      'calendars.count': 'Events: {count}',
      'calendars.hidden': 'Hidden',
      'calendars.default': 'Default',
      'calendars.default.name': 'Personal',
      'calendars.name.label': 'Name',
      'calendars.name.placeholder': 'Name of the calendar',
      'calendars.new': 'New calendar',
      'calendars.import': 'Import .ics',
      'calendars.export': 'Export .ics',
      'calendars.import.done': 'Imported: {imported}, skipped: {skipped}.',
      'calendars.export.done': 'The file {name} was saved.',
      'calendars.color.label': 'Colour of the calendar',
      'calendars.color.pick': 'Choose the colour: {name}',
      'calendars.delete.title': 'Delete the calendar?',
      'calendars.delete.text': 'The calendar "{name}" and all of its events will be removed.',

      'settings.heading': 'Settings',
      'settings.defaultCalendar': 'Calendar for new events',
      'settings.weekStart': 'First day of the week',
      'settings.weekStart.monday': 'Monday',
      'settings.weekStart.sunday': 'Sunday',
      'settings.timezone': 'Time zone',
      'settings.timezone.hint': 'A label for the Agent. The times in the calendar stay local.',
      'settings.workHours': 'Working hours',
      'settings.workStart': 'Start',
      'settings.workEnd': 'End',
      'settings.save': 'Save',
      'settings.saved': 'Saved',
      'settings.danger': 'Danger zone',
      'settings.deleteImported': 'Delete everything imported',
      'settings.deleteImported.hint': 'Removes the imported events and the imported calendars.',
      'settings.reset': 'Reset everything',
      'settings.reset.hint': 'Removes every calendar and event and leaves a clean calendar.',
      'settings.deleteImported.title': 'Delete the imported data?',
      'settings.deleteImported.text': 'All imported events and imported calendars will be removed.',
      'settings.reset.title': 'Reset the calendar?',
      'settings.reset.text': 'Every calendar and event will be removed, a clean calendar will be left.',

      'field.title': 'Title',
      'field.title.placeholder': 'What the event is about',
      'field.calendar': 'Calendar',
      'field.start': 'Start',
      'field.end': 'End',
      'field.allDay': 'All day',
      'field.location': 'Location',
      'field.location.placeholder': 'Where it happens',
      'field.description': 'Description',
      'field.description.placeholder': 'Notes about the event',
      'field.repeat': 'Repeat',
      'field.scope': 'What to change',
      'field.required': 'The event needs a title',

      'scope.occurrence': 'This event only',
      'scope.series': 'The whole series',

      'repeat.none': 'Never',
      'repeat.daily': 'Daily',
      'repeat.weekly': 'Weekly',
      'repeat.weekdays': 'Every weekday',
      'repeat.monthly': 'Monthly',
      'repeat.yearly': 'Yearly',
      'repeat.monday': 'Every Monday',
      'repeat.tuesday': 'Every Tuesday',
      'repeat.wednesday': 'Every Wednesday',
      'repeat.thursday': 'Every Thursday',
      'repeat.friday': 'Every Friday',
      'repeat.saturday': 'Every Saturday',
      'repeat.sunday': 'Every Sunday',

      'dialog.event.new': 'New event',
      'dialog.event.edit': 'Event',
      'dialog.event.delete': 'Delete the event',
      'dialog.delete.title': 'Delete the event?',
      'dialog.delete.text': 'The event "{title}" will be removed.',
      'dialog.day.title': 'Events of the day',
      'dialog.day.empty': 'There are no events on this day.',
      'dialog.day.add': 'Add an event',
      'dialog.confirm.title': 'Confirm the action',

      'agent.running': 'The Agent is preparing…',
      'agent.done': 'The Agent is done',
      'agent.error': 'The Agent could not prepare it',
      'agent.cancelled': 'The preparation was stopped',
      'agent.briefing': 'Briefing of the Agent',
      'agent.empty': 'The Agent did not answer.',

      'badge.import': 'Imported event',
      'badge.local': 'Local event',
      'badge.recurring': 'Recurring event',
      'badge.overridden': 'Changed locally',

      'toast.saved': 'The settings were saved.',
      'toast.toChat': 'The event was sent to the chat.',
      'toast.toChat.unavailable': 'The chat is not available right now.',
      'toast.toChat.cancelled': 'Sending was cancelled.',
      'toast.import.done': 'Imported: {imported}, skipped: {skipped}.',
      'toast.export.done': 'The file {name} was saved.',
      'toast.event.created': 'The event was created.',
      'toast.event.updated': 'The event was updated.',
      'toast.event.deleted': 'The event was removed.',
      'toast.calendar.created': 'The calendar was created.',
      'toast.calendar.updated': 'The calendar was updated.',
      'toast.calendar.deleted': 'The calendar was removed.',
      'toast.imported.deleted': 'The imported data was removed.',
      'toast.reset.done': 'The calendar was reset.',
      'toast.error': 'That did not work: {message}',

      'chat.prompt': 'Event: {title}',
      'chat.prompt.when': 'When: {when}',
      'chat.prompt.where': 'Where: {location}',
      'chat.prompt.tail': 'Prepare a short briefing for this event: what I need to know and what to bring.',

      'error.title': 'Error',
      'error.load': 'The calendar could not be loaded.',
      'error.generic': 'Something went wrong.',
      'error.offline': 'There is no connection to the calendar service.',

      'locale.ru': 'Russian',
      'locale.en': 'English',
      'locale.code.ru': 'RU',
      'locale.code.en': 'EN',

      'weekday.short.0': 'Mo',
      'weekday.short.1': 'Tu',
      'weekday.short.2': 'We',
      'weekday.short.3': 'Th',
      'weekday.short.4': 'Fr',
      'weekday.short.5': 'Sa',
      'weekday.short.6': 'Su',
      'weekday.full.0': 'Monday',
      'weekday.full.1': 'Tuesday',
      'weekday.full.2': 'Wednesday',
      'weekday.full.3': 'Thursday',
      'weekday.full.4': 'Friday',
      'weekday.full.5': 'Saturday',
      'weekday.full.6': 'Sunday',

      'month.full.0': 'January',
      'month.full.1': 'February',
      'month.full.2': 'March',
      'month.full.3': 'April',
      'month.full.4': 'May',
      'month.full.5': 'June',
      'month.full.6': 'July',
      'month.full.7': 'August',
      'month.full.8': 'September',
      'month.full.9': 'October',
      'month.full.10': 'November',
      'month.full.11': 'December',
    },
  };

  const LOCALE_KEY = 'calendar:locale';
  const LOCALES = ['ru', 'en'];
  /** @type {Set<(locale: string) => void>} */
  const listeners = new Set();
  let locale = 'ru';

  function fallback(key) {
    const table = DICT.en;
    return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : key;
  }

  /**
   * @param {string} key
   * @param {Record<string, string | number>} [params]
   */
  function t(key, params) {
    const table = DICT[locale] || DICT.en;
    let text = Object.prototype.hasOwnProperty.call(table, key) ? table[key] : fallback(key);
    if (params) {
      for (const [name, value] of Object.entries(params)) {
        text = text.split(`{${name}}`).join(String(value));
      }
    }
    return text;
  }

  /**
   * Строка из русской таблицы — так, как её видит Агент.
   * Интерфейс может быть английским, а текст для Агента остаётся русским.
   * @param {string} key
   * @param {Record<string, string | number>} [params]
   */
  function tRu(key, params) {
    const table = DICT.ru;
    let text = Object.prototype.hasOwnProperty.call(table, key) ? table[key] : fallback(key);
    if (params) {
      for (const [name, value] of Object.entries(params)) {
        text = text.split(`{${name}}`).join(String(value));
      }
    }
    return text;
  }

  function readStored() {
    try {
      return window.localStorage.getItem(LOCALE_KEY);
    } catch {
      return null;
    }
  }

  function store(value) {
    try {
      window.localStorage.setItem(LOCALE_KEY, value);
    } catch {
      /* выбор необязателен */
    }
  }

  /**
   * Русская таблица — основная, сохранённый выбор важнее неё.
   * @returns {string}
   */
  function detect() {
    const stored = readStored();
    return LOCALES.includes(stored) ? stored : 'ru';
  }

  /**
   * @param {string} next
   */
  function setLocale(next) {
    if (!LOCALES.includes(next) || next === locale) return;
    locale = next;
    store(locale);
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.lang = locale;
    }
    for (const listener of listeners) listener(locale);
  }

  /**
   * @param {(locale: string) => void} listener
   */
  function onChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function localeCode() {
    return locale;
  }

  function localeName() {
    return t(`locale.${locale}`);
  }

  function nextLocale() {
    return locale === 'ru' ? 'en' : 'ru';
  }

  /**
   * Язык, который получают форматтеры Intl.
   * @returns {string}
   */
  function intlLocale() {
    return locale === 'ru' ? 'ru-RU' : 'en-US';
  }

  /**
   * Ключ даты ('YYYY-MM-DD') как короткая дата.
   * @param {string} value
   * @returns {string}
   */
  function formatDate(value) {
    const date = parseDateKey(value);
    if (!date) return String(value || '');
    return new Intl.DateTimeFormat(intlLocale(), {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(date);
  }

  /**
   * Ключ даты ('YYYY-MM-DD') как длинная дата с днём недели.
   * @param {string} value
   * @returns {string}
   */
  function formatLongDate(value) {
    const date = parseDateKey(value);
    if (!date) return String(value || '');
    return new Intl.DateTimeFormat(intlLocale(), {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(date);
  }

  /**
   * Время локальной ISO-строки ('YYYY-MM-DDTHH:mm') как 'HH:mm'.
   * @param {string} value
   * @returns {string}
   */
  function formatTimeOfDay(value) {
    const text = String(value || '');
    const match = text.match(/(\d{1,2}):(\d{2})/);
    if (!match) return '';
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return '';
    const date = new Date(2000, 0, 1, hours, minutes, 0, 0);
    return new Intl.DateTimeFormat(intlLocale(), { hour: '2-digit', minute: '2-digit' }).format(date);
  }

  /**
   * Название месяца вместе с годом.
   * @param {number} year
   * @param {number} monthIndex
   * @returns {string}
   */
  function formatMonthYear(year, monthIndex) {
    const index = Number(monthIndex);
    const safe = Number.isFinite(index) ? Math.min(11, Math.max(0, Math.trunc(index))) : 0;
    return `${t(`month.full.${safe}`)} ${Number(year) || 0}`;
  }

  /**
   * @param {string} value
   * @returns {Date | null}
   */
  function parseDateKey(value) {
    const parts = String(value || '').slice(0, 10).split('-').map(Number);
    if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) return null;
    return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  }

  window.CalendarI18n = {
    t,
    tRu,
    setLocale,
    onChange,
    detect,
    getLocale: localeCode,
    getLocaleName: localeName,
    nextLocale,
    formatDate,
    formatLongDate,
    formatTimeOfDay,
    formatMonthYear,
    locales: LOCALES,
  };
})();
