// Runs before first paint so the page never flashes the wrong theme.
// External file (not inline) so the CSP can drop script-src 'unsafe-inline'.
try {
  var pref = localStorage.getItem('briefr_theme') || 'system'
  var dark = pref === 'dark' || (pref === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.querySelector('meta[name="theme-color"]').content = dark ? '#14130f' : '#f7f6f2'
} catch (error) {
  document.documentElement.dataset.theme = 'light'
}
