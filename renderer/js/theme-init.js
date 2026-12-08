(() => {
  let theme = 'dark';

  try {
    const stored = window.localStorage.getItem('ms:theme');
    if (stored === 'light' || stored === 'dark') theme = stored;
  } catch {
    /* The default dark theme is always available. */
  }

  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
})();
