import { asyncRouter } from '../asyncRouter.js';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { audit, nowIso, requireRole } from '../security.js';

const BASE_SELECT = `
  SELECT i.id_inspeccion AS id, i.id_externo, i.fecha_inicio AS fecha,
         b.codigo AS batch, l.codigo AS lote, r.codigo AS receta,
         m.medicion_angular AS angulo, res.resultado AS estado, f.nombre AS fuente
  FROM inspeccion i
  JOIN batch b ON b.id_batch = i.id_batch
  JOIN lote l ON l.id_lote = b.id_lote
  LEFT JOIN receta r ON r.id_receta = b.id_receta
  JOIN resultado res ON res.id_inspeccion = i.id_inspeccion
  LEFT JOIN medicion m ON m.id_medicion = (SELECT MIN(id_medicion) FROM medicion WHERE id_inspeccion = i.id_inspeccion)
  LEFT JOIN fuente_captura f ON f.id_fuente = i.id_fuente`;

const filtroSchema = z.object({
  desde: z.string().datetime({ offset: true }).optional(),
  hasta: z.string().datetime({ offset: true }).optional(),
  lote: z.string().max(40).optional(),
  receta: z.string().max(40).optional(),
  estado: z.enum(['APROBADO', 'RECHAZADO', 'SIN_RECETA']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(15),
});

const obsSchema = z.object({ texto: z.string().trim().min(1, 'La observación no puede estar vacía').max(1000) });

export function inspeccionesRouter(db: Db, _cfg: Config) {
  const r = asyncRouter();
  const cualquiera = requireRole(db, 'OPERADOR', 'SUPERVISOR', 'ADMINISTRADOR');
  const analisis = requireRole(db, 'SUPERVISOR', 'ADMINISTRADOR');

  // CU-02: resultados recientes (operador: solo ultimas 24 horas).
  r.get('/inspecciones/recientes', cualquiera, async (_req, res) => {
    const desde = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const items = await db.all(`${BASE_SELECT} WHERE i.fecha_inicio >= ? ORDER BY i.fecha_inicio DESC LIMIT 200`, desde);
    // Para el operador se muestra la tolerancia junto a la medicion (apoya la decision sobre el batch).
    const conTol = await Promise.all(items.map(async (it: any) => {
      const t = it.receta
        ? await db.get<{ valor_min: number; valor_max: number }>(
            "SELECT p.valor_min, p.valor_max FROM parametro_receta p JOIN receta r ON r.id_receta=p.id_receta WHERE r.codigo=? AND p.nombre='TOLERANCIA_ANGULAR'",
            it.receta,
          )
        : undefined;
      return { ...it, tol_min: t?.valor_min ?? null, tol_max: t?.valor_max ?? null };
    }));
    res.json({ ultima: conTol[0] ?? null, items: conTol, generado: nowIso() });
  });

  // CU-03: historico con filtros.
  r.get('/inspecciones', analisis, async (req, res) => {
    const p = filtroSchema.safeParse(req.query);
    if (!p.success) return res.status(422).json({ error: p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    const f = p.data;
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (f.desde) { where.push('i.fecha_inicio >= ?'); args.push(f.desde); }
    if (f.hasta) { where.push('i.fecha_inicio <= ?'); args.push(f.hasta); }
    if (f.lote) { where.push('l.codigo = ?'); args.push(f.lote); }
    if (f.receta) { where.push('r.codigo = ?'); args.push(f.receta); }
    if (f.estado) { where.push('res.resultado = ?'); args.push(f.estado); }
    const W = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const total = (await db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM inspeccion i JOIN batch b ON b.id_batch=i.id_batch JOIN lote l ON l.id_lote=b.id_lote LEFT JOIN receta r ON r.id_receta=b.id_receta JOIN resultado res ON res.id_inspeccion=i.id_inspeccion${W}`,
      ...args,
    ))!.n;
    const items = await db.all(`${BASE_SELECT}${W} ORDER BY i.fecha_inicio DESC, i.id_inspeccion DESC LIMIT ? OFFSET ?`, ...args, f.pageSize, (f.page - 1) * f.pageSize);
    res.json({ total, page: f.page, pageSize: f.pageSize, items });
  });

  // CU-04: trazabilidad completa de una inspeccion.
  r.get('/inspecciones/:id', analisis, async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(422).json({ error: 'Identificador inválido' });
    const i = await db.get<any>(
      `SELECT i.id_inspeccion AS id, i.id_externo, i.fecha_inicio AS fecha, i.id_batch,
              res.resultado AS estado, res.motivo, m.medicion_angular AS angulo, m.unidad,
              f.nombre AS fuente, i.operador_origen, i.carpeta_origen, b.codigo AS batch, b.cantidad_palanquillas, b.estado AS batch_estado,
              l.codigo AS lote, l.descripcion AS lote_desc,
              r.id_receta, r.codigo AS receta, r.descripcion AS receta_desc, r.espesor, r.unidad_espesor, r.version AS receta_version
       FROM inspeccion i
       JOIN batch b ON b.id_batch=i.id_batch
       JOIN lote l ON l.id_lote=b.id_lote
       LEFT JOIN receta r ON r.id_receta=b.id_receta
       JOIN resultado res ON res.id_inspeccion=i.id_inspeccion
       LEFT JOIN medicion m ON m.id_medicion=(SELECT MIN(id_medicion) FROM medicion WHERE id_inspeccion=i.id_inspeccion)
       LEFT JOIN fuente_captura f ON f.id_fuente=i.id_fuente
       WHERE i.id_inspeccion=?`,
      id,
    );
    if (!i) return res.status(404).json({ error: 'Inspección no encontrada' });
    const parametros = i.id_receta
      ? await db.all('SELECT nombre, valor_min, valor_max, unidad FROM parametro_receta WHERE id_receta=? ORDER BY nombre', i.id_receta)
      : [];
    const tolerancia = (parametros as any[]).find((p) => p.nombre === 'TOLERANCIA_ANGULAR') ?? null;
    const observaciones = await db.all(
      `SELECT o.id_observacion AS id, o.texto, o.fecha_hora AS fecha, u.nombre || ' ' || u.apellido AS autor
       FROM observacion o JOIN usuario u ON u.id_usuario=o.id_usuario WHERE o.id_inspeccion=? ORDER BY o.fecha_hora DESC, o.id_observacion DESC`,
      id,
    );
    const imagenes = await db.all('SELECT nombre, ruta, numero_frame, fps FROM imagen WHERE id_inspeccion=?', id);
    res.json({ ...i, parametros, tolerancia, observaciones, imagenes });
  });

  // CU-10: observaciones (supervisor y administrador).
  r.post('/inspecciones/:id/observaciones', analisis, async (req, res) => {
    const id = Number(req.params.id);
    const p = obsSchema.safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: p.error.issues.map((i) => i.message).join('; ') });
    if (!Number.isInteger(id) || !await db.get('SELECT 1 FROM inspeccion WHERE id_inspeccion=?', id)) {
      return res.status(404).json({ error: 'Inspección no encontrada' });
    }
    const o = await db.run('INSERT INTO observacion (id_inspeccion, id_usuario, texto, fecha_hora) VALUES (?,?,?,?)', id, req.user!.id, p.data.texto, nowIso());
    await audit(db, { id_usuario: req.user!.id, accion: 'OBSERVACION_CREADA', tabla: 'observacion', id_registro: o.id, detalle: { inspeccion: id }, origen: req.ip });
    res.status(201).json({ id: o.id });
  });

  return r;
}
