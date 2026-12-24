// Keep dynamic imports in separate branches. Combining them in one expression
// can make Vite preload the review stylesheet for both workspaces.
function unavailable() {
  document.getElementById('root').textContent = 'Не удалось загрузить TRACE. Обновите страницу.';
}
const params = new URLSearchParams(location.search);
const view = params.get('view');
const landing = import.meta.env.MODE === 'showcase' && !view && !params.has('exercise');
if (landing || ['studio', 'connect'].includes(view)) {
  document.title = 'TRACE · Ревью кода и архитектура';
  import('./studio/src/main.jsx').catch(unavailable);
} else {
  import('./main.tsx').catch(unavailable);
}
