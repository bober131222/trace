export async function request<T>(path: string, body?: unknown): Promise<T> {
  if (import.meta.env.MODE === 'showcase') {
    const { showcase } = await import('./showcase.js');
    return showcase<T>(path, body);
  }
  const response = await fetch(
    '/api/' + path,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Trace': 'review' },
          body: JSON.stringify(body),
        }
      : undefined,
  );
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Ошибка сервера');
  return result;
}
