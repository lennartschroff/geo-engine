// Counts visits to the answer pages with GoatCounter: no cookies, no personal data.
// GoatCounter's own script is left out on purpose: the app on the same origin keeps
// visitors' API keys in localStorage, and any third-party script here could read them.
// This file only requests a counting image with the page, its title and the referrer.
(() => {
  'use strict';
  // Copies of the project and local previews are not counted.
  if (location.hostname !== 'lennartschroff.github.io') return;
  if (navigator.webdriver) return;
  // The switch of GoatCounter's own script (#toggle-goatcounter on the portfolio, same origin).
  try { if (localStorage.getItem('skipgc') === 't') return; } catch (e) { /* storage unavailable */ }

  const query = new URLSearchParams({
    p: location.pathname,
    t: document.title,
    r: document.referrer,
    q: location.search,
    rnd: Math.random().toString(36).slice(2),
  });
  new Image().src = 'https://lennarts.goatcounter.com/count?' + query;
})();
