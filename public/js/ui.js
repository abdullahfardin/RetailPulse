/**
 * RetailPulse UI motion helpers
 * - Count-up animation for KPI numbers whenever their text changes
 * - "Bump" feedback on cart count / totals
 * Pure progressive enhancement: page logic never depends on this file.
 */
(function () {
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const animating = new WeakSet();

  function countUp(el) {
    if (reduceMotion || animating.has(el)) return;
    const finalText = el.textContent.trim();
    const match = finalText.match(/^([^\d-]*)(-?[\d,]*\.?\d+)(.*)$/);
    if (!match) return;

    const raw = match[2];
    const target = parseFloat(raw.replace(/,/g, ''));
    if (!isFinite(target) || target === 0) return;

    const decimals = (raw.split('.')[1] || '').length;
    const grouped = raw.includes(',');
    const format = (v) => {
      const s = grouped
        ? v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
        : v.toFixed(decimals);
      return match[1] + s + match[3];
    };

    animating.add(el);
    const start = performance.now();
    const duration = 900;

    function frame(now) {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      if (t < 1) {
        el.textContent = format(target * eased);
        requestAnimationFrame(frame);
      } else {
        el.textContent = finalText;
        requestAnimationFrame(() => animating.delete(el));
      }
    }
    requestAnimationFrame(frame);
  }

  function bump(el) {
    if (reduceMotion) return;
    el.classList.remove('bump');
    void el.offsetWidth; // restart animation
    el.classList.add('bump');
  }

  function watch(el, handler) {
    const observer = new MutationObserver(() => {
      if (!animating.has(el)) handler(el);
    });
    observer.observe(el, { childList: true, characterData: true, subtree: true });
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.stat-value').forEach(el => watch(el, countUp));
    ['cartItemCountBadge', 'summaryGrandTotal'].forEach(id => {
      const el = document.getElementById(id);
      if (el) watch(el, bump);
    });
  });
})();
