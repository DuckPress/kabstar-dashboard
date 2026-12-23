/* Chooses between the two designs: index.html (modern, the default) and classic.html.
   The choice is remembered in this browser. ?design=classic or ?design=modern in a link sets it.
   Loaded in <head>, so a visitor who chose the classic design goes there before the modern page draws. */
(function () {
  var KEY = 'kabstar_design', FILE = { modern: 'index.html', classic: 'classic.html' };
  // Browsers won't load the classic page's modules from a double-clicked file, so its one-file copy opens instead.
  // Nothing is remembered then: that copy has no way back except the browser's Back button.
  var local = location.protocol === 'file:'; if (local) FILE.classic = 'KAB-STAR-dashboard.html';
  var here = /classic\.html$/.test(location.pathname) ? 'classic' : 'modern';
  function save(d) { if (!local) try { localStorage.setItem(KEY, d); } catch (e) {} }
  function open(d, replace) {                       // same station and time window in the other design
    var q = new URLSearchParams(location.search); q.delete('design');
    var url = FILE[d] + (q.toString() ? '?' + q : '');
    if (replace) location.replace(url); else location.href = url;
  }
  var asked = new URLSearchParams(location.search).get('design'), saved = null;
  try { saved = localStorage.getItem(KEY); } catch (e) {}
  if (FILE[asked]) { save(asked); if (asked !== here) open(asked, true); }
  else if (!local && here === 'modern' && saved === 'classic') open('classic', true);   // a direct link to classic.html stays there
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-design]'); if (!b) return;
    save(b.dataset.design); open(b.dataset.design);
  });
})();
