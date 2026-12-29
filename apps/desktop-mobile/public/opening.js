// Runs before the first paint: the style and theme that were last on screen, so that the app starts
// on their ground. src/adapters/opening.ts keeps the style; the theme is the saved preference.
{
  const root = document.documentElement;
  let style = 'handheld';
  try {
    const kept = localStorage.getItem('azu.style');
    if (/^(handheld|line|paper|neon|minimal)$/.test(kept ?? '')) style = kept;
    const { mode } = JSON.parse(localStorage.getItem('azu.theme') ?? '{}');
    if (mode === 'light' || mode === 'dark') root.dataset.theme = mode;
  } catch {
    // Unreadable: the default style in the device's theme.
  }
  // Neon is the stylesheet's default and has no name on the page.
  if (style !== 'neon') root.dataset.style = style;
}
