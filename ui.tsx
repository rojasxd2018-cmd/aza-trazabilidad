import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, api, descargar } from './api';

export function Pill({ estado }: { estado: string }) {
  const txt = estado === 'SIN_RECETA' ? 'SIN RECETA' : estado;
  return <span className={`pill ${estado}`}>{txt}</span>;
}

export function Head({ title, tags }: { title: string; tags?: string }) {
  return (
    <div className="head">
      <h1>{title}</h1>
      {tags && <span className="tags">{tags}</span>}
    </div>
  );
}

export function Forbidden({ mensaje }: { mensaje?: string }) {
  return (
    <section className="panel" role="alert">
      <h2>403 · Acceso denegado</h2>
      <p>{mensaje ?? 'Tu rol no tiene permiso para usar esta función.'} El intento quedó registrado en la auditoría.</p>
    </section>
  );
}

/** Carga datos de la API; si cambia `path` vuelve a pedir; `every` (ms) refresca en segundo plano. */
export function useApi<T>(path: string | null, every?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(!!path);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    if (!path) return;
    let vivo = true;
    const cargar = (silencioso: boolean) => {
      if (!silencioso) setLoading(true);
      api<T>(path)
        .then((d) => { if (vivo) { setData(d); setError(null); } })
        .catch((e) => { if (vivo) setError(e as ApiError); })
        .finally(() => { if (vivo) setLoading(false); });
    };
    cargar(false);
    const id = every ? setInterval(() => cargar(true), every) : undefined;
    return () => { vivo = false; if (id) clearInterval(id); };
  }, [path, every, tick]);
  return { data, error, loading, reload };
}

/** Muestra 403 / error genérico / carga; si todo bien, renderiza los hijos. */
export function Estado({ error, loading, data, children }: { error: ApiError | null; loading: boolean; data: unknown; children: ReactNode }) {
  if (error?.status === 403) return <Forbidden />;
  if (error && !data) return <div className="alert err" role="alert">{error.message}</div>;
  if (loading && !data) return <p className="hint" aria-live="polite">Cargando…</p>;
  return <>{children}</>;
}

export function Msg({ ok, err }: { ok?: string | null; err?: string | null }) {
  if (err) return <div className="alert err" role="alert">{err}</div>;
  if (ok) return <div className="alert ok" role="status">{ok}</div>;
  return null;
}

export function Drawer({ titulo, onClose, children }: { titulo: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => { window.removeEventListener('keydown', k); prev?.focus?.(); };
  }, [onClose]);
  return (
    <>
      <div className="drawer-bg" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={titulo} tabIndex={-1} ref={ref}>
        <div className="row">
          <h2>{titulo}</h2>
          <span className="sp" />
          <button className="btn small" onClick={onClose} aria-label="Cerrar">Cerrar</button>
        </div>
        {children}
      </aside>
    </>
  );
}

/** Envuelve una acción de formulario: bloquea doble envío y reporta mensajes. */
export function useAccion() {
  const [ok, setOk] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true); setOk(null); setErr(null);
    try { const m = await fn(); if (m) setOk(m); return true; }
    catch (e) { setErr((e as Error).message); return false; }
    finally { setBusy(false); }
  };
  return { ok, err, busy, run, clear: () => { setOk(null); setErr(null); } };
}

/** Botones «Exportar PDF» y «Exportar CSV» (formatos = los que el informe soporte). */
export function Exportar({ path, base, formatos = ['pdf', 'csv'] }: { path: string; base: string; formatos?: ('pdf' | 'csv')[] }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const bajar = async (f: 'pdf' | 'csv') => {
    setBusy(f); setErr(null);
    try {
      const sep = path.includes('?') ? '&' : '?';
      await descargar(`${path}${sep}formato=${f}`, `${base}.${f}`);
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(null); }
  };
  return (
    <span className="row" style={{ gap: 6 }}>
      {formatos.map((f) => (
        <button key={f} type="button" className="btn small" disabled={busy !== null} onClick={() => bajar(f)}>
          {busy === f ? 'Generando…' : `Exportar ${f.toUpperCase()}`}
        </button>
      ))}
      {err && <span className="hint" role="alert" style={{ color: 'var(--bad)' }}>{err}</span>}
    </span>
  );
}
