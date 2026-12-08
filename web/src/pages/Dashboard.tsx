import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Link } from 'react-router-dom';
import { Estado, Exportar, Head, useApi } from '../ui';

interface Dash {
  total: number; aprobadas: number; rechazadas: number; sin_receta: number; pct_rechazo: number;
  por_dia: { dia: string; aprobadas: number; rechazadas: number; sin_receta: number }[];
  por_receta: { receta: string; total: number; rechazadas: number; tasa: number }[];
}

/** CU-05: indicadores para supervisor y administrador. */
export default function Dashboard() {
  const [periodo, setPeriodo] = useState('7d');
  const al = useApi<{ total: number; altas: number }>('/api/alertas', 10_000);
  const { data, error, loading } = useApi<Dash>(`/api/dashboard?periodo=${periodo}`, 5000); // se actualiza solo cada 5 s (demo en vivo)
  return (
    <>
      <Head title="Dashboard de indicadores" tags="CU-05 · H-U 08 · R/F 17, 18" />
      <div className="row">
        <label htmlFor="per" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>Periodo
          <select id="per" value={periodo} onChange={(e) => setPeriodo(e.target.value)} style={{ width: 'auto' }}>
            <option value="24h">Últimas 24 horas</option><option value="7d">Últimos 7 días</option><option value="30d">Últimos 30 días</option>
          </select>
        </label>
        <span className="sp" />
        <Exportar path={`/api/informes/gestion?periodo=${periodo}`} base="informe_gestion" formatos={['pdf']} />
      </div>
      {al.data && al.data.total > 0 && (
        <Link to="/alertas" className={`alert ${al.data.altas ? 'err' : 'warn'}`} style={{ textDecoration: 'none', display: 'block' }}>
          {al.data.total} {al.data.total === 1 ? 'alerta vigente' : 'alertas vigentes'}{al.data.altas ? ` (${al.data.altas} de severidad alta)` : ''}. Ver detalle →
        </Link>
      )}
      <Estado error={error} loading={loading} data={data}>
        {data && (
          <>
            <div className="stats">
              <div className="stat"><small>Inspecciones</small><b>{data.total}</b></div>
              <div className="stat good"><small>Aprobadas</small><b>{data.aprobadas}</b></div>
              <div className="stat bad"><small>Rechazadas</small><b>{data.rechazadas}</b></div>
              <div className="stat"><small>% de rechazo</small><b>{data.pct_rechazo.toLocaleString('es-CL')}%</b></div>
              <div className="stat"><small>Sin receta</small><b>{data.sin_receta}</b></div>
            </div>
            <section className="panel">
              <h2 style={{ marginBottom: 12 }}>Inspecciones por día</h2>
              {data.por_dia.length ? (
                <div style={{ width: '100%', height: 260 }} role="img" aria-label="Gráfico de barras de inspecciones aprobadas, rechazadas y sin receta por día">
                  <ResponsiveContainer>
                    <BarChart data={data.por_dia}>
                      <CartesianGrid stroke="var(--line)" vertical={false} />
                      <XAxis dataKey="dia" tick={{ fill: 'var(--muted)', fontSize: 12 }} tickFormatter={(d: string) => d.slice(5)} />
                      <YAxis allowDecimals={false} tick={{ fill: 'var(--muted)', fontSize: 12 }} />
                      <Tooltip contentStyle={{ background: 'var(--surface)', border: '1px solid var(--line)', color: 'var(--fg)' }} />
                      <Legend />
                      <Bar dataKey="aprobadas" name="Aprobadas" stackId="a" fill="var(--good)" isAnimationActive={false} />
                      <Bar dataKey="rechazadas" name="Rechazadas" stackId="a" fill="var(--bad)" isAnimationActive={false} />
                      <Bar dataKey="sin_receta" name="Sin receta" stackId="a" fill="var(--warn)" isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : <p className="hint">Sin inspecciones en el periodo.</p>}
            </section>
            <section className="panel">
              <h2 style={{ marginBottom: 12 }}>Tasa de rechazo por receta</h2>
              <div className="bars">
                {data.por_receta.map((r) => (
                  <div className="bar" key={r.receta}>
                    <span className="mono">{r.receta}</span>
                    <div className="track" role="img" aria-label={`${r.receta}: ${r.tasa}% de rechazo`}><div className="fill" style={{ width: `${Math.min(100, r.tasa)}%` }} /></div>
                    <span className="mono">{r.tasa.toLocaleString('es-CL')}% <small style={{ color: 'var(--muted)' }}>({r.rechazadas}/{r.total})</small></span>
                  </div>
                ))}
                {!data.por_receta.length && <p className="hint">Sin datos.</p>}
              </div>
            </section>
          </>
        )}
      </Estado>
    </>
  );
}
