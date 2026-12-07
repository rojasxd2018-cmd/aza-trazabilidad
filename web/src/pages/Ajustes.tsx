import { useEffect, useState, type FormEvent } from 'react';
import { api, fdt } from '../api';
import { Estado, Head, Msg, useAccion, useApi } from '../ui';

type Clave = 'max_intentos' | 'bloqueo_min' | 'min_clave';
interface Resp {
  valores: Record<Clave, number>;
  predeterminados: Record<Clave, number>;
  limites: Record<Clave, [number, number]>;
  modificado: { actualizado: string; usuario: string | null } | null;
}

const CAMPOS: { k: Clave; etiqueta: string; ayuda: string }[] = [
  { k: 'max_intentos', etiqueta: 'Intentos fallidos antes de bloquear', ayuda: 'Cantidad de claves incorrectas seguidas que bloquean la cuenta.' },
  { k: 'bloqueo_min', etiqueta: 'Minutos de bloqueo', ayuda: 'Tiempo que la cuenta queda bloqueada; luego se desbloquea sola.' },
  { k: 'min_clave', etiqueta: 'Largo mínimo de la clave', ayuda: 'Se aplica a las claves nuevas; las claves ya creadas no cambian.' },
];

/** Parámetros de seguridad editables sin tocar el código (administrador). */
export default function Ajustes() {
  const { data, error, loading, reload } = useApi<Resp>('/api/ajustes');
  const acc = useAccion();
  const [f, setF] = useState<Record<Clave, string> | null>(null);

  useEffect(() => {
    if (data) {
      setF({
        max_intentos: String(data.valores.max_intentos),
        bloqueo_min: String(data.valores.bloqueo_min),
        min_clave: String(data.valores.min_clave),
      });
    }
  }, [data]);

  const guardar = (e: FormEvent) => {
    e.preventDefault();
    if (!f) return;
    acc.run(async () => {
      await api('/api/ajustes', {
        method: 'PUT',
        body: { max_intentos: Number(f.max_intentos), bloqueo_min: Number(f.bloqueo_min), min_clave: Number(f.min_clave) },
      });
      reload();
      return 'Parámetros guardados. Se aplican desde el próximo intento de ingreso.';
    });
  };

  const predeterminados = () => {
    if (data) {
      setF({
        max_intentos: String(data.predeterminados.max_intentos),
        bloqueo_min: String(data.predeterminados.bloqueo_min),
        min_clave: String(data.predeterminados.min_clave),
      });
    }
  };

  return (
    <>
      <Head title="Parámetros de seguridad" tags="CU-08 · R/F 01, 03 · RNF 01, 02" />
      <Estado error={error} loading={loading} data={data}>
        {data && f && (
          <form className="panel grid" onSubmit={guardar}>
            {CAMPOS.map(({ k, etiqueta, ayuda }) => (
              <label key={k} htmlFor={`aj-${k}`}>
                {etiqueta}
                <input
                  id={`aj-${k}`}
                  type="number"
                  inputMode="numeric"
                  required
                  min={data.limites[k][0]}
                  max={data.limites[k][1]}
                  step={1}
                  value={f[k]}
                  onChange={(e) => setF({ ...f, [k]: e.target.value })}
                  aria-describedby={`aj-${k}-ayuda`}
                />
                <span id={`aj-${k}-ayuda`} className="hint">
                  {ayuda} Permitido: {data.limites[k][0]} a {data.limites[k][1]} (predeterminado: {data.predeterminados[k]}).
                </span>
              </label>
            ))}
            <div className="row" style={{ gridColumn: '1 / -1' }}>
              <button className="btn primary" disabled={acc.busy}>Guardar parámetros</button>
              <button type="button" className="btn" onClick={predeterminados}>Restaurar valores predeterminados</button>
              <span className="sp" />
              {data.modificado && <span className="hint">Última modificación: {fdt(data.modificado.actualizado)} por {data.modificado.usuario ?? '—'}</span>}
            </div>
          </form>
        )}
        <Msg ok={acc.ok} err={acc.err} />
      </Estado>
    </>
  );
}
