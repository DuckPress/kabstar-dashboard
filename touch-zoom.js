/* Touch control of the water-level chart, shared by BOTH designs (phones and tablets only; the mouse keeps drag-to-zoom).
     two fingers: pinch to zoom in or out, around the point between them
     one finger sideways: move through time, once zoomed in
     one finger up or down: scrolls the page (CSS touch-action: pan-y)
   The chart follows the fingers; the rest of the page is redrawn once, when they lift.
   o.chart()  the Chart.js chart          o.series()    every loaded reading, [{x: ms, y: m}], oldest first
   o.zoomed() is a custom range showing?  o.axis(a, b)  x-axis settings for a window
   o.done(a, b)  use this window; with no arguments, redraw the old one */
function touchZoom(canvas, o) {
  let g = null, frame = 0;
  const at = (t) => t.clientX - canvas.getBoundingClientRect().left;
  const apart = (e) => Math.max(40, Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY));   // 40 px floor: fingers almost touching must not jump the zoom
  const middle = (e) => (at(e.touches[0]) + at(e.touches[1])) / 2;

  function begin(mode, px, dist) {
    const c = o.chart(), all = o.series(); if (!c || all.length < 2) return;
    const x = c.scales.x, gaps = all.slice(1).map((p, i) => p.x - all[i].x).sort((a, b) => a - b);
    g = { mode, dist, a: x.min, b: x.max, from: x.min, to: x.max, left: c.chartArea.left, wide: c.chartArea.width,
          first: all[0].x, last: all[all.length - 1].x, least: Math.max(10 * 60000, 4 * gaps[gaps.length >> 1]), all };
    g.under = g.a + (px - g.left) / g.wide * (g.b - g.a);        // the moment under the fingers stays under them
    const d = c.data.datasets[0]; d.data = all; d.pointRadius = 0;  // the neighbouring readings slide into view
    c.options.plugins.tooltip.enabled = false; c.setActiveElements([]); c.tooltip.setActiveElements([], { x: 0, y: 0 });
  }
  function follow(px, scale) {
    const most = g.last - g.first, span = Math.min(most, Math.max(Math.min(g.least, most), (g.b - g.a) / scale));
    g.from = Math.min(g.last - span, Math.max(g.first, g.under - (px - g.left) / g.wide * span)); g.to = g.from + span;
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (!g || !g.all) return; const c = o.chart(); c.options.scales.x = o.axis(g.from, g.to); c.update('none'); });
  }
  function end() {
    const was = g; g = null; if (!was || !was.all) return;
    const c = o.chart(), moved = Math.abs(was.from - was.a) + Math.abs(was.to - was.b) > (was.b - was.a) * 0.02;
    const read = was.all.filter(p => p.x >= was.from && p.x <= was.to && p.y !== null).length;
    c.options.plugins.tooltip.enabled = true; c.options.animation = false;
    if (moved && read > 1) o.done(was.from, was.to); else o.done();      // an empty stretch springs back
    c.options.animation = {};
  }

  canvas.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) { end(); begin('pinch', middle(e), apart(e)); }
    else if (e.touches.length === 1) g = { mode: 'wait', x: at(e.touches[0]), y: e.touches[0].clientY };
    else end();
  }, { passive: true });
  canvas.addEventListener('touchmove', (e) => {
    if (!g) return;
    if (g.mode === 'pinch' && e.touches.length === 2) { if (e.cancelable) e.preventDefault(); follow(middle(e), apart(e) / g.dist); return; }
    const px = at(e.touches[0]);
    if (g.mode === 'wait' && o.zoomed() && Math.abs(px - g.x) > 12 && Math.abs(px - g.x) > 1.5 * Math.abs(e.touches[0].clientY - g.y)) begin('move', px);
    if (g && g.mode === 'move') { if (e.cancelable) e.preventDefault(); follow(px, 1); }
  }, { passive: false });
  canvas.addEventListener('touchend', end);          // after a pinch, the finger still down does nothing until it lifts
  canvas.addEventListener('touchcancel', end);
}
