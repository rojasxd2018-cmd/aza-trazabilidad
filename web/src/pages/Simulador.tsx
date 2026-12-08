import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Head, Pill } from '../ui';

interface Resp { code: number; body: unknown; ext: string }
interface Fila { ext: string; batch: string; ang: number; code: number; detalle: string }
interface Conteo { enviadas: number; aprobadas: number; rechazadas: number; sin_receta: number; errores: number }

const CERO: Conteo = { enviadas: 0, aprobadas: 0, rechazadas: 0, sin_receta: 0, errores: 0 };
const pausa = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * CU-09: simulador del sistema de captura. No usa sesion de persona: se
 * autentica con la clave de API de una fuente (X-API-Key), igual que la camara.
 * Tiene dos modos: envio manual de una medicion y simulacion continua de un turno.
 */
export default function Simulador() {
  const [key, setKey] = useState(import.meta.env.DEV ? 'aza_demo_simulador_01_clave_de_desarrollo' : '');

  /* ---------- Envio manual ---------- */
  const [ext, setExt] = useState(`SIM-${Date.now().toString(36).toUpperCase()}`);
  const [batch, setBatch] = useState('B-0417');
  const [ang, setAng] = useState('12,4');
  const [informado, setInformado] = useState('');
  const [resp, setResp] = useState<Resp | null>(null);
  const [hist, setHist] = useState<Resp[]>([]);
  const [busy, setBusy] = useState(false);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    // Si no es un numero se envia tal cual (texto) para probar el rechazo 422.
    const n = Number(ang.replace(',', '.'));
    const body: Record<string, unknown> = { id_externo: ext, batch, medicion_angular: ang.trim() !== '' && !Number.isNaN(n) ? n : ang };
    if (informado) body.resultado_informado = informado;
    try {
      const r = await fetch('/api/v1/inspecciones', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': key }, body: JSON.stringify(body) });
      const txt = await r.text();
      let parsed: unknown = txt;
      try { parsed = JSON.parse(txt); } catch { /* texto plano */ }
      const out = { code: r.status, body: parsed, ext };
      setResp(out); setHist((h) => [out, ...h].slice(0, 8));
      if (r.status === 201) setExt(`SIM-${Date.now().toString(36).toUpperCase()}`);
    } catch {
      const out = { code: 0, body: { error: 'No se pudo conectar con la API' }, ext };
      setResp(out);
    } finally { setBusy(false); }
  };

  /* ---------- Simulacion continua ---------- */
  const [batches, setBatches] = useState('B-0411, B-0412, B-0417');
  const [cantidad, setCantidad] = useState('20');
  const [intervalo, setIntervalo] = useState('2');
  const [pctFuera, setPctFuera] = useState('20');
  const [tolMin, setTolMin] = useState('8');
  const [tolMax, setTolMax] = useState('16');
  const [corriendo, setCorriendo] = useState(false);
  const [conteo, setConteo] = useState<Conteo>(CERO);
  const [filas, setFilas] = useState<Fila[]>([]);
  const [aviso, setAviso] = useState<string | null>(null);
  const detener = useRef(false);

  // Si se sale de la pantalla mientras corre, se corta el ciclo.
  useEffect(() => () => { detener.current = true; }, []);

  const iniciar = async () => {
    const lista = batches.split(',').map((s) => s.trim()).filter(Boolean);
    const total = Math.min(500, Math.max(1, Math.floor(Number(cantidad)) || 0));
    const seg = Math.min(60, Math.max(0.2, Number(intervalo) || 0));
    const pct = Math.min(100, Math.max(0, Number(pctFuera) || 0));
    const lo = Number(tolMin.replace(',', '.'));
    const hi = Number(tolMax.replace(',', '.'));
    if (!key.trim()) return setAviso('Ingrese la clave de API de la fuente (arriba).');
    if (!lista.length) return setAviso('Indique al menos un batch.');
    if (!(Number.isFinite(lo) && Number.isFinite(hi) && lo < hi)) return setAviso('El rango esperado debe tener mínimo menor que máximo.');

    setAviso(null);
    detener.current = false;
    setCorriendo(true);
    setConteo(CERO);
    setFilas([]);
    const prefijo = `SIM-${Date.now().toString(36).toUpperCase()}`;
    let c: Conteo = { ...CERO };

    for (let i = 1; i <= total && !detener.current; i++) {
      // Una parte de las mediciones cae fuera del rango esperado de la receta.
      const fuera = Math.random() * 100 < pct;
      const bruto = fuera
        ? (Math.random() < 0.5 ? lo - 1 - Math.random() * 5 : hi + 1 + Math.random() * 5)
        : lo + Math.random() * (hi - lo);
      const angulo = Math.min(359.999, Math.max(0, +bruto.toFixed(3)));
      const b = lista[Math.floor(Math.random() * lista.length)];
      const id = `${prefijo}-${String(i).padStart(3, '0')}`;

      let code = 0;
      let detalle = 'sin conexión con la API';
      try {
        const r = await fetch('/api/v1/inspecciones', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-API-Key': key },
          body: JSON.stringify({ id_externo: id, batch: b, medicion_angular: angulo }),
        });
        code = r.status;
        const cuerpo = await r.json().catch(() => null) as { resultado?: string; error?: string; detalle?: string[] } | null;
        detalle = r.status === 201 && cuerpo?.resultado ? cuerpo.resultado : (cuerpo?.detalle?.[0] ?? cuerpo?.error ?? `Error ${r.status}`);
      } catch { /* queda "sin conexión" */ }

      c = { ...c, enviadas: c.enviadas + 1 };
      if (code === 201 && detalle === 'APROBADO') c = { ...c, aprobadas: c.aprobadas + 1 };
      else if (code === 201 && detalle === 'RECHAZADO') c = { ...c, rechazadas: c.rechazadas + 1 };
      else if (code === 201 && detalle === 'SIN_RECETA') c = { ...c, sin_receta: c.sin_receta + 1 };
      else c = { ...c, errores: c.errores + 1 };
      setConteo(c);
      setFilas((f) => [{ ext: id, batch: b, ang: angulo, code, detalle }, ...f].slice(0, 12));

      if (code === 401) { setAviso('La clave de API no es válida: se detuvo la simulación.'); break; }
      if (i < total && !detener.current) await pausa(seg * 1000);
    }
    setCorriendo(false);
  };

  return (
    <div className="login" style={{ maxWidth: 820 }}>
      <Head title="Simulador del sistema de captura" tags="CU-09 · H-U 07 · R/F 08, 14" />
      <p className="hint">
        Reemplaza a la cámara y al software de visión: envía mediciones angulares a la API con la clave de una fuente de captura.
        El sistema valida cada medición, la compara con la tolerancia de la receta del batch y la guarda como aprobada, rechazada o sin receta.
      </p>

      <section className="panel" style={{ display: 'grid', gap: 12 }}>
        <label htmlFor="sk">Clave de API de la fuente
          <input id="sk" type="password" autoComplete="off" required value={key} onChange={(e) => setKey(e.target.value)} />
        </label>
        <span className="hint">La entrega el administrador en «Usuarios y roles → Fuentes de captura» (se muestra una sola vez al crearla o rotarla).</span>
      </section>

      <h2>Simulación continua de un turno</h2>
      <form className="panel grid" onSubmit={(e) => { e.preventDefault(); void iniciar(); }}>
        <label htmlFor="cb" style={{ gridColumn: '1 / -1' }}>Batches (separados por coma)
          <input id="cb" value={batches} onChange={(e) => setBatches(e.target.value)} disabled={corriendo} />
        </label>
        <label htmlFor="cc">Cantidad de mediciones
          <input id="cc" type="number" min={1} max={500} value={cantidad} onChange={(e) => setCantidad(e.target.value)} disabled={corriendo} />
        </label>
        <label htmlFor="ci">Segundos entre envíos
          <input id="ci" type="number" min={0.2} max={60} step={0.1} value={intervalo} onChange={(e) => setIntervalo(e.target.value)} disabled={corriendo} />
        </label>
        <label htmlFor="cp">% fuera de tolerancia
          <input id="cp" type="number" min={0} max={100} value={pctFuera} onChange={(e) => setPctFuera(e.target.value)} disabled={corriendo} />
        </label>
        <label htmlFor="cmn">Tolerancia mínima de la receta (°)
          <input id="cmn" value={tolMin} onChange={(e) => setTolMin(e.target.value)} disabled={corriendo} />
        </label>
        <label htmlFor="cmx">Tolerancia máxima de la receta (°)
          <input id="cmx" value={tolMax} onChange={(e) => setTolMax(e.target.value)} disabled={corriendo} />
        </label>
        <div className="row">
          <button className="btn primary" type="submit" disabled={corriendo}>{corriendo ? 'Enviando…' : 'Iniciar simulación'}</button>
          <button className="btn" type="button" disabled={!corriendo} onClick={() => { detener.current = true; }}>Detener</button>
        </div>
      </form>
      <p className="hint">
        Los rangos de tolerancia solo sirven para generar mediciones realistas; quien decide si una medición se aprueba o se rechaza es el sistema, con la tolerancia guardada en la receta.
        Si el dashboard está abierto en otra pestaña, se actualiza cada 5 segundos.
      </p>
      {aviso && <div className="alert warn" role="alert">{aviso}</div>}

      {conteo.enviadas > 0 && (
        <section aria-live="polite" style={{ display: 'grid', gap: 12 }}>
          <div className="stats">
            <div className="stat"><small>Enviadas</small><b>{conteo.enviadas}</b></div>
            <div className="stat good"><small>Aprobadas</small><b>{conteo.aprobadas}</b></div>
            <div className="stat bad"><small>Rechazadas</small><b>{conteo.rechazadas}</b></div>
            <div className="stat"><small>Sin receta</small><b>{conteo.sin_receta}</b></div>
            <div className="stat"><small>Errores</small><b>{conteo.errores}</b></div>
          </div>
          <div className="tablewrap">
            <table>
              <thead><tr><th>ID externo</th><th>Batch</th><th className="num">Ángulo (°)</th><th>HTTP</th><th>Resultado</th></tr></thead>
              <tbody>
                {filas.map((f) => (
                  <tr key={f.ext}>
                    <td className="mono">{f.ext}</td>
                    <td className="mono">{f.batch}</td>
                    <td className="num">{f.ang.toLocaleString('es-CL', { minimumFractionDigits: 3, maximumFractionDigits: 3 })}</td>
                    <td><span className={`pill ${f.code === 201 ? 'on' : 'off'}`}>{f.code || '—'}</span></td>
                    <td>{f.code === 201 ? <Pill estado={f.detalle} /> : f.detalle}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <h2>Envío manual de una medición</h2>
      <form className="panel grid" onSubmit={enviar}>
        <label htmlFor="si">ID externo<input id="si" required value={ext} onChange={(e) => setExt(e.target.value)} /></label>
        <label htmlFor="sb">Batch<input id="sb" required value={batch} onChange={(e) => setBatch(e.target.value)} /></label>
        <label htmlFor="sa">Medición angular (°)<input id="sa" required value={ang} onChange={(e) => setAng(e.target.value)} /></label>
        <label htmlFor="se">Resultado informado
          <select id="se" value={informado} onChange={(e) => setInformado(e.target.value)}><option value="">(lo calcula el sistema)</option><option>APROBADO</option><option>RECHAZADO</option></select>
        </label>
        <button className="btn primary" disabled={busy}>Enviar a la API</button>
      </form>
      <p className="hint">Prueba casos inválidos: un batch que no existe, una medición de 400 o texto, o repetir un ID (respuesta 409). Si informas un resultado que contradice la tolerancia, el sistema lo corrige y lo deja indicado.</p>
      {resp && (
        <section className="panel" aria-live="polite">
          <h2 style={{ marginBottom: 8 }}>Respuesta de la API <span className={`pill ${resp.code > 0 && resp.code < 300 ? 'on' : 'off'}`} style={{ marginLeft: 6 }}>{resp.code || 'sin conexión'}</span></h2>
          <pre>{JSON.stringify(resp.body, null, 2)}</pre>
        </section>
      )}
      {hist.length > 0 && (
        <div className="tablewrap">
          <table>
            <thead><tr><th>ID externo</th><th>Respuesta</th></tr></thead>
            <tbody>{hist.map((h, i) => <tr key={i}><td className="mono">{h.ext}</td><td><span className={`pill ${h.code > 0 && h.code < 300 ? 'on' : 'off'}`}>{h.code}</span></td></tr>)}</tbody>
          </table>
        </div>
      )}
      <p className="hint"><Link to="/login">Volver al inicio de sesión</Link></p>
    </div>
  );
}
