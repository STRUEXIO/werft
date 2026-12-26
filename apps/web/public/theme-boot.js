// ADR 0153: Apply the saved or system theme before first paint to avoid a flash. This script runs synchronously without dependencies.
(function () {
  var d = {};
  try {
    d = JSON.parse(localStorage.getItem('werft.display') || '{}') || {};
  } catch (e) {
    d = {};
  }
  var root = document.documentElement;
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function apply(x) {
    var choice = x.theme === 'light' || x.theme === 'dark' ? x.theme : 'system';
    var dark = choice === 'dark' || (choice === 'system' && !!mq && mq.matches);
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
    root.setAttribute('data-theme-choice', choice);
    root.setAttribute('data-density', x.density === 'compact' ? 'compact' : 'normal');
    root.setAttribute('data-motion', x.motion === 'reduced' ? 'reduced' : 'subtle');
    root.setAttribute('data-style', x.style === 'calm' ? 'calm' : 'lively');
    root.style.colorScheme = dark ? 'dark' : 'light';
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) {
      metas[i].removeAttribute('media');
      metas[i].setAttribute('content', dark ? '#14171c' : '#f5f6f8');
    }
  }
  apply(d);
  window.__werftDisplay = { apply: apply, current: d };
  // Follow system changes only in automatic mode.
  if (mq && mq.addEventListener)
    mq.addEventListener('change', function () {
      var cur = window.__werftDisplay.current || {};
      if (cur.theme !== 'light' && cur.theme !== 'dark') apply(cur);
    });
})();

// Load the texts of the active language together with the scripts instead of after them (same choice as i18n/index.ts).
(function () {
  var files = document.querySelector('meta[name="werft-locales"]');
  if (!files) return;
  var lang = null;
  try {
    lang = localStorage.getItem('werft.language');
  } catch (e) {
    lang = null;
  }
  var wanted = [lang].concat(navigator.languages && navigator.languages.length ? [].slice.call(navigator.languages) : [navigator.language], 'en');
  for (var i = 0; i < wanted.length; i++) {
    var base = String(wanted[i] || '').toLowerCase().split(/[-_@.]/)[0];
    var url = base && files.getAttribute('data-' + base);
    if (!url) continue;
    var link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'fetch';
    link.crossOrigin = 'anonymous';
    link.href = url;
    document.head.appendChild(link);
    return;
  }
})();

// Offer a safe reload if startup fails before React renders. The app handles later errors.
(function () {
  var shown = false;
  function fallback() {
    if (shown) return;
    var root = document.getElementById('root');
    if (!root || root.childNodes.length) return;
    shown = true;
    var de = /^de\b/i.test((navigator.language || 'en') + '');
    var box = document.createElement('div');
    box.setAttribute('role', 'alert');
    box.setAttribute('data-boot-error', '');
    box.style.cssText = 'max-width:28rem;margin:15vh auto;padding:1.5rem;font:16px/1.5 system-ui,sans-serif;text-align:center';
    var p = document.createElement('p');
    p.textContent = de ? 'Werft konnte nicht starten. Bitte lade die Seite neu – hilft das nicht, melde dich bei der Verwaltung deiner Werft.' : 'Werft could not start. Please reload the page – if that does not help, contact whoever runs your Werft.';
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = de ? 'Neu laden' : 'Reload';
    b.style.cssText = 'margin-top:1rem;min-height:44px;padding:0 1.25rem;border-radius:.5rem;border:1px solid currentColor;background:transparent;color:inherit;font:inherit;cursor:pointer';
    b.onclick = function () {
      // Skip the cached page of the service worker once: it may be the reason for the failed start.
      var go = function () {
        location.reload();
      };
      if (!window.caches) return go();
      caches
        .open('werft-shell-v1')
        .then(function (c) {
          return c.put('/__werft/fresh', new Response('1'));
        })
        .then(go, go);
    };
    box.appendChild(p);
    box.appendChild(b);
    document.body.appendChild(box);
    // Remove the fallback if the app renders after all.
    if (window.MutationObserver)
      new MutationObserver(function (_m, obs) {
        if (root.childNodes.length) {
          box.remove();
          obs.disconnect();
        }
      }).observe(root, { childList: true });
  }
  window.addEventListener('error', function () {
    // Allow React time to render.
    setTimeout(fallback, 2500);
  });
})();
