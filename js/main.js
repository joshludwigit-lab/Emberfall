document.addEventListener('DOMContentLoaded', () => {
  window.Emberfall.UI.init();
  // Register Service Worker for offline/home-screen PWA support when served over HTTP(S)
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.protocol === 'http:')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
});
