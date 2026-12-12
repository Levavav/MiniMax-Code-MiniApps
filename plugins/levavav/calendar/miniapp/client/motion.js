/*
 * Помощники для моушна календаря.
 *
 * Страница подключает этот файл раньше app.js. Тесты Node тоже его читают,
 * поэтому здесь нет ни одной работы с DOM: страница решает, что делать с
 * числами, а этот файл только считает.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CalendarMotion = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MINUTES_IN_DAY = 1440;

  /**
   * @param {number} value
   * @returns {number}
   */
  function clamp01(value) {
    if (!Number.isFinite(value)) return 0;
    if (value < 0) return 0;
    if (value > 1) return 1;
    return value;
  }

  /**
   * Плавное затухание: элемент доезжает до конца без рывка.
   * @param {number} progress
   * @returns {number}
   */
  function easeOutCubic(progress) {
    const t = clamp01(progress);
    return 1 - Math.pow(1 - t, 3);
  }

  /**
   * Мягкий перелёт: карточка приходит чуть быстрее и оседает на месте.
   * @param {number} progress
   * @returns {number}
   */
  function easeSpring(progress) {
    const t = clamp01(progress);
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    const c1 = 1.2;
    const c3 = c1 + 1;
    const p = t - 1;
    return 1 + c3 * p * p * p + c1 * p * p;
  }

  /**
   * Время суток ('HH:mm') в минутах от полуночи.
   * @param {string} value
   * @returns {number}
   */
  function minutesOfDay(value) {
    if (typeof value !== 'string') return 0;
    const match = value.match(/(\d{1,2}):(\d{2})/);
    if (!match) return 0;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return 0;
    const total = hours * 60 + minutes;
    if (total < 0 || total > MINUTES_IN_DAY) return 0;
    return total;
  }

  /**
   * Длина промежутка в минутах. Значения без времени считаем полным днём.
   * @param {string} start
   * @param {string} end
   * @returns {number}
   */
  function durationMinutes(start, end) {
    const from = String(start || '');
    const to = String(end || '');
    const fromMinutes = minutesOfDay(from.slice(11, 16));
    const toMinutes = minutesOfDay(to.slice(11, 16));
    if (!from.includes('T') || !to.includes('T')) return MINUTES_IN_DAY;
    const diff = toMinutes - fromMinutes;
    return diff > 0 ? diff : 0;
  }

  /**
   * Длина свободного окна в минутах.
   * @param {{ start?: string, end?: string } | null} slot
   * @returns {number}
   */
  function slotMinutes(slot) {
    if (!slot || typeof slot !== 'object') return 0;
    return durationMinutes(String(slot.start || ''), String(slot.end || ''));
  }

  /**
   * Помещается ли событие в рабочие часы целиком.
   * @param {string} start
   * @param {string} end
   * @param {string} windowStart
   * @param {string} windowEnd
   * @returns {boolean}
   */
  function fitsInWindow(start, end, windowStart, windowEnd) {
    const from = minutesOfDay(String(start || '').slice(11, 16));
    const to = minutesOfDay(String(end || '').slice(11, 16));
    const open = minutesOfDay(String(windowStart || ''));
    const close = minutesOfDay(String(windowEnd || ''));
    if (to <= from) return false;
    return from >= open && to <= close;
  }

  /**
   * День недели, где 0 — понедельник, 6 — воскресенье.
   * @param {string} value дата в формате 'YYYY-MM-DD'
   * @returns {number}
   */
  function mondayIndex(value) {
    const parts = String(value || '').slice(0, 10).split('-').map(Number);
    if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) return -1;
    const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    const day = date.getUTCDay();
    if (!Number.isFinite(day)) return -1;
    return (day + 6) % 7;
  }

  /**
   * Место дня внутри недели, которая начинается с заданного дня.
   * @param {string} value дата в формате 'YYYY-MM-DD'
   * @param {number} weekStart 1 — понедельник, 7 — воскресенье
   * @returns {number}
   */
  function weekdayIndex(value, weekStart) {
    const day = mondayIndex(value);
    if (day < 0) return -1;
    const first = ((Number(weekStart) || 1) - 1 + 7) % 7;
    return (day - first + 7) % 7;
  }

  /**
   * Сколько пустых клеток стоит перед первым числом месяца.
   * @param {string} firstDay дата в формате 'YYYY-MM-DD'
   * @param {number} weekStart 1 — понедельник, 7 — воскресенье
   * @returns {number}
   */
  function monthGridOffset(firstDay, weekStart) {
    const index = weekdayIndex(firstDay, weekStart);
    return index < 0 ? 0 : index;
  }

  /**
   * Задержка карточки, которая появляется в ряду: очередь не должна быть длинной.
   * @param {number} index
   * @param {number} step
   * @param {number} limit
   * @returns {number}
   */
  function staggerDelay(index, step, limit) {
    const s = Number.isFinite(step) && step > 0 ? step : 0;
    const max = Number.isFinite(limit) && limit >= 0 ? limit : Infinity;
    const position = Number.isFinite(index) && index > 0 ? index : 0;
    return Math.min(position, max) * s;
  }

  /**
   * Насколько далеко забежал запуск Агента.
   * @param {number} startedAt
   * @param {number} now
   * @param {number} expected сколько ждать полного результата, в миллисекундах
   * @returns {number}
   */
  function runProgress(startedAt, now, expected) {
    const from = Number(startedAt);
    const to = Number(now);
    const span = Number(expected);
    if (!Number.isFinite(from) || !Number.isFinite(to) || !Number.isFinite(span) || span <= 0) return 0;
    return clamp01((to - from) / span);
  }

  /**
   * @returns {boolean}
   */
  function prefersReducedMotion() {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    try {
      return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  }

  return {
    clamp01,
    easeOutCubic,
    easeSpring,
    minutesOfDay,
    durationMinutes,
    slotMinutes,
    fitsInWindow,
    mondayIndex,
    weekdayIndex,
    monthGridOffset,
    staggerDelay,
    runProgress,
    prefersReducedMotion,
  };
});
