// Load only the chosen workspace and its global styles.
const studio = new URLSearchParams(location.search).get('view') === 'studio';
if (studio) document.title = 'TRACE Studio · Архитектура';
(studio ? import('./studio/src/main.jsx') : import('./main.tsx')).catch(() => {
  document.getElementById('root').textContent = 'Не удалось загрузить TRACE. Обновите страницу.';
});
