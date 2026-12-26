/* ENTRA: terms and agreements. The print window can also save a PDF. */
(function () {
  'use strict';
  const b = document.querySelector('[data-print]'), title = document.title;
  b.addEventListener('click', () => { document.title = 'ENTRA-agreements-' + b.dataset.print; print(); });
  addEventListener('afterprint', () => { document.title = title; });
})();
