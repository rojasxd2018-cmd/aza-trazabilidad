import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth, inicioDe } from '../App';
import { Msg, useAccion } from '../ui';

const CUENTAS = [
  ['Operador', 'operador@aza.demo', 'Ve solo el último resultado y las últimas 24 horas'],
  ['Supervisor', 'supervisor@aza.demo', 'Histórico, trazabilidad, observaciones y dashboard'],
  ['Administrador', 'admin@aza.demo', 'Recetas, lotes, batches, usuarios y auditoría'],
] as const;

interface Politica { max_intentos: number; bloqueo_min: number }

export default function Login() {
  const { user, login } = useAuth();
  const nav = useNavigate();
  const loc = useLocation() as { state?: { from?: string } };
  const [correo, setCorreo] = useState('');
  const [clave, setClave] = useState('');
  const { err, busy, run } = useAccion();
  // Valores vigentes de bloqueo (los edita el administrador en «Parámetros de seguridad»).
  const [pol, setPol] = useState<Politica | null>(null);
  useEffect(() => {
    fetch('/auth/politica')
      .then((r) => (r.ok ? r.json() : null))
      .then((p) => setPol(p))
      .catch(() => setPol(null));
  }, []);
  if (user) return <Navigate to={inicioDe(user.rol)} replace />;

  const enviar = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      await login(correo, clave);
      nav(loc.state?.from ?? '/', { replace: true });
    });
  };

  return (
    <div className="login">
      <h1>Iniciar sesión</h1>
      <form className="panel" onSubmit={enviar} style={{ display: 'grid', gap: 12 }}>
        <label htmlFor="correo">Correo
          <input id="correo" type="email" autoComplete="username" required value={correo} onChange={(e) => setCorreo(e.target.value)} />
        </label>
        <label htmlFor="clave">Contraseña
          <input id="clave" type="password" autoComplete="current-password" required value={clave} onChange={(e) => setClave(e.target.value)} />
        </label>
        <Msg err={err} />
        <button className="btn primary" disabled={busy}>{busy ? 'Ingresando…' : 'Ingresar'}</button>
        <p className="hint">
          {pol
            ? `Tras ${pol.max_intentos} ${pol.max_intentos === 1 ? 'intento fallido' : 'intentos fallidos'} la cuenta se bloquea ${pol.bloqueo_min} ${pol.bloqueo_min === 1 ? 'minuto' : 'minutos'}.`
            : 'Tras varios intentos fallidos la cuenta se bloquea temporalmente.'}
        </p>
      </form>
      {import.meta.env.DEV && (
        <section className="panel">
          <h2 style={{ marginBottom: 8 }}>Cuentas de ejemplo (solo desarrollo)</h2>
          <div className="accts">
            {CUENTAS.map(([n, c, d]) => (
              <button key={c} type="button" className="acct" onClick={() => { setCorreo(c); setClave('AzaDemo2026!'); }}>
                <b>{n}</b><span>{d}</span>
              </button>
            ))}
          </div>
        </section>
      )}
      <p className="hint">¿Eres el sistema de captura? <Link to="/simulador">Simulador de captura (clave de API)</Link></p>
    </div>
  );
}
