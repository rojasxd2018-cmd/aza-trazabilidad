import { Link } from 'react-router-dom';
import { fdt } from '../api';
import { useAuth } from '../App';
import { Estado, Head, useApi } from '../ui';

interface Alerta { tipo: string; severidad: 'ALTA' | 'MEDIA' | 'BAJA'; batch: string | null; titulo: string; detalle: string; fecha: string | null }
interface Resp { total: number; altas: number; umbrales: { rechazos_seguidos: number; tasa_pct: number; ventana_h: number }; alertas: Alerta[] }

const CLASE: Record<Alerta['severidad'], string> = { ALTA: 'err', MEDIA: 'warn', BAJA: '' };

/** Alertas operativas vigentes (supervisor y administrador). Se actualiza solo cada 10 s. */
export default function Alertas() {
  const { user } = useAuth();
  const { data, error, loading } = useApi<Resp>('/api/alertas', 10_000);
  return (
    <>
      <Head title="Alertas" tags="NTI-13 · alarmas y eventos del proceso" />
      <Estado error={error} loading={loading} data={data}>
        {data && (
          <>
            <p className="hint">
              Umbrales vigentes: {data.umbrales.rechazos_seguidos} rechazos seguidos en un batch, {data.umbrales.tasa_pct} % de rechazo y una ventana de {data.umbrales.ventana_h} horas.
              {user?.rol === 'ADMINISTRADOR' && <> Se modifican en <Link to="/ajustes">Parámetros de seguridad</Link>.</>}
            </p>
            {!data.alertas.length && <div className="alert ok" role="status">Sin alertas vigentes: el proceso está dentro de los umbrales definidos.</div>}
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10 }} aria-live="polite">
              {data.alertas.map((a, i) => (
                <li key={`${a.tipo}-${a.batch ?? i}-${i}`}>
                  <div className={`alert ${CLASE[a.severidad]}`} style={a.severidad === 'BAJA' ? { background: 'var(--surface-2)', color: 'var(--fg)' } : undefined}>
                    <div className="row">
                      <b>{a.titulo}</b>
                      <span className="pill neutral">{a.severidad}</span>
                      <span className="sp" />
                      <small className="mono">{a.fecha ? fdt(a.fecha) : ''}</small>
                    </div>
                    <div style={{ marginTop: 4 }}>{a.detalle}</div>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </Estado>
    </>
  );
}
