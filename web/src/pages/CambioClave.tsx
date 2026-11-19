import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../App';
import { Msg, useAccion } from '../ui';

/** Primer acceso: la clave temporal debe cambiarse antes de usar el sistema (seccion 11). */
export default function CambioClave() {
  const { logout } = useAuth();
  const nav = useNavigate();
  const [actual, setActual] = useState('');
  const [nueva, setNueva] = useState('');
  const [rep, setRep] = useState('');
  const { err, busy, run } = useAccion();

  const enviar = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      if (nueva !== rep) throw new Error('Las claves nuevas no coinciden');
      await api('/auth/cambiar-clave', { method: 'POST', body: { clave_actual: actual, clave_nueva: nueva } });
      await logout();
      nav('/login');
    });
  };

  return (
    <div className="login">
      <h1>Cambie su clave</h1>
      <form className="panel" onSubmit={enviar} style={{ display: 'grid', gap: 12 }}>
        <p className="hint" style={{ margin: 0 }}>Su cuenta usa una clave temporal. Elija una nueva de al menos 10 caracteres; después volverá a iniciar sesión.</p>
        <label htmlFor="a">Clave actual<input id="a" type="password" autoComplete="current-password" required value={actual} onChange={(e) => setActual(e.target.value)} /></label>
        <label htmlFor="n">Clave nueva<input id="n" type="password" autoComplete="new-password" minLength={10} required value={nueva} onChange={(e) => setNueva(e.target.value)} /></label>
        <label htmlFor="r">Repetir clave nueva<input id="r" type="password" autoComplete="new-password" minLength={10} required value={rep} onChange={(e) => setRep(e.target.value)} /></label>
        <Msg err={err} />
        <button className="btn primary" disabled={busy}>Guardar clave</button>
      </form>
    </div>
  );
}
