export async function api(path: string, body?: object, method = body ? 'POST' : 'GET') {
  const response = await fetch(`/api/${path}`, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: JSON.stringify(body),
  });
  if (response.status === 401 && path === 'auth/me') return null;
  if (response.status === 204) return;
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    if (response.status === 401 && !path.startsWith('auth/')) location.reload();
    throw new Error(response.status === 429 ? 'Too many requests. Try again in a minute.' :
      result?.message?.toString() || 'Cannot reach the management API. Try again.');
  }
  return result;
}
