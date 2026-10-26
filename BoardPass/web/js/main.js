/* ---------- bootstrap ---------- */

window.addEventListener('DOMContentLoaded', () => {
  if (!('DecompressionStream' in window)) {
    $('#loading-text').textContent = 'This browser is too old to open the viewer (needs DecompressionStream). Use a current Chrome, Edge, Firefox or Safari.';
    return;
  }
  App.start().catch(err => {
    console.error(err);
    $('#loading-text').textContent = 'Failed to load design: ' + err.message;
  });
});
