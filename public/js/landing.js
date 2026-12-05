/* Landing da Travessia: as pontes atravessam uma a uma, os contadores sobem e o selo só aparece
   quando a ponte termina. Movimento reduzido: tudo já aparece no estado final. */
(function () {
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var root = document.querySelector('[data-lp-river]');
  document.documentElement.classList.add('js');

  var reveals = document.querySelectorAll('.lp-reveal');
  if (reduce || !('IntersectionObserver' in window)) {
    reveals.forEach(function (el) { el.classList.add('is-in'); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); } });
    }, { threshold: 0.15 });
    reveals.forEach(function (el) { io.observe(el); });
  }
  if (!root) return;

  var bridges = Array.prototype.slice.call(root.querySelectorAll('[data-lp-bridge]'));
  var totals = Array.prototype.slice.call(root.querySelectorAll('[data-lp-total]'));
  var replay = root.querySelector('[data-lp-replay]');
  var timers = [];

  function setCount(el, value) { el.textContent = String(value); }
  function ramp(el, target, duration, done) {
    var started = performance.now();
    function frame(now) {
      var t = Math.min(1, Math.max(0, (now - started) / duration));
      setCount(el, Math.round(target * (1 - Math.pow(1 - t, 3))));
      if (t < 1) requestAnimationFrame(frame); else if (done) done();
    }
    requestAnimationFrame(frame);
  }
  function finalState() {
    bridges.forEach(function (b) {
      b.classList.add('is-done');
      b.querySelectorAll('[data-lp-n]').forEach(function (n) { setCount(n, n.getAttribute('data-lp-n')); });
    });
    totals.forEach(function (n) { setCount(n, n.getAttribute('data-lp-total')); });
  }
  function play() {
    timers.forEach(clearTimeout); timers = [];
    bridges.forEach(function (b) {
      b.classList.remove('is-done', 'is-run');
      b.querySelectorAll('[data-lp-n]').forEach(function (n) { setCount(n, 0); });
    });
    totals.forEach(function (n) { setCount(n, 0); });
    bridges.forEach(function (b, i) {
      timers.push(setTimeout(function () {
        b.classList.add('is-run');
        var counts = b.querySelectorAll('[data-lp-n]');
        counts.forEach(function (n, k) {
          ramp(n, Number(n.getAttribute('data-lp-n')), 700, k === counts.length - 1 ? function () { b.classList.add('is-done'); } : null);
        });
      }, i * 420));
    });
    totals.forEach(function (n) { ramp(n, Number(n.getAttribute('data-lp-total')), 700 + bridges.length * 420, null); });
  }

  if (reduce || !('IntersectionObserver' in window)) { finalState(); if (replay) replay.hidden = true; return; }
  var started = false;
  new IntersectionObserver(function (entries, obs) {
    entries.forEach(function (e) { if (e.isIntersecting && !started) { started = true; play(); obs.disconnect(); } });
  }, { threshold: 0.3 }).observe(root);
  if (replay) replay.addEventListener('click', function () { started = true; play(); });
  // Gancho determinístico para testes e capturas: termina tudo agora.
  root.addEventListener('lp:finish', function () { timers.forEach(clearTimeout); finalState(); });
})();
