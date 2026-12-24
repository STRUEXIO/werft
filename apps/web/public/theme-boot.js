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
      location.reload();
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
