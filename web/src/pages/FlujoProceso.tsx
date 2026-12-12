import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, fdt, fnum, ROLNAME, type Rol } from '../api';
import { useAuth } from '../App';
import { Estado, Head, Msg, useAccion, useApi } from '../ui';

interface ItemBatch { codigo: string; lote: string; receta: string | null; estado: string; etapa: number; estado_flujo: string }
interface Lectura { angulo: number; fecha: string; resultado: string; origen: 'MEDICION' | 'RECALIBRACION' }
interface Aviso { id: number; origen: string; destino: string; tipo: string; mensaje: string; fecha_hora: string; usuario: string | null }
interface Permisos { liberar: boolean; recalibrar: boolean; aprobar_calidad: boolean; cerrar: boolean; reabrir: boolean }
interface Detalle {
  batch: { codigo: string; lote: string; estado: string; cantidad: number; fecha_inicio: string; fecha_fin: string | null; operador: string | null };
  receta: { codigo: string; version: number; producto: string; materialidad: string; espesor: number; unidad_espesor: string; tol_min: number | null; tol_max: number | null } | null;
  flujo: { etapa: number; estado: string; motivo_detencion: string | null; ajuste: { angulo: number; detalle: string; fecha: string } | null };
  contadores: { total: number; aprobadas: number; rechazadas: number; detenciones: number };
  lectura: Lectura | null;
  avisos: Aviso[];
  permisos: Permisos;
}
interface Receta { id_receta: number; codigo: string; descripcion: string; activa: boolean; version: number; tolerancia_min: number | null; tolerancia_max: number | null }

const NUEVA = '__nueva__';
const ETAPAS: [string, string][] = [
  ['Ingeniería y orden', 'El administrador libera la orden'],
  ['Trefilado y cámara', 'La estación óptica mide el ángulo'],
  ['Ajuste en línea', 'El operador recalibra'],
  ['Control de calidad', 'El supervisor valida'],
  ['Cierre y auditoría', 'Registro histórico'],
];
const ESTADO_TXT: Record<string, string> = {
  ORDEN_EMITIDA: 'ORDEN EMITIDA', EN_PROCESO: 'EN PROCESO', DETENIDA_ANGULO: 'DETENIDA · ÁNGULO',
  CALIDAD_PENDIENTE: 'CALIDAD PENDIENTE', CALIDAD_APROBADA: 'CALIDAD APROBADA', CERRADO: 'CERRADO',
};
const DESTINO_INICIAL: Record<Rol, string> = { OPERADOR: 'Supervisor', SUPERVISOR: 'Operador', ADMINISTRADOR: 'Supervisor / Operador' };

/** Vista «Flujo de proceso industrial en vivo»: las 5 etapas, la estación óptica y el canal de avisos entre roles. */
export default function FlujoProceso() {
  const { user } = useAuth();
  const rol = user!.rol;
  const lista = useApi<ItemBatch[]>('/api/flujo/batches', 10_000);
  const [sel, setSel] = useState('');
  const accion = useAccion();

  useEffect(() => {
    if (sel || !lista.data) return;
    if (lista.data.length) setSel(lista.data[0].codigo);
    else if (rol === 'ADMINISTRADOR') setSel(NUEVA);
  }, [lista.data, sel, rol]);
  // Al cambiar de batch se limpian los mensajes de la acción anterior (solo depende de `sel`: `clear` cambia en cada render).
  useEffect(() => { accion.clear(); }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps

  const det = useApi<Detalle>(sel && sel !== NUEVA ? `/api/flujo/batches/${encodeURIComponent(sel)}` : null, 3000);
  const d = det.data && det.data.batch.codigo === sel ? det.data : null; // evita mostrar el batch anterior al cambiar
  const nueva = sel === NUEVA;

  /** Ejecuta una acción del flujo sobre el batch elegido y refresca la vista. */
  const ejecutar = (ruta: string, body: object, mensaje: string, despues?: () => void) =>
    accion.run(async () => {
      await api(`/api/flujo/batches/${encodeURIComponent(sel)}/${ruta}`, { method: 'POST', body });
      despues?.();
      det.reload();
      lista.reload();
      return mensaje;
    });

  const etapa = nueva ? 1 : d?.flujo.etapa ?? 1;
  const cerrado = d?.flujo.estado === 'CERRADO';

  return (
    <>
      <Head title="Flujo de proceso industrial en vivo" tags="Se actualiza cada 3 s" />

      <section className="panel fl-top">
        <label>
          Batch activo
          <select value={sel} onChange={(e) => setSel(e.target.value)} aria-label="Batch activo">
            {rol === 'ADMINISTRADOR' && <option value={NUEVA}>＋ Nueva orden de producción…</option>}
            {lista.data?.map((b) => (
              <option key={b.codigo} value={b.codigo}>{b.codigo} · lote {b.lote} · {b.receta ?? 'sin receta'} · {ESTADO_TXT[b.estado_flujo] ?? b.estado_flujo}</option>
            ))}
          </select>
        </label>
        <div>
          <span className="hint">Rol conectado</span>
          <div><span className="chip">{ROLNAME[rol]} · {user!.nombre}</span></div>
        </div>
        <Link className="btn" to="/simulador">Abrir estación óptica (simulador)</Link>
      </section>

      <Estado error={lista.error} loading={lista.loading} data={lista.data}>
        {lista.data && !lista.data.length && !nueva && (
          <div className="alert warn" role="status">
            {rol === 'ADMINISTRADOR' ? 'Todavía no hay batches en la línea. Elige «Nueva orden de producción» para emitir la primera.' : 'No tienes batches asignados en la línea por ahora.'}
          </div>
        )}
      </Estado>

      <Etapas etapa={etapa} cerrado={cerrado} />

      <Msg ok={accion.ok} err={accion.err} />

      {nueva && rol === 'ADMINISTRADOR' && (
        <NuevaOrden
          busy={accion.busy}
          onCrear={(body, codigo) =>
            accion.run(async () => {
              await api('/api/flujo/ordenes', { method: 'POST', body });
              lista.reload();
              setSel(codigo);
              return `Orden liberada: el batch ${codigo} pasó a la etapa 2`;
            })
          }
        />
      )}

      {!nueva && sel && !d && det.error && <Msg err={det.error.message} />}
      {!nueva && sel && !d && !det.error && <p className="hint" aria-live="polite">Cargando…</p>}

      {d && (
        <div className="fl-cols">
          <EstacionOptica d={d} />
          <section className="panel" style={{ display: 'grid', gap: 14 }}>
            <Resumen d={d} codigo={sel} />
            {rol === 'OPERADOR' && <PanelOperador d={d} busy={accion.busy} onRecalibrar={(angulo, detalle) => ejecutar('recalibrar', { angulo, detalle }, 'Ajuste confirmado: el supervisor recibió el aviso')} />}
            {rol === 'SUPERVISOR' && (
              <PanelSupervisor
                d={d}
                busy={accion.busy}
                onAprobar={(c, limpiar) => ejecutar('calidad', { comentario: c || undefined }, 'Control de calidad aprobado: el batch pasó a la etapa 5', limpiar)}
                onCerrar={(c, limpiar) => ejecutar('cerrar', { comentario: c || undefined }, 'Batch cerrado y consolidado en la auditoría', limpiar)}
              />
            )}
            {rol === 'ADMINISTRADOR' && (
              <PanelAdmin
                d={d}
                busy={accion.busy}
                onLiberar={() => ejecutar('liberar', {}, 'Orden liberada: el batch pasó a la etapa 2')}
                onReabrir={(motivo, limpiar) => ejecutar('reabrir', { motivo }, 'Batch reabierto: vuelve a control de calidad', limpiar)}
              />
            )}
          </section>
        </div>
      )}

      {d && <Canal rol={rol} d={d} codigo={sel} onEnviado={det.reload} />}
    </>
  );
}

/* ---------------- Etapas ---------------- */

function Etapas({ etapa, cerrado }: { etapa: number; cerrado: boolean }) {
  return (
    <section className="panel" aria-label="Etapas del proceso">
      <ol className="fl-steps">
        {ETAPAS.map(([titulo, desc], i) => {
          const n = i + 1;
          const done = n < etapa || cerrado;
          const now = n === etapa && !cerrado;
          return (
            <li key={n} className={`fl-step ${done ? 'done' : now ? 'now' : ''}`} aria-current={now ? 'step' : undefined}>
              <span className="fl-dot" aria-hidden="true">{done ? '✓' : n}</span>
              <b>Etapa {n}</b>
              <small>{done ? 'Completada' : now ? 'Etapa activa' : 'Pendiente'}</small>
              <span className="hint" style={{ display: 'block', fontSize: '0.72rem' }} title={desc}>{titulo}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/* ---------------- Estación óptica ---------------- */

const punto = (grados: number, r: number): [number, number] => {
  const a = (grados * Math.PI) / 180;
  return [150 + r * Math.sin(a), 150 - r * Math.cos(a)];
};
const sector = (a: number, b: number, r: number) => {
  const [x1, y1] = punto(a, r);
  const [x2, y2] = punto(b, r);
  return `M150 150 L${x1} ${y1} A${r} ${r} 0 0 1 ${x2} ${y2}Z`;
};

function EstacionOptica({ d }: { d: Detalle }) {
  const { receta, lectura, flujo, contadores, batch } = d;
  const detenida = flujo.estado === 'DETENIDA_ANGULO';
  const fuera = lectura?.resultado === 'RECHAZADO';
  // Sin receta no hay tolerancia contra la cual comparar: la lectura se muestra, pero no se evalúa.
  const sinTolerancia = receta?.tol_min == null || receta?.tol_max == null;
  const clase = !lectura || sinTolerancia ? 'nd' : fuera ? 'mal' : 'ok';
  const color = sinTolerancia ? '#9aa4b2' : fuera ? '#f2918a' : '#5fcb93';
  const etiqueta = !lectura ? 'Sin lecturas todavía' : sinTolerancia ? 'SIN RECETA · NO EVALUABLE' : detenida ? 'DETENIDA · ÁNGULO' : fuera ? 'FUERA DE TOLERANCIA' : lectura.origen === 'RECALIBRACION' ? 'CALIBRADO · EN TOLERANCIA' : 'EN TOLERANCIA';
  const procesadas = contadores.total;
  const pct = Math.min(100, Math.round((procesadas / Math.max(1, batch.cantidad)) * 100));
  const tick = Array.from({ length: 12 }, (_, i) => i * 30);
  const aguja = lectura ? punto(lectura.angulo, 100) : null;
  return (
    <section className="fl-dial" aria-label="Estación óptica, medición angular">
      <small>Estación óptica · medición angular</small>
      <svg viewBox="0 0 300 300" role="img" aria-label={lectura ? `Lectura de ${fnum(lectura.angulo, 1)} grados, ${etiqueta.toLowerCase()}` : 'Sin lecturas'}>
        {[100, 70, 40].map((r) => <circle key={r} cx="150" cy="150" r={r} fill="none" stroke="#2c384d" />)}
        {tick.map((g) => {
          const [x1, y1] = punto(g, 100);
          const [x2, y2] = punto(g, 108);
          const [tx, ty] = punto(g, 122);
          return (
            <g key={g}>
              <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#2c384d" />
              <text x={tx} y={ty + 3} textAnchor="middle" fill="#7f90a8" fontSize="9">{g}</text>
            </g>
          );
        })}
        {receta?.tol_min != null && receta.tol_max != null && <path d={sector(receta.tol_min, receta.tol_max, 100)} fill="rgba(34,197,94,0.4)" />}
        {lectura && fuera && <path d={sector(lectura.angulo - 7, lectura.angulo + 7, 100)} fill="rgba(239,68,68,0.45)" />}
        {aguja && lectura && (
          <>
            <line x1="150" y1="150" x2={aguja[0]} y2={aguja[1]} stroke={color} strokeWidth="2.5" />
            <circle cx={aguja[0]} cy={aguja[1]} r="4" fill={color} />
          </>
        )}
        <circle cx="150" cy="150" r="3.5" fill="#fff" />
      </svg>
      <div className={`ang ${clase}`}>{lectura ? `${fnum(lectura.angulo, 1)}°` : '—'}</div>
      <div className={clase} style={{ fontWeight: 600, fontSize: '0.85rem' }}>{etiqueta}</div>
      <div className="cuentas">
        {procesadas} / {batch.cantidad} palanquillas ({pct}%)<br />
        Aprobadas: {contadores.aprobadas} · Rechazadas: {contadores.rechazadas} · Detenciones: {contadores.detenciones}
      </div>
      {receta?.tol_min != null && <div className="cuentas">Tolerancia {fnum(receta.tol_min, 1)}° – {fnum(receta.tol_max, 1)}°</div>}
    </section>
  );
}

/* ---------------- Resumen del batch ---------------- */

function Resumen({ d, codigo }: { d: Detalle; codigo: string }) {
  const { batch, receta, flujo, contadores } = d;
  const pct = Math.min(100, Math.round((contadores.total / Math.max(1, batch.cantidad)) * 100));
  return (
    <>
      <div className="row">
        <h2 className="mono">{codigo} · lote {batch.lote}</h2>
        <span className="sp" />
        <span className={`pill ${flujo.estado === 'DETENIDA_ANGULO' ? 'RECHAZADO' : flujo.estado === 'CERRADO' ? 'neutral' : 'APROBADO'}`}>{ESTADO_TXT[flujo.estado] ?? flujo.estado}</span>
      </div>
      <div>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="hint">Avance del lote</span>
          <b>{contadores.total} / {batch.cantidad} palanquillas ({pct}%)</b>
        </div>
        <div className="fl-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Avance del lote"><div className="fl-fill" style={{ width: `${pct}%` }} /></div>
      </div>
      {flujo.motivo_detencion && <div className="alert err" role="alert">Línea detenida: {flujo.motivo_detencion}.</div>}
      <dl>
        <dt>Receta</dt><dd>{receta ? `${receta.codigo} (v${receta.version})` : 'Sin receta asociada'}</dd>
        {receta && <><dt>Producto</dt><dd>{receta.producto} · {receta.materialidad} · {fnum(receta.espesor, 1)} {receta.unidad_espesor}</dd>
          <dt>Tolerancia</dt><dd className="mono">{receta.tol_min != null ? `${fnum(receta.tol_min, 1)}° – ${fnum(receta.tol_max, 1)}°` : 'No definida'}</dd></>}
        <dt>Operador</dt><dd>{batch.operador ?? 'Sin asignar'}</dd>
        <dt>Inicio</dt><dd className="mono">{fdt(batch.fecha_inicio)}</dd>
        {batch.fecha_fin && <><dt>Cierre</dt><dd className="mono">{fdt(batch.fecha_fin)}</dd></>}
        {flujo.ajuste && <><dt>Última recalibración</dt><dd>{fnum(flujo.ajuste.angulo, 1)}° · {flujo.ajuste.detalle}</dd></>}
      </dl>
    </>
  );
}

/* ---------------- Acciones por rol ---------------- */

function PanelOperador({ d, busy, onRecalibrar }: { d: Detalle; busy: boolean; onRecalibrar: (angulo: number, detalle: string) => Promise<boolean> }) {
  const [angulo, setAngulo] = useState('');
  const [detalle, setDetalle] = useState('');
  const [error, setError] = useState<string | null>(null);
  if (!d.permisos.recalibrar) {
    const e = d.flujo.etapa;
    return <div className="alert warn" role="status">{e < 3 ? 'La línea opera con normalidad. Si la estación óptica mide un ángulo fuera de tolerancia, aquí aparecerá el formulario de recalibración.' : e === 4 ? 'Ajuste enviado. Esperando la validación del supervisor.' : 'Este batch no requiere acciones de línea.'}</div>;
  }
  const enviar = async (ev: FormEvent) => {
    ev.preventDefault();
    const n = Number(angulo.trim().replace(',', '.'));
    if (angulo.trim() === '' || Number.isNaN(n)) return setError('Ingrese el nuevo ángulo como número, por ejemplo 12,0');
    setError(null);
    if (await onRecalibrar(n, detalle)) { setAngulo(''); setDetalle(''); }
  };
  return (
    <form className="fl-acc linea" onSubmit={enviar}>
      <b>Acción de línea: recalibrar el ángulo y avisar al supervisor</b>
      {d.receta?.tol_min != null && <span className="hint">El nuevo ángulo debe quedar entre {fnum(d.receta.tol_min, 1)}° y {fnum(d.receta.tol_max, 1)}°.</span>}
      <label>Nuevo ángulo calibrado (°)<input inputMode="decimal" value={angulo} onChange={(e) => setAngulo(e.target.value)} placeholder="12,0" required /></label>
      <label>Detalle del ajuste mecánico<textarea value={detalle} onChange={(e) => setDetalle(e.target.value)} maxLength={300} placeholder="Ej.: reajuste de guía de entrada, torque revisado" required /></label>
      {error && <div className="alert err" role="alert">{error}</div>}
      <button className="btn primary" disabled={busy}>Confirmar ajuste y avisar al supervisor</button>
    </form>
  );
}

function PanelSupervisor({ d, busy, onAprobar, onCerrar }: { d: Detalle; busy: boolean; onAprobar: (c: string, limpiar: () => void) => Promise<boolean>; onCerrar: (c: string, limpiar: () => void) => Promise<boolean> }) {
  const [comentario, setComentario] = useState('');
  const limpiar = () => setComentario('');
  const { aprobar_calidad: puedeAprobar, cerrar: puedeCerrar } = d.permisos;
  const sin = !puedeAprobar && !puedeCerrar;
  return (
    <div className="fl-acc calidad">
      <b>Validación de calidad e inspección</b>
      {sin && (
        <span className="hint">
          {d.flujo.etapa === 3 ? 'La línea está detenida: espera la recalibración del operador.' : d.flujo.etapa < 3 ? 'Todavía no hay nada que validar en este batch.' : 'Este batch ya está cerrado.'}
        </span>
      )}
      <label>Comentario del supervisor<textarea value={comentario} onChange={(e) => setComentario(e.target.value)} maxLength={300} disabled={sin} placeholder="Ej.: revisión realizada, el ángulo recalibrado cumple la tolerancia" /></label>
      <button className="btn primary" disabled={busy || !puedeAprobar} onClick={() => onAprobar(comentario, limpiar)}>Aprobar control de calidad (paso a etapa 5)</button>
      <button className="btn" disabled={busy || !puedeCerrar} onClick={() => onCerrar(comentario, limpiar)}>Cerrar lote y consolidar auditoría</button>
    </div>
  );
}

function PanelAdmin({ d, busy, onLiberar, onReabrir }: { d: Detalle; busy: boolean; onLiberar: () => Promise<boolean>; onReabrir: (motivo: string, limpiar: () => void) => Promise<boolean> }) {
  const [motivo, setMotivo] = useState('');
  const { liberar, reabrir } = d.permisos;
  if (!liberar && !reabrir) return <div className="alert warn" role="status">Como administrador puedes liberar órdenes nuevas y reabrir batches cerrados para una revisión extraordinaria. Este batch no necesita ninguna de las dos cosas ahora.</div>;
  return (
    <div className="fl-acc">
      {liberar && (
        <>
          <b>Ingeniería y orden</b>
          <span className="hint">El batch está planificado. Al liberarlo pasa a la línea de trefilado (etapa 2).</span>
          <button className="btn primary" disabled={busy} onClick={onLiberar}>Liberar orden a línea (etapa 2)</button>
        </>
      )}
      {reabrir && (
        <>
          <b>Reapertura extraordinaria</b>
          <label>Motivo<input value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={300} placeholder="Ej.: revisión pedida por el cliente" /></label>
          <button className="btn" disabled={busy || motivo.trim().length < 5} onClick={() => onReabrir(motivo.trim(), () => setMotivo(''))}>Reabrir batch para revisión</button>
        </>
      )}
    </div>
  );
}

function NuevaOrden({ busy, onCrear }: { busy: boolean; onCrear: (body: object, codigo: string) => Promise<boolean> }) {
  const recetas = useApi<Receta[]>('/api/recetas');
  const operadores = useApi<{ id: number; nombre: string }[]>('/api/operadores');
  const [f, setF] = useState({ id_receta: '', batch: '', lote: '', cantidad: '20', id_operador: '' });
  const vigentes = (recetas.data ?? []).filter((r) => r.activa);
  const receta = vigentes.find((r) => String(r.id_receta) === (f.id_receta || String(vigentes[0]?.id_receta)));
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!receta) return;
    const ok = await onCrear(
      { id_receta: receta.id_receta, batch: f.batch.trim(), lote: f.lote.trim(), cantidad: Number(f.cantidad), id_operador: f.id_operador ? Number(f.id_operador) : null },
      f.batch.trim(),
    );
    if (ok) setF({ id_receta: '', batch: '', lote: '', cantidad: '20', id_operador: '' });
  };
  return (
    <form className="panel" onSubmit={enviar} style={{ display: 'grid', gap: 12 }}>
      <h2>Configurar y emitir orden de producción</h2>
      <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
        <label>Receta vigente
          <select value={receta ? String(receta.id_receta) : ''} onChange={set('id_receta')} required>
            {vigentes.map((r) => <option key={r.id_receta} value={r.id_receta}>{r.codigo} (v{r.version}) · {r.descripcion}</option>)}
          </select>
        </label>
        <label>Batch objetivo<input value={f.batch} onChange={set('batch')} placeholder="B-0421" maxLength={40} required /></label>
        <label>Lote<input value={f.lote} onChange={set('lote')} placeholder="L-2026" maxLength={40} required /></label>
        <label>Objetivo (palanquillas)<input type="number" min={1} max={100000} value={f.cantidad} onChange={set('cantidad')} required /></label>
        <label>Operador (opcional)
          <select value={f.id_operador} onChange={set('id_operador')}>
            <option value="">Sin asignar</option>
            {operadores.data?.map((o) => <option key={o.id} value={o.id}>{o.nombre}</option>)}
          </select>
        </label>
        <div>
          <span className="hint">Tolerancia angular (de la receta)</span>
          <div className="mono" style={{ paddingBlock: 7 }}>{receta?.tolerancia_min != null ? `${fnum(receta.tolerancia_min, 1)}° – ${fnum(receta.tolerancia_max, 1)}°` : '—'}</div>
        </div>
      </div>
      {!vigentes.length && !recetas.loading && <div className="alert warn" role="status">No hay recetas vigentes. Crea una en «Recetas» antes de emitir una orden.</div>}
      <div><button className="btn primary" disabled={busy || !receta}>Liberar orden a línea (etapa 2)</button></div>
    </form>
  );
}

/* ---------------- Canal de avisos ---------------- */

function Canal({ rol, d, codigo, onEnviado }: { rol: Rol; d: Detalle; codigo: string; onEnviado: () => void }) {
  const [destino, setDestino] = useState(DESTINO_INICIAL[rol]);
  const [tipo, setTipo] = useState('Orden');
  const [mensaje, setMensaje] = useState('');
  const a = useAccion();
  const enviar = (e: FormEvent) => {
    e.preventDefault();
    a.run(async () => {
      await api(`/api/flujo/batches/${encodeURIComponent(codigo)}/avisos`, { method: 'POST', body: { destino, tipo, mensaje } });
      setMensaje('');
      onEnviado();
    });
  };
  return (
    <section className="panel">
      <div className="row"><h2>Canal de avisos operativos entre roles</h2><span className="sp" /><span className="hint">Origen → destino · hora</span></div>
      <form className="fl-send" onSubmit={enviar} style={{ marginTop: 12 }}>
        <label>Dirigido a
          <select value={destino} onChange={(e) => setDestino(e.target.value)}>
            {['Supervisor', 'Operador', 'Administrador', 'Supervisor / Operador'].map((x) => <option key={x}>{x}</option>)}
          </select>
        </label>
        <label>Tipo de aviso
          <select value={tipo} onChange={(e) => setTipo(e.target.value)}>{['Orden', 'Alerta', 'Confirmación'].map((x) => <option key={x}>{x}</option>)}</select>
        </label>
        <label>Mensaje<input value={mensaje} onChange={(e) => setMensaje(e.target.value)} maxLength={500} placeholder="Enviar aviso al flujo" /></label>
        <button className="btn primary" disabled={a.busy || !mensaje.trim()}>Enviar aviso</button>
      </form>
      <Msg err={a.err} />
      <div className="fl-avisos" aria-live="polite">
        {!d.avisos.length && <p className="hint">Todavía no hay avisos para este batch.</p>}
        {d.avisos.map((x) => (
          <article key={x.id} className={`fl-aviso ${x.origen === 'ESTACION_OPTICA' ? 'sistema' : x.tipo === 'Cierre' ? 'cierre' : ''}`}>
            <header>
              <span><b>{x.origen.replace('_', ' ')} → {x.destino}</b> · {x.tipo}{x.usuario ? ` · ${x.usuario}` : ''}</span>
              <span className="mono">{fdt(x.fecha_hora)}</span>
            </header>
            {x.mensaje}
          </article>
        ))}
      </div>
    </section>
  );
}
