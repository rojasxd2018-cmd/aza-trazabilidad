export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: any) {
    super(message);
  }
}

export type Rol = 'OPERADOR' | 'SUPERVISOR' | 'ADMINISTRADOR';
export interface Usuario { id: number; nombre: string; correo: string; rol: Rol; debe_cambiar_clave: boolean }

// El token de acceso (15 min) vive solo en memoria; la renovacion usa la cookie HttpOnly.
let accessToken: string | null = null;
let refreshing: Promise<Usuario | null> | null = null;
let onSessionLost: () => void = () => {};
export const setSessionLostHandler = (fn: () => void) => { onSessionLost = fn; };

async function parse(r: Response) {
  const txt = await r.text();
  try { return txt ? JSON.parse(txt) : null; } catch { return txt; }
}

export function guardarSesion(token: string | null) { accessToken = token; }

export async function refrescar(): Promise<Usuario | null> {
  refreshing ??= (async () => {
    try {
      const r = await fetch('/auth/refresh', { method: 'POST', credentials: 'same-origin' });
      if (!r.ok) { accessToken = null; return null; }
      const b = await r.json();
      accessToken = b.accessToken;
      return b.usuario as Usuario;
    } catch { accessToken = null; return null; }
    finally { setTimeout(() => { refreshing = null; }, 0); }
  })();
  return refreshing;
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const go = () =>
    fetch(path, {
      method: opts.method ?? 'GET',
      credentials: 'same-origin',
      headers: {
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  let r = await go();
  if (r.status === 401 && !path.startsWith('/auth/login')) {
    const u = await refrescar();
    if (!u) { onSessionLost(); throw new ApiError(401, 'Sesión vencida'); }
    r = await go();
  }
  const body = await parse(r);
  if (!r.ok) throw new ApiError(r.status, (body && body.error) || `Error ${r.status}`, body);
  return body as T;
}

/** Descarga un archivo (PDF/CSV) de la API con la sesión actual y lo entrega al navegador. */
export async function descargar(path: string, nombre: string): Promise<void> {
  const go = () => fetch(path, { credentials: 'same-origin', headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {} });
  let r = await go();
  if (r.status === 401) {
    const u = await refrescar();
    if (!u) { onSessionLost(); throw new ApiError(401, 'Sesión vencida'); }
    r = await go();
  }
  if (!r.ok) {
    const b = await parse(r);
    throw new ApiError(r.status, (b && b.error) || `Error ${r.status}`, b);
  }
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = nombre;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export async function login(correo: string, clave: string): Promise<Usuario> {
  const r = await fetch('/auth/login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ correo, clave }),
  });
  const b = await parse(r);
  if (!r.ok) throw new ApiError(r.status, (b && b.error) || 'No se pudo iniciar sesión');
  accessToken = b.accessToken;
  return b.usuario;
}

export async function logout() {
  try { await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' }); } catch { /* sin conexion */ }
  accessToken = null;
}

/* ---- formato ---- */
const dt = new Intl.DateTimeFormat('es-CL', { dateStyle: 'short', timeStyle: 'medium' });
export const fdt = (iso: string | null | undefined) => (iso ? dt.format(new Date(iso)) : '—');
export const fnum = (n: number | null | undefined, d = 3) => (n == null ? '—' : n.toLocaleString('es-CL', { minimumFractionDigits: d, maximumFractionDigits: d }));
export const ROLNAME: Record<Rol, string> = { OPERADOR: 'Operador', SUPERVISOR: 'Supervisor', ADMINISTRADOR: 'Administrador' };
