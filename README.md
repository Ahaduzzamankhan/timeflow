# TimeFlow

A live time and countdown dashboard built with vanilla HTML, CSS, and JavaScript.

![TimeFlow](https://img.shields.io/badge/vanilla-JS-6366f1) ![No build step](https://img.shields.io/badge/build-none-22c55e)

## Features

- **Live clock** with hours, minutes, seconds, and milliseconds, plus a 12/24-hour toggle.
- **Day progress ring** showing how much of today has elapsed.
- **Countdowns** to midnight, year end, decade end, and the next century boundary (2100 → 2200 → …).
- **Rolling windows** for the month, week, hours left today, minutes left in the hour, seconds left in the minute, and milliseconds left in the second.
- **Sunrise and sunset** for your location (one-tap geolocation, stored locally).
- **Time on site** timer since the page was opened.
- **Dark mode** that follows your system theme by default and remembers your choice.
- Responsive layout, reduced-motion support, and timestamp-based math that stays accurate across leap years and DST.

## Run it

Open `index.html` in a browser, or serve the folder:

```bash
npx serve .
```

No dependencies, no build step. Tailwind CSS and the Inter font load from a CDN.

## How the time math works

All countdowns are derived from `Date.now()` timestamps rather than accumulated intervals, so they never drift. Calendar spans use month/day anchors, which keeps leap years and daylight-saving transitions correct. Updates run through `requestAnimationFrame`, and the page resyncs when the tab becomes visible again.

## Notes

- Sunrise/sunset requires location permission and is calculated locally with a NOAA-style solar position approximation. No data leaves the browser.
- Countdown values clamp at zero and reset automatically at their boundaries.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Markup and theme bootstrap |
| `style.css` | Design tokens, light/dark themes, layout |
| `script.js` | Clock, countdowns, solar times, theme controller |
