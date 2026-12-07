import { asyncRouter } from '../asyncRouter.js';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { requireRole } from '../security.js';

const PERIODOS: Record<string, number> = { '24h': 1, '7d': 7, '30d': 30 };
const q = z.object({ periodo: z.enum(['24h', '7d', '30d']).default('7d') });

export function dashboardRouter(db: Db, cfg: Config) {
  const r = asyncRouter();
  // CU-05: indicadores (supervisor y administrador).
  r.get('/dashboard', requireRole(db, 'SUPERVISOR', 'ADMINISTRADOR'), async (req, res) => {
    const p = q.safeParse(req.query);
    if (!p.success) return res.status(422).json({ error: 'Periodo no válido' });
    const dias = PERIODOS[p.data.periodo];
    const desde = new Date(Date.now() - dias * 24 * 3600 * 1000).toISOString();

    const filas = await db.all<{ fecha: string; estado: string; receta: string | null }>(
      `SELECT i.fecha_inicio AS fecha, res.resultado AS estado, r.codigo AS receta
       FROM inspeccion i JOIN resultado res ON res.id_inspeccion=i.id_inspeccion
       JOIN batch b ON b.id_batch=i.id_batch LEFT JOIN receta r ON r.id_receta=b.id_receta
       WHERE i.fecha_inicio >= ?`,
      desde,
    );
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: cfg.tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    const porDia = new Map<string, { dia: string; aprobadas: number; rechazadas: number; sin_receta: number }>();
    const porReceta = new Map<string, { receta: string; total: number; rechazadas: number }>();
    let aprobadas = 0, rechazadas = 0, sin = 0;
    for (const f of filas) {
      const dia = fmt.format(new Date(f.fecha));
      const d = porDia.get(dia) ?? { dia, aprobadas: 0, rechazadas: 0, sin_receta: 0 };
      if (f.estado === 'APROBADO') { d.aprobadas++; aprobadas++; }
      else if (f.estado === 'RECHAZADO') { d.rechazadas++; rechazadas++; }
      else { d.sin_receta++; sin++; }
      porDia.set(dia, d);
      if (f.receta && (f.estado === 'APROBADO' || f.estado === 'RECHAZADO')) {
        const x = porReceta.get(f.receta) ?? { receta: f.receta, total: 0, rechazadas: 0 };
        x.total++;
        if (f.estado === 'RECHAZADO') x.rechazadas++;
        porReceta.set(f.receta, x);
      }
    }
    const evaluadas = aprobadas + rechazadas;
    res.json({
      periodo: p.data.periodo,
      total: filas.length,
      aprobadas,
      rechazadas,
      sin_receta: sin,
      pct_rechazo: evaluadas ? Math.round((rechazadas / evaluadas) * 1000) / 10 : 0,
      por_dia: [...porDia.values()].sort((a, b) => a.dia.localeCompare(b.dia)),
      por_receta: [...porReceta.values()]
        .map((x) => ({ ...x, tasa: Math.round((x.rechazadas / x.total) * 1000) / 10 }))
        .sort((a, b) => a.receta.localeCompare(b.receta)),
    });
  });
  return r;
}
