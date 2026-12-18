(function () {
  const loader = document.getElementById('ds-loader');
  if (!loader) return;
  const started = Date.now();
  let finished = false;
  function hide() {
    if (finished) return;
    finished = true;
    const wait = Math.max(0, 650 - (Date.now() - started));
    setTimeout(function () {
      loader.classList.add('is-hidden');
      setTimeout(function () { loader.remove(); }, 500);
    }, wait);
  }
  function whenReady() {
    if (document.fonts && document.fonts.ready) {
      Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 900))]).then(hide);
    } else {
      hide();
    }
  }
  if (document.readyState === 'complete') whenReady();
  else {
    window.addEventListener('load', whenReady, { once: true });
    setTimeout(hide, 5000);
  }
})();
