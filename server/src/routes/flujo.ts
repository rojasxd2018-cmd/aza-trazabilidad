import type { Request, Response } from 'express';
import { z } from 'zod';
import { asyncRouter } from '../asyncRouter.js';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { DESTINOS, TIPOS_MANUALES, asegurarFlujo, derivar, grados, leerFlujo, registrarAviso, type FlujoFila } from '../flujo.js';
import { audit, nowIso, requireRole, type AuthUser, type Rol } from '../security.js';

const ordenSchema = z
  .object({
    id_receta: z.number().int().positive(),
    batch: z.string().trim().min(1, 'Indique el código del batch').max(40),
    lote: z.string().trim().min(1, 'Indique el código del lote').max(40),
    cantidad: z.number().int().min(1, 'La cantidad debe ser al menos 1').max(100000),
    id_operador: z.number().int().positive().nullable().optional(),
  })
  .strict();
const recalibrarSchema = z
  .object({
    angulo: z.number().finite().gte(0).lt(360),
    detalle: z.string().trim().min(3, 'Describa el ajuste mecánico realizado').max(300),
  })
  .strict();
const comentarioSchema = z.object({ comentario: z.string().trim().max(300).optional() }).strict();
const reabrirSchema = z.object({ motivo: z.string().trim().min(5, 'Indique el motivo de la reapertura').max(300) }).strict();
const avisoSchema = z
  .object({
    destino: z.enum(DESTINOS),
    tipo: z.enum(TIPOS_MANUALES),
    mensaje: z.string().trim().min(1, 'Escriba el aviso para el flujo').max(500),
  })
  .strict();

const ETIQUETA: Record<Rol, string> = { ADMINISTRADOR: 'ADMINISTRADOR', SUPERVISOR: 'SUPERVISOR', OPERADOR: 'OPERADOR' };
const errMsg = (e: z.ZodError) => e.issues.map((i) => i.message).join('; ');
const esUnico = (e: unknown) => /UNIQUE constraint failed/i.test(String((e as Error)?.message));

interface BatchFila {
  id_batch: number;
  codigo: string;
  estado: string;
  cantidad_palanquillas: number;
  fecha_inicio: string;
  fecha_fin: string | null;
  lote: string;
  id_receta: number | null;
  receta: string | null;
  receta_version: number | null;
  producto: string | null;
  materialidad: string | null;
  espesor: number | null;
  unidad_espesor: string | null;
  tol_min: number | null;
  tol_max: number | null;
  id_operador: number | null;
  operador: string | null;
}

export function flujoRouter(db: Db, _cfg: Config) {
  const r = asyncRouter();
  const cualquiera = requireRole(db, 'OPERADOR', 'SUPERVISOR', 'ADMINISTRADOR');
  const soloAdmin = requireRole(db, 'ADMINISTRADOR');
  const soloOperador = requireRole(db, 'OPERADOR');
  const soloSupervisor = requireRole(db, 'SUPERVISOR');

  const cargarBatch = (codigo: string) =>
    db.get<BatchFila>(
      `SELECT b.id_batch, b.codigo, b.estado, b.cantidad_palanquillas, b.fecha_inicio, b.fecha_fin, l.codigo AS lote,
              b.id_receta, rc.codigo AS receta, rc.version AS receta_version, p.nombre AS producto, m.nombre AS materialidad,
              rc.espesor, rc.unidad_espesor,
              (SELECT pr.valor_min FROM parametro_receta pr WHERE pr.id_receta=b.id_receta AND pr.nombre='TOLERANCIA_ANGULAR') AS tol_min,
              (SELECT pr.valor_max FROM parametro_receta pr WHERE pr.id_receta=b.id_receta AND pr.nombre='TOLERANCIA_ANGULAR') AS tol_max,
              (SELECT a.id_operador FROM asignacion_batch a WHERE a.id_batch=b.id_batch AND a.vigente=1) AS id_operador,
              (SELECT u.nombre || ' ' || u.apellido FROM asignacion_batch a JOIN usuario u ON u.id_usuario=a.id_operador WHERE a.id_batch=b.id_batch AND a.vigente=1) AS operador
       FROM batch b JOIN lote l ON l.id_lote=b.id_lote
       LEFT JOIN receta rc ON rc.id_receta=b.id_receta
       LEFT JOIN producto p ON p.id_producto=rc.id_producto
       LEFT JOIN materialidad m ON m.id_materialidad=rc.id_materialidad
       WHERE b.codigo=?`,
      codigo,
    );

  /**
   * Un operador solo ve y opera los batches asignados a él o sin operador asignado (el supervisor los
   * asigna en «Lotes y batches»). Supervisor y administrador ven todos.
   */
  const puedeVer = (u: AuthUser, b: { id_operador: number | null }) => u.rol !== 'OPERADOR' || b.id_operador == null || b.id_operador === u.id;

  /** Resuelve el batch de la ruta y aplica visibilidad; responde 404/403/409 y devuelve null si no se puede seguir. */
  const resolver = async (req: Request, res: Response, accion = true) => {
    const b = await cargarBatch(String(req.params.codigo));
    if (!b) { res.status(404).json({ error: 'Batch no encontrado' }); return null; }
    if (!puedeVer(req.user!, b)) {
      if (!accion) { res.status(404).json({ error: 'Batch no encontrado' }); return null; }
      await audit(db, { id_usuario: req.user!.id, accion: 'ACCESO_DENEGADO', detalle: { ruta: `${req.method} ${req.originalUrl.split('?')[0]}`, motivo: 'batch asignado a otro operador' }, origen: req.ip });
      res.status(403).json({ error: 'El batch está asignado a otro operador' });
      return null;
    }
    if (accion && b.estado === 'CANCELADO') { res.status(409).json({ error: 'El batch está cancelado' }); return null; }
    return b;
  };

  const permisosDe = (rol: Rol, b: BatchFila, f: FlujoFila) => {
    const viva = b.estado !== 'CANCELADO';
    return {
      liberar: viva && rol === 'ADMINISTRADOR' && b.estado === 'PLANIFICADO',
      recalibrar: viva && rol === 'OPERADOR' && f.etapa === 3,
      aprobar_calidad: viva && rol === 'SUPERVISOR' && f.etapa === 4,
      cerrar: viva && rol === 'SUPERVISOR' && f.etapa === 5 && f.estado === 'CALIDAD_APROBADA',
      reabrir: viva && rol === 'ADMINISTRADOR' && f.estado === 'CERRADO',
    };
  };

  /* ---------------- Lectura ---------------- */

  // Selector de batch de la parte superior.
  r.get('/flujo/batches', cualquiera, async (req, res) => {
    const filas = await db.all<{ codigo: string; estado: string; lote: string; receta: string | null; id_batch: number; etapa: number | null; estado_flujo: string | null; id_operador: number | null }>(
      `SELECT b.id_batch, b.codigo, b.estado, l.codigo AS lote, rc.codigo AS receta, f.etapa, f.estado AS estado_flujo,
              (SELECT a.id_operador FROM asignacion_batch a WHERE a.id_batch=b.id_batch AND a.vigente=1) AS id_operador
       FROM batch b JOIN lote l ON l.id_lote=b.id_lote
       LEFT JOIN receta rc ON rc.id_receta=b.id_receta
       LEFT JOIN flujo_batch f ON f.id_batch=b.id_batch
       WHERE b.estado <> 'CANCELADO'
       ORDER BY b.id_batch DESC LIMIT 100`,
    );
    res.json(
      filas
        .filter((b) => puedeVer(req.user!, b))
        .map((b) => {
          const d = derivar(b.estado);
          return { codigo: b.codigo, lote: b.lote, receta: b.receta, estado: b.estado, etapa: b.etapa ?? d.etapa, estado_flujo: b.estado_flujo ?? d.estado };
        }),
    );
  });

  // Estado completo del flujo de un batch; la vista lo consulta cada pocos segundos.
  r.get('/flujo/batches/:codigo', cualquiera, async (req, res) => {
    const b = await resolver(req, res, false);
    if (!b) return;
    const f = await leerFlujo(db, b);
    const cuentas = (await db.get<{ total: number; aprobadas: number; rechazadas: number }>(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN res.resultado='APROBADO' THEN 1 ELSE 0 END),0) AS aprobadas,
              COALESCE(SUM(CASE WHEN res.resultado='RECHAZADO' THEN 1 ELSE 0 END),0) AS rechazadas
       FROM inspeccion i LEFT JOIN resultado res ON res.id_inspeccion=i.id_inspeccion WHERE i.id_batch=?`,
      b.id_batch,
    ))!;
    const detenciones = (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM flujo_aviso WHERE id_batch=? AND origen='ESTACION_OPTICA'", b.id_batch))!.n;
    const ultima = await db.get<{ angulo: number; fecha: string; resultado: string }>(
      `SELECT m.medicion_angular AS angulo, m.fecha_hora AS fecha, res.resultado
       FROM inspeccion i JOIN medicion m ON m.id_inspeccion=i.id_inspeccion JOIN resultado res ON res.id_inspeccion=i.id_inspeccion
       WHERE i.id_batch=? ORDER BY i.fecha_inicio DESC, i.id_inspeccion DESC LIMIT 1`,
      b.id_batch,
    );
    // Si el operador recalibró después de la última medición, el dial muestra el ángulo calibrado.
    const recalibrada = f.ajuste_angulo != null && f.ajuste_fecha != null && (!ultima || f.ajuste_fecha >= ultima.fecha);
    const lectura = recalibrada
      ? { angulo: f.ajuste_angulo, fecha: f.ajuste_fecha, resultado: 'APROBADO', origen: 'RECALIBRACION' }
      : ultima ? { ...ultima, origen: 'MEDICION' } : null;
    const avisos = await db.all(
      `SELECT a.id_aviso AS id, a.origen, a.destino, a.tipo, a.mensaje, a.fecha_hora, u.nombre || ' ' || u.apellido AS usuario
       FROM flujo_aviso a LEFT JOIN usuario u ON u.id_usuario=a.id_usuario
       WHERE a.id_batch=? ORDER BY a.id_aviso DESC LIMIT 40`,
      b.id_batch,
    );
    res.json({
      generado: nowIso(),
      batch: { codigo: b.codigo, lote: b.lote, estado: b.estado, cantidad: b.cantidad_palanquillas, fecha_inicio: b.fecha_inicio, fecha_fin: b.fecha_fin, operador: b.operador },
      receta: b.receta
        ? { codigo: b.receta, version: b.receta_version, producto: b.producto, materialidad: b.materialidad, espesor: b.espesor, unidad_espesor: b.unidad_espesor, tol_min: b.tol_min, tol_max: b.tol_max }
        : null,
      flujo: {
        etapa: f.etapa,
        estado: f.estado,
        motivo_detencion: f.motivo_detencion,
        ajuste: f.ajuste_angulo != null ? { angulo: f.ajuste_angulo, detalle: f.ajuste_detalle, fecha: f.ajuste_fecha } : null,
      },
      contadores: { total: Number(cuentas.total), aprobadas: Number(cuentas.aprobadas), rechazadas: Number(cuentas.rechazadas), detenciones: Number(detenciones) },
      lectura,
      avisos,
      // La vista muestra solo las acciones permitidas; el servidor las vuelve a validar en cada POST.
      permisos: permisosDe(req.user!.rol, b, f),
    });
  });

  /* ---------------- Etapa 1 · ADMINISTRADOR ---------------- */

  // Emite una orden nueva (lote + batch con receta) y la libera a la línea: queda en etapa 2.
  r.post('/flujo/ordenes', soloAdmin, async (req, res) => {
    const p = ordenSchema.safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: errMsg(p.error) });
    const d = p.data;
    const receta = await db.get<{ id_receta: number; codigo: string; activa: number; tol_min: number | null; tol_max: number | null }>(
      `SELECT rc.id_receta, rc.codigo, rc.activa,
              (SELECT pr.valor_min FROM parametro_receta pr WHERE pr.id_receta=rc.id_receta AND pr.nombre='TOLERANCIA_ANGULAR') AS tol_min,
              (SELECT pr.valor_max FROM parametro_receta pr WHERE pr.id_receta=rc.id_receta AND pr.nombre='TOLERANCIA_ANGULAR') AS tol_max
       FROM receta rc WHERE rc.id_receta=?`,
      d.id_receta,
    );
    if (!receta) return res.status(422).json({ error: 'La receta indicada no existe' });
    if (!receta.activa) return res.status(422).json({ error: `La receta ${receta.codigo} no está vigente` });
    if (receta.tol_min == null) return res.status(422).json({ error: `La receta ${receta.codigo} no define tolerancia angular` });
    if (d.id_operador != null) {
      const op = await db.get("SELECT u.id_usuario FROM usuario u JOIN rol ro ON ro.id_rol=u.id_rol WHERE u.id_usuario=? AND ro.nombre='OPERADOR' AND u.activo=1", d.id_operador);
      if (!op) return res.status(422).json({ error: 'El usuario indicado no es un operador activo' });
    }
    try {
      const idBatch = await db.tx(async () => {
        const ahora = nowIso();
        let lote = await db.get<{ id_lote: number }>('SELECT id_lote FROM lote WHERE codigo=?', d.lote);
        if (!lote) lote = { id_lote: (await db.run('INSERT INTO lote (codigo, descripcion, fecha_creacion) VALUES (?,?,?)', d.lote, null, ahora)).id };
        const b = await db.run(
          "INSERT INTO batch (id_lote, id_receta, codigo, fecha_inicio, cantidad_palanquillas, estado) VALUES (?,?,?,?,?,'EN_PROCESO')",
          lote.id_lote, d.id_receta, d.batch, ahora, d.cantidad,
        );
        await db.run("INSERT INTO flujo_batch (id_batch, etapa, estado, actualizado) VALUES (?,2,'EN_PROCESO',?)", b.id, ahora);
        if (d.id_operador != null) {
          await db.run('INSERT INTO asignacion_batch (id_batch, id_operador, id_asignador, fecha_hora, vigente) VALUES (?,?,?,?,1)', b.id, d.id_operador, req.user!.id, ahora);
        }
        await registrarAviso(db, {
          id_batch: b.id, id_usuario: req.user!.id, origen: ETIQUETA[req.user!.rol], destino: 'SUPERVISOR / OPERADOR', tipo: 'Orden',
          mensaje: `Orden liberada: lote ${d.lote}, batch ${d.batch}, ${d.cantidad} palanquillas, receta ${receta.codigo}, tolerancia ${grados(receta.tol_min!)}°–${grados(receta.tol_max!)}°.`,
        });
        return b.id;
      });
      await audit(db, { id_usuario: req.user!.id, accion: 'ORDEN_LIBERADA', tabla: 'batch', id_registro: idBatch, detalle: { batch: d.batch, lote: d.lote, receta: receta.codigo, cantidad: d.cantidad }, origen: req.ip });
      res.status(201).json({ ok: true, batch: d.batch });
    } catch (e) {
      if (esUnico(e)) return res.status(409).json({ error: `Ya existe un batch con el código "${d.batch}"` });
      throw e;
    }
  });

  // Libera a la línea un batch ya creado en «Lotes y batches» con estado PLANIFICADO.
  r.post('/flujo/batches/:codigo/liberar', soloAdmin, async (req, res) => {
    const b = await resolver(req, res);
    if (!b) return;
    if (b.estado !== 'PLANIFICADO') return res.status(409).json({ error: 'Solo se puede liberar un batch planificado' });
    if (b.id_receta == null || b.tol_min == null) return res.status(422).json({ error: 'El batch necesita una receta con tolerancia angular para liberarse' });
    const ok = await db.tx(async () => {
      await asegurarFlujo(db, b);
      const ahora = nowIso();
      const f = await db.run("UPDATE flujo_batch SET etapa=2, estado='EN_PROCESO', actualizado=? WHERE id_batch=? AND etapa=1", ahora, b.id_batch);
      if (f.changes !== 1) return false;
      await db.run("UPDATE batch SET estado='EN_PROCESO', fecha_inicio=? WHERE id_batch=?", ahora, b.id_batch);
      await registrarAviso(db, {
        id_batch: b.id_batch, id_usuario: req.user!.id, origen: ETIQUETA[req.user!.rol], destino: 'SUPERVISOR / OPERADOR', tipo: 'Orden',
        mensaje: `Orden liberada: lote ${b.lote}, batch ${b.codigo}, ${b.cantidad_palanquillas} palanquillas, receta ${b.receta}.`,
      });
      return true;
    });
    if (!ok) return res.status(409).json({ error: 'El batch ya no está en la etapa 1' });
    await audit(db, { id_usuario: req.user!.id, accion: 'ORDEN_LIBERADA', tabla: 'batch', id_registro: b.id_batch, detalle: { batch: b.codigo }, origen: req.ip });
    res.json({ ok: true });
  });

  /* ---------------- Etapa 3 · OPERADOR ---------------- */

  r.post('/flujo/batches/:codigo/recalibrar', soloOperador, async (req, res) => {
    const p = recalibrarSchema.safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: errMsg(p.error) });
    const b = await resolver(req, res);
    if (!b) return;
    if (b.tol_min == null || b.tol_max == null) return res.status(422).json({ error: 'El batch no tiene tolerancia angular definida en su receta' });
    const { angulo, detalle } = p.data;
    if (angulo < b.tol_min || angulo > b.tol_max) {
      return res.status(422).json({ error: `El ángulo calibrado (${grados(angulo)}°) debe estar dentro de la tolerancia ${grados(b.tol_min)}°–${grados(b.tol_max)}°.` });
    }
    const ok = await db.tx(async () => {
      await asegurarFlujo(db, b);
      const ahora = nowIso();
      const f = await db.run(
        "UPDATE flujo_batch SET etapa=4, estado='CALIDAD_PENDIENTE', motivo_detencion=NULL, ajuste_angulo=?, ajuste_detalle=?, ajuste_fecha=?, ajuste_id_usuario=?, actualizado=? WHERE id_batch=? AND etapa=3",
        angulo, detalle, ahora, req.user!.id, ahora, b.id_batch,
      );
      if (f.changes !== 1) return false;
      await registrarAviso(db, {
        id_batch: b.id_batch, id_usuario: req.user!.id, origen: ETIQUETA[req.user!.rol], destino: 'SUPERVISOR', tipo: 'Confirmación',
        mensaje: `Recalibración confirmada a ${grados(angulo)}°. Ajuste: ${detalle}. Pasa a control de calidad.`,
      });
      return true;
    });
    if (!ok) return res.status(409).json({ error: 'El batch no está detenido por ángulo (etapa 3)' });
    await audit(db, { id_usuario: req.user!.id, accion: 'FLUJO_RECALIBRADO', tabla: 'batch', id_registro: b.id_batch, detalle: { batch: b.codigo, angulo, detalle }, origen: req.ip });
    res.json({ ok: true });
  });

  /* ---------------- Etapas 4 y 5 · SUPERVISOR ---------------- */

  r.post('/flujo/batches/:codigo/calidad', soloSupervisor, async (req, res) => {
    const p = comentarioSchema.safeParse(req.body ?? {});
    if (!p.success) return res.status(422).json({ error: errMsg(p.error) });
    const b = await resolver(req, res);
    if (!b) return;
    const ok = await db.tx(async () => {
      await asegurarFlujo(db, b);
      const f = await db.run("UPDATE flujo_batch SET etapa=5, estado='CALIDAD_APROBADA', actualizado=? WHERE id_batch=? AND etapa=4", nowIso(), b.id_batch);
      if (f.changes !== 1) return false;
      await registrarAviso(db, {
        id_batch: b.id_batch, id_usuario: req.user!.id, origen: ETIQUETA[req.user!.rol], destino: 'OPERADOR / ADMINISTRADOR', tipo: 'Confirmación',
        mensaje: `Control de calidad aprobado.${p.data.comentario ? ' ' + p.data.comentario : ''}`,
      });
      return true;
    });
    if (!ok) return res.status(409).json({ error: 'El batch no está pendiente de control de calidad (etapa 4)' });
    await audit(db, { id_usuario: req.user!.id, accion: 'FLUJO_CALIDAD_APROBADA', tabla: 'batch', id_registro: b.id_batch, detalle: { batch: b.codigo, comentario: p.data.comentario }, origen: req.ip });
    res.json({ ok: true });
  });

  r.post('/flujo/batches/:codigo/cerrar', soloSupervisor, async (req, res) => {
    const p = comentarioSchema.safeParse(req.body ?? {});
    if (!p.success) return res.status(422).json({ error: errMsg(p.error) });
    const b = await resolver(req, res);
    if (!b) return;
    const ok = await db.tx(async () => {
      await asegurarFlujo(db, b);
      const ahora = nowIso();
      const f = await db.run("UPDATE flujo_batch SET estado='CERRADO', actualizado=? WHERE id_batch=? AND etapa=5 AND estado='CALIDAD_APROBADA'", ahora, b.id_batch);
      if (f.changes !== 1) return false;
      // batch.fecha_fin no puede ser anterior a fecha_inicio (restricción de la tabla).
      await db.run("UPDATE batch SET estado='FINALIZADO', fecha_fin=? WHERE id_batch=?", b.fecha_inicio > ahora ? b.fecha_inicio : ahora, b.id_batch);
      await registrarAviso(db, {
        id_batch: b.id_batch, id_usuario: req.user!.id, origen: ETIQUETA[req.user!.rol], destino: 'ADMINISTRADOR / OPERADOR', tipo: 'Cierre',
        mensaje: `Batch ${b.codigo} (lote ${b.lote}) cerrado y consolidado en la auditoría histórica.${p.data.comentario ? ' ' + p.data.comentario : ''}`,
      });
      return true;
    });
    if (!ok) return res.status(409).json({ error: 'El batch debe tener la calidad aprobada (etapa 5) para cerrarse' });
    await audit(db, { id_usuario: req.user!.id, accion: 'FLUJO_CERRADO', tabla: 'batch', id_registro: b.id_batch, detalle: { batch: b.codigo, comentario: p.data.comentario }, origen: req.ip });
    res.json({ ok: true });
  });

  /* ---------------- Etapa 5 · ADMINISTRADOR (reapertura extraordinaria) ---------------- */

  r.post('/flujo/batches/:codigo/reabrir', soloAdmin, async (req, res) => {
    const p = reabrirSchema.safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: errMsg(p.error) });
    const b = await resolver(req, res);
    if (!b) return;
    const ok = await db.tx(async () => {
      await asegurarFlujo(db, b);
      const f = await db.run("UPDATE flujo_batch SET etapa=4, estado='CALIDAD_PENDIENTE', actualizado=? WHERE id_batch=? AND estado='CERRADO'", nowIso(), b.id_batch);
      if (f.changes !== 1) return false;
      await db.run("UPDATE batch SET estado='EN_PROCESO', fecha_fin=NULL WHERE id_batch=?", b.id_batch);
      await registrarAviso(db, {
        id_batch: b.id_batch, id_usuario: req.user!.id, origen: ETIQUETA[req.user!.rol], destino: 'SUPERVISOR', tipo: 'Orden',
        mensaje: `Batch reabierto para revisión extraordinaria: ${p.data.motivo}`,
      });
      return true;
    });
    if (!ok) return res.status(409).json({ error: 'Solo se puede reabrir un batch cerrado' });
    await audit(db, { id_usuario: req.user!.id, accion: 'FLUJO_REABIERTO', tabla: 'batch', id_registro: b.id_batch, detalle: { batch: b.codigo, motivo: p.data.motivo }, origen: req.ip });
    res.json({ ok: true });
  });

  /* ---------------- Canal de avisos (los tres roles) ---------------- */

  r.post('/flujo/batches/:codigo/avisos', cualquiera, async (req, res) => {
    const p = avisoSchema.safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: errMsg(p.error) });
    const b = await resolver(req, res, false);
    if (!b) return;
    const id = await registrarAviso(db, {
      id_batch: b.id_batch, id_usuario: req.user!.id, origen: ETIQUETA[req.user!.rol], destino: p.data.destino.toUpperCase(), tipo: p.data.tipo, mensaje: p.data.mensaje,
    });
    res.status(201).json({ ok: true, id });
  });

  return r;
}
