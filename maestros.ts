import { asyncRouter } from '../asyncRouter.js';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { audit, nowIso, requireRole } from '../security.js';

const num = z.number().finite();
const parametroSchema = z
  .object({
    nombre: z.string().trim().min(1).max(60),
    valor_min: num.nullable().optional(),
    valor_max: num.nullable().optional(),
    unidad: z.string().trim().max(20).nullable().optional(),
  })
  .refine((p) => p.valor_min == null || p.valor_max == null || p.valor_min <= p.valor_max, {
    message: 'En un parámetro el valor mínimo no puede superar al máximo',
  });

const recetaSchema = z
  .object({
    codigo: z.string().trim().min(1).max(30),
    descripcion: z.string().trim().min(1).max(200),
    id_producto: z.number().int().positive(),
    id_materialidad: z.number().int().positive(),
    espesor: z.number().positive('El espesor debe ser mayor que 0'),
    unidad_espesor: z.string().trim().min(1).max(10).default('mm'),
    tolerancia_min: z.number().gte(0).lt(360),
    tolerancia_max: z.number().gte(0).lt(360),
    parametros: z.array(parametroSchema).max(30).default([]),
  })
  .refine((r) => r.tolerancia_min < r.tolerancia_max, {
    message: 'El ángulo mínimo debe ser menor que el máximo',
    path: ['tolerancia_min'],
  });

const loteSchema = z.object({ codigo: z.string().trim().min(1).max(30), descripcion: z.string().trim().max(200).optional() });

const batchSchema = z
  .object({
    codigo: z.string().trim().min(1).max(30),
    id_lote: z.number().int().positive(),
    id_receta: z.number().int().positive().nullable(),
    cantidad_palanquillas: z.number().int().positive('La cantidad debe ser mayor que 0'),
    estado: z.enum(['PLANIFICADO', 'EN_PROCESO', 'FINALIZADO', 'CANCELADO']).default('EN_PROCESO'),
    fecha_inicio: z.string().datetime({ offset: true }).optional(),
    fecha_fin: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .refine((b) => !b.fecha_fin || !b.fecha_inicio || b.fecha_fin >= b.fecha_inicio, {
    message: 'La fecha de fin no puede ser anterior a la de inicio',
    path: ['fecha_fin'],
  });

const errMsg = (e: z.ZodError) => e.issues.map((i) => i.message).join('; ');
const esUnico = (e: unknown) => /UNIQUE constraint failed/i.test(String((e as Error)?.message));
const esFk = (e: unknown) => /FOREIGN KEY constraint failed/i.test(String((e as Error)?.message));

export function maestrosRouter(db: Db, _cfg: Config) {
  const r = asyncRouter();
  const lectura = requireRole(db, 'SUPERVISOR', 'ADMINISTRADOR'); // supervisor: solo lectura
  const admin = requireRole(db, 'ADMINISTRADOR');

  r.get('/catalogos', lectura, async (_req, res) => {
    res.json({
      productos: await db.all('SELECT id_producto, codigo, nombre FROM producto WHERE activo=1 ORDER BY codigo'),
      materialidades: await db.all('SELECT id_materialidad, codigo, nombre FROM materialidad WHERE activo=1 ORDER BY codigo'),
    });
  });

  /* ---------------- Recetas (CU-06) ---------------- */
  const recetaCompleta = async (id: number) => {
    const rc = await db.get<any>(
      `SELECT r.id_receta, r.codigo, r.descripcion, r.espesor, r.unidad_espesor, r.version, r.activa,
              r.id_producto, r.id_materialidad, p.nombre AS producto, m.nombre AS materialidad
       FROM receta r JOIN producto p ON p.id_producto=r.id_producto JOIN materialidad m ON m.id_materialidad=r.id_materialidad
       WHERE r.id_receta=?`,
      id,
    );
    if (!rc) return null;
    const params = await db.all<any>('SELECT nombre, valor_min, valor_max, unidad FROM parametro_receta WHERE id_receta=? ORDER BY nombre', id);
    const tol = params.find((p) => p.nombre === 'TOLERANCIA_ANGULAR');
    return {
      ...rc,
      activa: !!rc.activa,
      tolerancia_min: tol?.valor_min ?? null,
      tolerancia_max: tol?.valor_max ?? null,
      parametros: params.filter((p) => p.nombre !== 'TOLERANCIA_ANGULAR'),
    };
  };

  const guardarParametros = async (id: number, d: z.infer<typeof recetaSchema>) => {
    await db.run('DELETE FROM parametro_receta WHERE id_receta=?', id);
    await db.run(
      'INSERT INTO parametro_receta (id_receta, nombre, valor_min, valor_max, unidad) VALUES (?,?,?,?,?)',
      id, 'TOLERANCIA_ANGULAR', d.tolerancia_min, d.tolerancia_max, '°',
    );
    for (const p of d.parametros) {
      if (p.nombre.toUpperCase() === 'TOLERANCIA_ANGULAR') continue;
      await db.run('INSERT INTO parametro_receta (id_receta, nombre, valor_min, valor_max, unidad) VALUES (?,?,?,?,?)', id, p.nombre, p.valor_min ?? null, p.valor_max ?? null, p.unidad ?? null);
    }
  };

  r.get('/recetas', lectura, async (_req, res) => {
    const ids = await db.all<{ id_receta: number }>('SELECT id_receta FROM receta ORDER BY codigo');
    res.json(await Promise.all(ids.map((x) => recetaCompleta(x.id_receta))));
  });

  r.post('/recetas', admin, async (req, res) => {
    const p = recetaSchema.safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: errMsg(p.error) });
    const d = p.data;
    try {
      const id = await db.tx(async () => {
        const ins = await db.run(
          'INSERT INTO receta (id_producto, id_materialidad, codigo, espesor, unidad_espesor, descripcion, version, activa, fecha_creacion) VALUES (?,?,?,?,?,?,1,1,?)',
          d.id_producto, d.id_materialidad, d.codigo, d.espesor, d.unidad_espesor, d.descripcion, nowIso(),
        );
        await guardarParametros(ins.id, d);
        return ins.id;
      });
      await audit(db, { id_usuario: req.user!.id, accion: 'RECETA_CREADA', tabla: 'receta', id_registro: id, detalle: { codigo: d.codigo }, origen: req.ip });
      res.status(201).json(await recetaCompleta(id));
    } catch (e) {
      if (esUnico(e)) return res.status(409).json({ error: `Ya existe una receta con el código "${d.codigo}"` });
      if (esFk(e)) return res.status(422).json({ error: 'Producto o materialidad inexistente' });
      throw e;
    }
  });

  r.put('/recetas/:id', admin, async (req, res) => {
    const id = Number(req.params.id);
    const p = recetaSchema.safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: errMsg(p.error) });
    if (!await db.get('SELECT 1 FROM receta WHERE id_receta=?', id)) return res.status(404).json({ error: 'Receta no encontrada' });
    const d = p.data;
    try {
      await db.tx(async () => {
        await db.run(
          'UPDATE receta SET id_producto=?, id_materialidad=?, codigo=?, espesor=?, unidad_espesor=?, descripcion=?, version=version+1 WHERE id_receta=?',
          d.id_producto, d.id_materialidad, d.codigo, d.espesor, d.unidad_espesor, d.descripcion, id,
        );
        await guardarParametros(id, d);
      });
    } catch (e) {
      if (esUnico(e)) return res.status(409).json({ error: `Ya existe una receta con el código "${d.codigo}"` });
      if (esFk(e)) return res.status(422).json({ error: 'Producto o materialidad inexistente' });
      throw e;
    }
    await audit(db, { id_usuario: req.user!.id, accion: 'RECETA_MODIFICADA', tabla: 'receta', id_registro: id, detalle: { codigo: d.codigo, tol: [d.tolerancia_min, d.tolerancia_max] }, origen: req.ip });
    res.json(await recetaCompleta(id));
  });

  // Baja logica: la trazabilidad historica no se rompe (RNF 05). Una receta con batches no se borra.
  r.patch('/recetas/:id/activa', admin, async (req, res) => {
    const id = Number(req.params.id);
    const p = z.object({ activa: z.boolean() }).safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: 'Falta el campo activa' });
    const ch = await db.run('UPDATE receta SET activa=? WHERE id_receta=?', p.data.activa ? 1 : 0, id);
    if (!ch.changes) return res.status(404).json({ error: 'Receta no encontrada' });
    await audit(db, { id_usuario: req.user!.id, accion: p.data.activa ? 'RECETA_ACTIVADA' : 'RECETA_DADA_DE_BAJA', tabla: 'receta', id_registro: id, origen: req.ip });
    res.json(await recetaCompleta(id));
  });

  r.delete('/recetas/:id', admin, async (req, res) => {
    const id = Number(req.params.id);
    try {
      await db.tx(async () => {
        await db.run('DELETE FROM parametro_receta WHERE id_receta=?', id);
        const d = await db.run('DELETE FROM receta WHERE id_receta=?', id);
        if (!d.changes) throw Object.assign(new Error('nf'), { nf: true });
      });
    } catch (e: any) {
      if (e.nf) return res.status(404).json({ error: 'Receta no encontrada' });
      if (esFk(e)) return res.status(409).json({ error: 'La receta tiene batches asociados; désela de baja en vez de borrarla' });
      throw e;
    }
    await audit(db, { id_usuario: req.user!.id, accion: 'RECETA_ELIMINADA', tabla: 'receta', id_registro: id, origen: req.ip });
    res.json({ ok: true });
  });

  /* ---------------- Lotes y batches (CU-07) ---------------- */
  r.get('/lotes', lectura, async (_req, res) => {
    res.json(
      await db.all(
        `SELECT l.id_lote, l.codigo, l.descripcion, l.fecha_creacion,
                (SELECT COUNT(*) FROM batch b WHERE b.id_lote=l.id_lote) AS batches
         FROM lote l ORDER BY l.codigo`,
      ),
    );
  });

  r.post('/lotes', admin, async (req, res) => {
    const p = loteSchema.safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: errMsg(p.error) });
    try {
      const ins = await db.run('INSERT INTO lote (codigo, descripcion, fecha_creacion) VALUES (?,?,?)', p.data.codigo, p.data.descripcion ?? null, nowIso());
      await audit(db, { id_usuario: req.user!.id, accion: 'LOTE_CREADO', tabla: 'lote', id_registro: ins.id, detalle: { codigo: p.data.codigo }, origen: req.ip });
      res.status(201).json({ id_lote: ins.id });
    } catch (e) {
      if (esUnico(e)) return res.status(409).json({ error: `Ya existe un lote con el código "${p.data.codigo}"` });
      throw e;
    }
  });

  r.put('/lotes/:id', admin, async (req, res) => {
    const p = loteSchema.safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: errMsg(p.error) });
    try {
      const ch = await db.run('UPDATE lote SET codigo=?, descripcion=? WHERE id_lote=?', p.data.codigo, p.data.descripcion ?? null, Number(req.params.id));
      if (!ch.changes) return res.status(404).json({ error: 'Lote no encontrado' });
      await audit(db, { id_usuario: req.user!.id, accion: 'LOTE_MODIFICADO', tabla: 'lote', id_registro: req.params.id, origen: req.ip });
      res.json({ ok: true });
    } catch (e) {
      if (esUnico(e)) return res.status(409).json({ error: `Ya existe un lote con el código "${p.data.codigo}"` });
      throw e;
    }
  });

  r.get('/batches', lectura, async (_req, res) => {
    res.json(
      await db.all(
        `SELECT b.id_batch, b.codigo, b.estado, b.cantidad_palanquillas, b.fecha_inicio, b.fecha_fin,
                b.id_lote, l.codigo AS lote, b.id_receta, r.codigo AS receta,
                (SELECT COUNT(*) FROM inspeccion i WHERE i.id_batch=b.id_batch) AS inspecciones,
                (SELECT a.id_operador FROM asignacion_batch a WHERE a.id_batch=b.id_batch AND a.vigente=1) AS id_operador,
                (SELECT u.nombre || ' ' || u.apellido FROM asignacion_batch a JOIN usuario u ON u.id_usuario=a.id_operador WHERE a.id_batch=b.id_batch AND a.vigente=1) AS operador
         FROM batch b JOIN lote l ON l.id_lote=b.id_lote LEFT JOIN receta r ON r.id_receta=b.id_receta
         ORDER BY b.codigo`,
      ),
    );
  });

  r.post('/batches', admin, async (req, res) => {
    const p = batchSchema.safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: errMsg(p.error) });
    const d = p.data;
    try {
      const ins = await db.run(
        'INSERT INTO batch (id_lote, id_receta, codigo, fecha_inicio, fecha_fin, cantidad_palanquillas, estado) VALUES (?,?,?,?,?,?,?)',
        d.id_lote, d.id_receta, d.codigo, d.fecha_inicio ?? nowIso(), d.fecha_fin ?? null, d.cantidad_palanquillas, d.estado,
      );
      await audit(db, { id_usuario: req.user!.id, accion: 'BATCH_CREADO', tabla: 'batch', id_registro: ins.id, detalle: { codigo: d.codigo }, origen: req.ip });
      res.status(201).json({ id_batch: ins.id });
    } catch (e) {
      if (esUnico(e)) return res.status(409).json({ error: `Ya existe un batch con el código "${d.codigo}"` });
      if (esFk(e)) return res.status(422).json({ error: 'Lote o receta inexistente' });
      throw e;
    }
  });

  r.put('/batches/:id', admin, async (req, res) => {
    const p = batchSchema.safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: errMsg(p.error) });
    const d = p.data;
    const id = Number(req.params.id);
    const actual = await db.get<any>('SELECT fecha_inicio FROM batch WHERE id_batch=?', id);
    if (!actual) return res.status(404).json({ error: 'Batch no encontrado' });
    try {
      await db.run(
        'UPDATE batch SET id_lote=?, id_receta=?, codigo=?, fecha_inicio=?, fecha_fin=?, cantidad_palanquillas=?, estado=? WHERE id_batch=?',
        d.id_lote, d.id_receta, d.codigo, d.fecha_inicio ?? actual.fecha_inicio, d.fecha_fin ?? null, d.cantidad_palanquillas, d.estado, id,
      );
    } catch (e) {
      if (esUnico(e)) return res.status(409).json({ error: `Ya existe un batch con el código "${d.codigo}"` });
      if (esFk(e)) return res.status(422).json({ error: 'Lote o receta inexistente' });
      throw e;
    }
    await audit(db, { id_usuario: req.user!.id, accion: 'BATCH_MODIFICADO', tabla: 'batch', id_registro: id, detalle: { estado: d.estado, receta: d.id_receta }, origen: req.ip });
    res.json({ ok: true });
  });

  return r;
}
