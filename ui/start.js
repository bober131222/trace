// Keep dynamic imports in separate branches. Combining them in one expression
// can make Vite preload the review stylesheet for both workspaces.
function unavailable() {
  document.getElementById('root').textContent = 'Не удалось загрузить TRACE. Обновите страницу.';
}
if (['studio', 'connect'].includes(new URLSearchParams(location.search).get('view'))) {
  document.title = 'TRACE Studio · Архитектура';
  import('./studio/src/main.jsx').catch(unavailable);
} else {
  import('./main.tsx').catch(unavailable);
}
