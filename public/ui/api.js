// Cliente HTTP único del frontend: conserva los errores de validación de la API.
export async function api(pathname, { method = 'GET', body } = {}) {
  const res = await fetch(pathname, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = {};
  }
  if (!res.ok || json.success === false) {
    const detail = Array.isArray(json.errors)
      ? json.errors.map((error) => `${error.field}: ${error.message}`).join(' · ')
      : '';
    throw new Error([json.message || `HTTP ${res.status}`, detail].filter(Boolean).join(' — '));
  }
  return json.data;
}
