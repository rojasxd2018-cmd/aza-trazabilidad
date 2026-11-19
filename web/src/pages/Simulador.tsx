import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Head } from '../ui';

interface Resp { code: number; body: unknown; ext: string }

/**
 * CU-09: simulador del sistema de captura. No usa sesion de persona: se
 * autentica con la clave de API de una fuente (X-API-Key), igual que la camara.
 */
export default function Simulador() {
  const [key, setKey] = useState(import.meta.env.DEV ? 'aza_demo_simulador_01_clave_de_desarrollo' : '');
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

  return (
    <div className="login" style={{ maxWidth: 760 }}>
      <Head title="Simulador del sistema de captura" tags="CU-09 · H-U 07 · R/F 08, 14" />
      <form className="panel grid" onSubmit={enviar}>
        <label htmlFor="sk" style={{ gridColumn: '1 / -1' }}>Clave de API de la fuente<input id="sk" type="password" autoComplete="off" required value={key} onChange={(e) => setKey(e.target.value)} /></label>
        <label htmlFor="si">ID externo<input id="si" required value={ext} onChange={(e) => setExt(e.target.value)} /></label>
        <label htmlFor="sb">Batch<input id="sb" required value={batch} onChange={(e) => setBatch(e.target.value)} /></label>
        <label htmlFor="sa">Medición angular (°)<input id="sa" required value={ang} onChange={(e) => setAng(e.target.value)} /></label>
        <label htmlFor="se">Resultado informado
          <select id="se" value={informado} onChange={(e) => setInformado(e.target.value)}><option value="">(lo calcula el sistema)</option><option>APROBADO</option><option>RECHAZADO</option></select>
        </label>
        <button className="btn primary" disabled={busy}>Enviar a la API</button>
      </form>
      <p className="hint">Prueba casos inválidos: un batch que no existe, una medición de 400 o texto, o repetir un ID (respuesta 409).</p>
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
