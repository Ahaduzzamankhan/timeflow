/* ============================================================
   TimeFlow — live clock and countdown engine
   Every value is derived from Date.now() against a real target
   timestamp, so timers never drift and never go negative.
   ============================================================ */

(function () {
  'use strict';

  /* ----------------------------------------------------------
     Constants and tiny helpers
     ---------------------------------------------------------- */

  var MS_SECOND = 1000;
  var MS_MINUTE = 60000;
  var MS_HOUR = 3600000;
  var MS_DAY = 86400000;

  var sessionStart = Date.now();

  var RING_LENGTH = 2 * Math.PI * 52; // r = 52 in the SVG

  function pad(value, width) {
    return String(value).padStart(width || 2, '0');
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function isLeapYear(year) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  }

  function daysInYear(year) {
    return isLeapYear(year) ? 366 : 365;
  }

  function dayOfYear(date) {
    var start = Date.UTC(date.getFullYear(), 0, 1);
    var today = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    return Math.floor((today - start) / MS_DAY) + 1;
  }

  function isoWeek(date) {
    var d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    var dayNum = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dayNum);
    var yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    return Math.ceil(((d - yearStart) / MS_DAY + 1) / 7);
  }

  function formatOffset(minutes) {
    var sign = minutes >= 0 ? '+' : '-';
    var abs = Math.abs(minutes);
    return 'UTC' + sign + pad(Math.floor(abs / 60)) + ':' + pad(abs % 60);
  }

  /* Write text only when it actually changes (cheap DOM diffing). */
  var textCache = new WeakMap();
  function setText(el, value) {
    if (!el) return;
    if (textCache.get(el) === value) return;
    textCache.set(el, value);
    el.textContent = value;
  }

  /* ----------------------------------------------------------
     Duration math
     ---------------------------------------------------------- */

  /* Fixed-length split (days / hours / minutes / seconds / ms). */
  function splitDuration(ms) {
    ms = Math.max(0, ms);
    return {
      days: Math.floor(ms / MS_DAY),
      hours: Math.floor(ms / MS_HOUR) % 24,
      minutes: Math.floor(ms / MS_MINUTE) % 60,
      seconds: Math.floor(ms / MS_SECOND) % 60,
      ms: Math.floor(ms % MS_SECOND)
    };
  }

  function addMonths(date, count) {
    return new Date(
      date.getFullYear(),
      date.getMonth() + count,
      date.getDate(),
      date.getHours(),
      date.getMinutes(),
      date.getSeconds(),
      date.getMilliseconds()
    );
  }

  function addDays(timestamp, count) {
    var d = new Date(timestamp);
    d.setDate(d.getDate() + count);
    return d.getTime();
  }

  /* Calendar-aware breakdown between two instants:
     years, months, days, then the remaining h/m/s/ms. */
  function calendarParts(fromMs, toMs) {
    if (!(toMs > fromMs)) {
      return { years: 0, months: 0, days: 0, hours: 0, minutes: 0, seconds: 0, ms: 0 };
    }

    var from = new Date(fromMs);
    var to = new Date(toMs);

    var totalMonths =
      (to.getFullYear() - from.getFullYear()) * 12 +
      (to.getMonth() - from.getMonth());
    if (totalMonths < 0) totalMonths = 0;

    var anchor = addMonths(from, totalMonths);
    while (anchor.getTime() > toMs && totalMonths > 0) {
      totalMonths -= 1;
      anchor = addMonths(from, totalMonths);
    }
    while (addMonths(from, totalMonths + 1).getTime() <= toMs) {
      totalMonths += 1;
      anchor = addMonths(from, totalMonths);
    }

    var years = Math.floor(totalMonths / 12);
    var months = totalMonths % 12;

    var anchorMs = anchor.getTime();
    var days = Math.floor((toMs - anchorMs) / MS_DAY);
    var dayAnchor = addDays(anchorMs, days);

    while (dayAnchor > toMs && days > 0) {
      days -= 1;
      dayAnchor = addDays(anchorMs, days);
    }
    while (addDays(anchorMs, days + 1) <= toMs) {
      days += 1;
      dayAnchor = addDays(anchorMs, days);
    }

    var rest = toMs - dayAnchor;

    return {
      years: years,
      months: months,
      days: days,
      hours: Math.floor(rest / MS_HOUR),
      minutes: Math.floor(rest / MS_MINUTE) % 60,
      seconds: Math.floor(rest / MS_SECOND) % 60,
      ms: Math.floor(rest % MS_SECOND)
    };
  }

  /* ----------------------------------------------------------
     Solar position (NOAA / SunCalc-style approximation)
     ---------------------------------------------------------- */

  var RAD = Math.PI / 180;
  var J2000 = 2451545;
  var J1970 = 2440588;

  function toJulian(ms) {
    return ms / MS_DAY - 0.5 + J1970;
  }

  function fromJulian(julian) {
    return (julian + 0.5 - J1970) * MS_DAY;
  }

  function toDays(ms) {
    return toJulian(ms) - J2000;
  }

  function solarMeanAnomaly(d) {
    return RAD * (357.5291 + 0.98560028 * d);
  }

  function eclipticLongitude(meanAnomaly) {
    var center =
      RAD * (1.9148 * Math.sin(meanAnomaly) +
             0.02 * Math.sin(2 * meanAnomaly) +
             0.0003 * Math.sin(3 * meanAnomaly));
    var perihelion = RAD * 102.9372;
    return meanAnomaly + center + perihelion + Math.PI;
  }

  function declinationOf(eclipticLon) {
    return Math.asin(Math.sin(RAD * 23.4397) * Math.sin(eclipticLon));
  }

  function julianCycle(d, lw) {
    return Math.round(d - 0.0009 - lw / (2 * Math.PI));
  }

  function approxTransit(hourAngle, lw, cycle) {
    return 0.0009 + (hourAngle + lw) / (2 * Math.PI) + cycle;
  }

  function solarTransitJ(ds, meanAnomaly, eclipticLon) {
    return J2000 + ds + 0.0053 * Math.sin(meanAnomaly) - 0.0069 * Math.sin(2 * eclipticLon);
  }

  function sunTimes(referenceMs, latitude, longitude) {
    var lw = RAD * -longitude;
    var phi = RAD * latitude;
    var d = toDays(referenceMs);
    var cycle = julianCycle(d, lw);
    var ds = approxTransit(0, lw, cycle);
    var meanAnomaly = solarMeanAnomaly(ds);
    var eclipticLon = eclipticLongitude(meanAnomaly);
    var dec = declinationOf(eclipticLon);
    var noonJ = solarTransitJ(ds, meanAnomaly, eclipticLon);

    var cosH =
      (Math.sin(RAD * -0.833) - Math.sin(phi) * Math.sin(dec)) /
      (Math.cos(phi) * Math.cos(dec));

    if (!isFinite(cosH) || cosH < -1 || cosH > 1) {
      var noonAltitude = Math.asin(
        Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec)
      );
      return {
        rise: null,
        set: null,
        noon: fromJulian(noonJ),
        polar: noonAltitude > 0 ? 'day' : 'night'
      };
    }

    var hourAngle = Math.acos(cosH);
    var setJ = solarTransitJ(approxTransit(hourAngle, lw, cycle), meanAnomaly, eclipticLon);
    var riseJ = noonJ - (setJ - noonJ);

    return {
      rise: fromJulian(riseJ),
      set: fromJulian(setJ),
      noon: fromJulian(noonJ),
      polar: ''
    };
  }

  /* ----------------------------------------------------------
     Formatters (created once)
     ---------------------------------------------------------- */

  var dateFormatter = new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  });

  var sunFormatter12 = new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  });

  var sunFormatter24 = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });

  var longZoneFormatter = null;
  var shortZoneFormatter = null;
  try {
    longZoneFormatter = new Intl.DateTimeFormat(undefined, { timeZoneName: 'longGeneric' });
  } catch (err) {
    longZoneFormatter = new Intl.DateTimeFormat(undefined, { timeZoneName: 'long' });
  }
  shortZoneFormatter = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' });

  function zoneName(formatter, date) {
    try {
      var parts = formatter.formatToParts(date);
      for (var i = 0; i < parts.length; i += 1) {
        if (parts[i].type === 'timeZoneName') return parts[i].value;
      }
    } catch (err) {
      /* ignore */
    }
    return '';
  }

  /* ----------------------------------------------------------
     DOM references
     ---------------------------------------------------------- */

  var els = {
    headerTz: document.getElementById('header-tz'),
    clockHM: document.getElementById('clock-hm'),
    clockSec: document.getElementById('clock-sec'),
    clockMs: document.getElementById('clock-ms'),
    clockPeriod: document.getElementById('clock-period'),
    clockDate: document.getElementById('clock-date'),
    metaTz: document.getElementById('meta-tz'),
    metaOffset: document.getElementById('meta-offset'),
    metaWeek: document.getElementById('meta-week'),
    dayRing: document.getElementById('day-ring'),
    dayPercent: document.getElementById('day-percent'),
    dayCount: document.getElementById('day-count'),
    sessionTime: document.getElementById('session-time'),
    sunriseTime: document.getElementById('sunrise-time'),
    sunsetTime: document.getElementById('sunset-time'),
    sunLocate: document.getElementById('sun-locate'),
    sunStrip: document.getElementById('sun-strip'),
    footerTz: document.getElementById('footer-tz'),
    footerDate: document.getElementById('footer-date')
  };

  if (els.dayRing) {
    els.dayRing.setAttribute('stroke-dasharray', String(RING_LENGTH));
    els.dayRing.setAttribute('stroke-dashoffset', String(RING_LENGTH));
  }

  /* Build a card registry from the markup. */
  var cards = {};
  Array.prototype.forEach.call(document.querySelectorAll('[data-card]'), function (root) {
    var parts = {};
    Array.prototype.forEach.call(root.querySelectorAll('[data-part]'), function (el) {
      parts[el.getAttribute('data-part')] = el;
    });

    var chip = root.querySelector('[data-role="chip"]');
    cards[root.getAttribute('data-card')] = {
      root: root,
      parts: parts,
      bar: root.querySelector('[data-role="bar"]'),
      chip: chip,
      dynamicChip: chip ? chip.getAttribute('data-dynamic') === 'true' : false,
      meta: root.querySelector('[data-role="meta"]'),
      target: root.querySelector('[data-role="target"]')
    };
  });

  var PART_WIDTH = {
    years: 2,
    months: 2,
    days: 2,
    hours: 2,
    minutes: 2,
    seconds: 2,
    ms: 3
  };

  function setParts(card, values) {
    if (!card) return;
    for (var key in values) {
      if (!Object.prototype.hasOwnProperty.call(values, key)) continue;
      var el = card.parts[key];
      if (!el) continue;
      var value = Math.max(0, Math.floor(values[key]));
      setText(el, pad(value, PART_WIDTH[key] || 2));
    }
  }

  function setBar(card, percent) {
    if (!card || !card.bar) return;
    var p = Math.round(clamp(percent, 0, 100) * 100) / 100;
    if (card.bar.__lastPercent === p) return;
    card.bar.__lastPercent = p;
    card.bar.style.transform = 'scaleX(' + (p / 100) + ')';
  }

  function setChip(card, text) {
    if (card && card.dynamicChip) setText(card.chip, text);
  }

  function setMeta(card, text) {
    if (card && card.meta) setText(card.meta, text);
  }

  function setRing(percent) {
    if (!els.dayRing) return;
    var p = clamp(percent, 0, 100);
    var offset = RING_LENGTH - (p / 100) * RING_LENGTH;
    els.dayRing.setAttribute('stroke-dashoffset', offset.toFixed(2));
    setText(els.dayPercent, Math.floor(p) + '%');
  }

  /* ----------------------------------------------------------
     Clock format state
     ---------------------------------------------------------- */

  var state = {
    hour12: false,
    dayKey: '',
    lastZoneUpdate: 0,
    zoneSignature: ''
  };

  var formatButtons = Array.prototype.slice.call(
    document.querySelectorAll('[data-format]')
  );

  function applyHour12(hour12) {
    state.hour12 = !!hour12;
    formatButtons.forEach(function (btn) {
      var active = (btn.getAttribute('data-format') === '12') === state.hour12;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function storedHour12() {
    try {
      var saved = window.localStorage.getItem('timeflow:format');
      if (saved === '12') return true;
      if (saved === '24') return false;
    } catch (err) {
      /* storage may be unavailable */
    }

    try {
      var cycle = new Intl.DateTimeFormat().resolvedOptions().hourCycle;
      return cycle === 'h11' || cycle === 'h12';
    } catch (err) {
      return false;
    }
  }

  formatButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var hour12 = btn.getAttribute('data-format') === '12';
      applyHour12(hour12);
      try {
        window.localStorage.setItem('timeflow:format', hour12 ? '12' : '24');
      } catch (err) {
        /* ignore */
      }
      render(Date.now());
    });
  });

  applyHour12(storedHour12());

  /* ----------------------------------------------------------
     Theme
     ---------------------------------------------------------- */

  var themeToggle = document.getElementById('theme-toggle');
  var themeMeta = document.querySelector('meta[name="theme-color"]');
  var darkMedia = window.matchMedia('(prefers-color-scheme: dark)');
  var themeChosen = false;

  function savedTheme() {
    try {
      return window.localStorage.getItem('timeflow:theme');
    } catch (err) {
      return null;
    }
  }

  function activeTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }

  function applyTheme(theme, persist) {
    var dark = theme === 'dark';
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');

    if (themeMeta) {
      themeMeta.setAttribute('content', dark ? '#0d0e12' : '#f7f7f4');
    }

    if (themeToggle) {
      var label = dark ? 'Switch to light theme' : 'Switch to dark theme';
      themeToggle.setAttribute('aria-pressed', dark ? 'true' : 'false');
      themeToggle.setAttribute('aria-label', label);
      themeToggle.setAttribute('title', label);
    }

    if (persist) {
      try {
        window.localStorage.setItem('timeflow:theme', dark ? 'dark' : 'light');
      } catch (err) {
        /* ignore */
      }
    }
  }

  if (themeToggle) {
    themeToggle.addEventListener('click', function () {
      themeChosen = true;
      applyTheme(activeTheme() === 'dark' ? 'light' : 'dark', true);
    });
  }

  function handleSystemTheme(event) {
    if (themeChosen || savedTheme()) return; // an explicit choice wins
    applyTheme(event.matches ? 'dark' : 'light', false);
  }

  if (typeof darkMedia.addEventListener === 'function') {
    darkMedia.addEventListener('change', handleSystemTheme);
  } else if (typeof darkMedia.addListener === 'function') {
    darkMedia.addListener(handleSystemTheme);
  }

  applyTheme(activeTheme(), false);

  /* ----------------------------------------------------------
     Time zone metadata
     ---------------------------------------------------------- */

  function refreshTimeZone(now) {
    var d = new Date(now);
    var iana = '';

    try {
      iana = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch (err) {
      iana = '';
    }

    var longName = zoneName(longZoneFormatter, d);
    var shortName = zoneName(shortZoneFormatter, d);
    var offsetMinutes = -d.getTimezoneOffset();
    var offset = formatOffset(offsetMinutes);

    var signature = [iana, longName, shortName, offset].join('|');
    if (signature === state.zoneSignature) {
      state.lastZoneUpdate = now;
      return;
    }
    state.zoneSignature = signature;
    state.lastZoneUpdate = now;

    if (sunCache) sunCache.key = ''; // times are formatted in the current zone

    var zoneLabel = iana || longName || offset;
    setText(els.headerTz, zoneLabel);
    setText(els.footerTz, zoneLabel);
    setText(els.metaTz, longName || shortName || zoneLabel);
    setText(els.metaOffset, offset);

    if (els.clockDate) {
      els.clockDate.setAttribute('datetime', d.toISOString());
    }
  }

  /* ----------------------------------------------------------
     Sunrise / sunset location
     ---------------------------------------------------------- */

  var SUN_KEY = 'timeflow:coords';
  var sunState = { lat: null, lng: null };
  var sunCache = { key: '', rise: null, set: null, polar: '' };
  var locating = false;

  function loadCoords() {
    try {
      var raw = window.localStorage.getItem(SUN_KEY);
      if (!raw) return null;
      var coords = JSON.parse(raw);
      if (
        coords &&
        typeof coords.lat === 'number' &&
        typeof coords.lng === 'number' &&
        Math.abs(coords.lat) <= 90 &&
        Math.abs(coords.lng) <= 180
      ) {
        return coords;
      }
    } catch (err) {
      /* ignore */
    }
    return null;
  }

  function saveCoords(coords) {
    try {
      window.localStorage.setItem(SUN_KEY, JSON.stringify(coords));
    } catch (err) {
      /* ignore */
    }
  }

  function useCoords(coords) {
    sunState.lat = coords.lat;
    sunState.lng = coords.lng;
    sunCache.key = '';
    if (els.sunLocate) els.sunLocate.hidden = true;
    if (els.sunStrip) els.sunStrip.title = 'Sunrise and sunset at your location';
  }

  function requestLocation() {
    if (locating) return;

    if (!navigator.geolocation) {
      if (els.sunStrip) els.sunStrip.title = 'Geolocation is not available in this browser';
      if (els.sunLocate) els.sunLocate.hidden = true;
      return;
    }

    locating = true;
    if (els.sunLocate) {
      els.sunLocate.disabled = true;
      els.sunLocate.textContent = 'Locating…';
    }

    navigator.geolocation.getCurrentPosition(
      function (position) {
        locating = false;
        var coords = {
          lat: position.coords.latitude,
          lng: position.coords.longitude
        };
        saveCoords(coords);
        useCoords(coords);
        if (els.sunLocate) {
          els.sunLocate.disabled = false;
          els.sunLocate.textContent = 'Use location';
        }
        render(Date.now());
      },
      function (error) {
        locating = false;
        if (els.sunLocate) {
          els.sunLocate.disabled = false;
          els.sunLocate.textContent = error && error.code === 1 ? 'Location blocked' : 'Try again';
        }
        if (els.sunStrip) {
          els.sunStrip.title = 'Location is needed for local sunrise and sunset times';
        }
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 86400000 }
    );
  }

  if (els.sunLocate) {
    els.sunLocate.addEventListener('click', requestLocation);
  }

  (function initSun() {
    var coords = loadCoords();
    if (coords) {
      useCoords(coords);
      return;
    }

    if (navigator.permissions && typeof navigator.permissions.query === 'function') {
      navigator.permissions
        .query({ name: 'geolocation' })
        .then(function (status) {
          if (status.state === 'granted') requestLocation();
        })
        .catch(function () {
          /* ignore */
        });
    }
  })();

  /* ----------------------------------------------------------
     Renderers
     ---------------------------------------------------------- */

  function renderClock(now, d) {
    var h24 = d.getHours();
    var hour = h24;
    var period = '';

    if (state.hour12) {
      period = h24 >= 12 ? 'PM' : 'AM';
      hour = h24 % 12 || 12;
    }

    setText(els.clockHM, pad(hour) + ':' + pad(d.getMinutes()));
    setText(els.clockSec, ':' + pad(d.getSeconds()));
    setText(els.clockMs, '.' + pad(d.getMilliseconds(), 3));

    if (els.clockPeriod) {
      if (state.hour12) {
        els.clockPeriod.hidden = false;
        setText(els.clockPeriod, period);
      } else {
        els.clockPeriod.hidden = true;
        setText(els.clockPeriod, '');
      }
    }

    var dayKey =
      d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();

    if (dayKey !== state.dayKey) {
      state.dayKey = dayKey;
      var longDate = dateFormatter.format(d);
      setText(els.clockDate, longDate);
      setText(els.footerDate, longDate);
      setText(els.metaWeek, 'Week ' + isoWeek(d));
      setText(els.dayCount, 'Day ' + dayOfYear(d) + ' of ' + daysInYear(d.getFullYear()));
    }
  }

  function renderDaily(now, d) {
    var card = cards.daily;
    if (!card) return;

    var start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    var end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
    var span = Math.max(1, end - start);
    var remaining = Math.max(0, end - now);
    var elapsed = clamp(((now - start) / span) * 100, 0, 100);

    setParts(card, {
      hours: Math.floor(remaining / MS_HOUR),
      minutes: Math.floor(remaining / MS_MINUTE) % 60,
      seconds: Math.floor(remaining / MS_SECOND) % 60,
      ms: Math.floor(remaining % MS_SECOND)
    });

    setBar(card, elapsed);
    setChip(card, 'Day ' + dayOfYear(d));
    setMeta(card, elapsed.toFixed(1) + '% of today elapsed');

    setRing(elapsed);
  }

  function renderYear(now, d) {
    var card = cards.year;
    if (!card) return;

    var year = d.getFullYear();
    var start = new Date(year, 0, 1).getTime();
    var end = new Date(year + 1, 0, 1).getTime();
    var elapsed = clamp(((now - start) / (end - start)) * 100, 0, 100);

    setParts(card, calendarParts(now, end));
    setBar(card, elapsed);
    setChip(card, String(year));
    setMeta(card, elapsed.toFixed(1) + '% of ' + year + ' elapsed');
  }

  function renderDecade(now, d) {
    var card = cards.decade;
    if (!card) return;

    var startYear = Math.floor(d.getFullYear() / 10) * 10;
    var endYear = startYear + 10;
    var start = new Date(startYear, 0, 1).getTime();
    var end = new Date(endYear, 0, 1).getTime();
    var elapsed = clamp(((now - start) / (end - start)) * 100, 0, 100);

    setParts(card, calendarParts(now, end));
    setBar(card, elapsed);
    setChip(card, startYear + 's');
    setMeta(card, elapsed.toFixed(1) + '% of the decade elapsed');
  }

  function renderCentury(now, d) {
    var card = cards.century;
    if (!card) return;

    var endYear = (Math.floor(d.getFullYear() / 100) + 1) * 100;
    var startYear = endYear - 100;
    var start = new Date(startYear, 0, 1).getTime();
    var end = new Date(endYear, 0, 1).getTime();
    var elapsed = clamp(((now - start) / (end - start)) * 100, 0, 100);

    setParts(card, calendarParts(now, end));
    setBar(card, elapsed);
    setText(card.target, String(endYear));
    setMeta(card, elapsed.toFixed(1) + '% of the century elapsed');
  }

  function renderMonth(now, d) {
    var card = cards.month;
    if (!card) return;

    var start = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    var end = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
    var elapsed = clamp(((now - start) / (end - start)) * 100, 0, 100);
    var left = splitDuration(end - now);

    setParts(card, {
      days: left.days,
      hours: left.hours,
      minutes: left.minutes,
      seconds: left.seconds
    });
    setBar(card, elapsed);
    setChip(card, elapsed.toFixed(1) + '%');
  }

  function renderWeek(now, d) {
    var card = cards.week;
    if (!card) return;

    var mondayOffset = (d.getDay() + 6) % 7; // Monday = 0
    var start = new Date(
      d.getFullYear(), d.getMonth(), d.getDate() - mondayOffset
    ).getTime();
    var end = new Date(
      d.getFullYear(), d.getMonth(), d.getDate() - mondayOffset + 7
    ).getTime();

    var elapsed = clamp(((now - start) / (end - start)) * 100, 0, 100);
    var left = splitDuration(end - now);

    setParts(card, {
      days: left.days,
      hours: left.hours,
      minutes: left.minutes,
      seconds: left.seconds
    });
    setBar(card, elapsed);
    setChip(card, elapsed.toFixed(1) + '%');
  }

  function renderToday(now, d) {
    var card = cards.today;
    if (!card) return;

    var start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    var end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
    var elapsed = clamp(((now - start) / (end - start)) * 100, 0, 100);
    var left = Math.max(0, end - now);

    setParts(card, {
      hours: Math.floor(left / MS_HOUR),
      minutes: Math.floor(left / MS_MINUTE) % 60,
      seconds: Math.floor(left / MS_SECOND) % 60
    });
    setBar(card, elapsed);
    setChip(card, elapsed.toFixed(1) + '%');
  }

  /* Wall-clock sub-windows (hour / minute / second) are computed from
     the local components, so they always land exactly on the boundary
     shown by the device clock. */
  function renderHour(now, d) {
    var card = cards.hour;
    if (!card) return;

    var intoHour =
      d.getMinutes() * MS_MINUTE +
      d.getSeconds() * MS_SECOND +
      d.getMilliseconds();
    var left = MS_HOUR - intoHour;

    setParts(card, {
      minutes: Math.floor(left / MS_MINUTE),
      seconds: Math.floor(left / MS_SECOND) % 60
    });
    setBar(card, (intoHour / MS_HOUR) * 100);
    setChip(card, ((intoHour / MS_HOUR) * 100).toFixed(1) + '%');
  }

  function renderMinute(now, d) {
    var card = cards.minute;
    if (!card) return;

    var intoMinute = d.getSeconds() * MS_SECOND + d.getMilliseconds();
    var left = MS_MINUTE - intoMinute;

    setParts(card, {
      seconds: Math.floor(left / MS_SECOND),
      ms: Math.floor(left % MS_SECOND)
    });
    setBar(card, (intoMinute / MS_MINUTE) * 100);
    setChip(card, ((intoMinute / MS_MINUTE) * 100).toFixed(1) + '%');
  }

  function renderSecond(now, d) {
    var card = cards.second;
    if (!card) return;

    var intoSecond = d.getMilliseconds();
    var left = MS_SECOND - intoSecond;

    setText(card.parts.ms, String(left));
    setBar(card, (intoSecond / MS_SECOND) * 100);
    setChip(card, ((intoSecond / MS_SECOND) * 100).toFixed(0) + '%');
  }

  function renderSession(now) {
    if (!els.sessionTime) return;

    var total = Math.floor(Math.max(0, now - sessionStart) / MS_SECOND);
    var hours = Math.floor(total / 3600);
    var minutes = Math.floor(total / 60) % 60;
    var seconds = total % 60;

    setText(els.sessionTime, pad(hours) + ':' + pad(minutes) + ':' + pad(seconds));
  }

  function renderSun(now, d) {
    if (sunState.lat == null || !els.sunriseTime || !els.sunsetTime) return;

    var key =
      d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate() +
      '|' + sunState.lat.toFixed(3) + ',' + sunState.lng.toFixed(3) +
      '|' + (state.hour12 ? '12' : '24');

    if (key === sunCache.key) return;
    sunCache.key = key;

    var noon = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).getTime();
    var times = sunTimes(noon, sunState.lat, sunState.lng);

    if (times.rise == null || times.set == null) {
      setText(els.sunriseTime, '—');
      setText(els.sunsetTime, '—');
      if (els.sunStrip) {
        els.sunStrip.title = times.polar === 'day' ? 'Midnight sun today' : 'Polar night today';
      }
      return;
    }

    var formatter = state.hour12 ? sunFormatter12 : sunFormatter24;
    setText(els.sunriseTime, formatter.format(new Date(times.rise)));
    setText(els.sunsetTime, formatter.format(new Date(times.set)));
    if (els.sunStrip) els.sunStrip.title = 'Sunrise and sunset at your location';
  }

  /* ----------------------------------------------------------
     Main loop
     ---------------------------------------------------------- */

  function render(now) {
    var d = new Date(now);

    renderClock(now, d);
    renderDaily(now, d);
    renderYear(now, d);
    renderDecade(now, d);
    renderCentury(now, d);
    renderMonth(now, d);
    renderWeek(now, d);
    renderToday(now, d);
    renderHour(now, d);
    renderMinute(now, d);
    renderSecond(now, d);
    renderSession(now);
    renderSun(now, d);

    if (now - state.lastZoneUpdate > 30000) refreshTimeZone(now);
  }

  var rafId = 0;

  function loop() {
    render(Date.now());
    rafId = window.requestAnimationFrame(loop);
  }

  function start() {
    if (rafId) return;
    rafId = window.requestAnimationFrame(loop);
  }

  function stop() {
    if (!rafId) return;
    window.cancelAnimationFrame(rafId);
    rafId = 0;
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      stop();
    } else {
      render(Date.now());
      start();
    }
  });

  window.addEventListener('pageshow', function (event) {
    if (event.persisted) {
      render(Date.now());
      start();
    }
  });

  /* First paint */
  refreshTimeZone(Date.now());
  render(Date.now());
  start();
})();
