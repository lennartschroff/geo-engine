/* Registers the service worker (app shell cache). Needs https or localhost;
   anywhere else, or without support, the app simply runs as before. */
(function () {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('sw.js').catch(function () { /* not installable here */ });
  });
})();
