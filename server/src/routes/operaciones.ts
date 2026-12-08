import { z } from 'zod';
import { asyncRouter } from '../asyncRouter.js';
import { cargarAjustes } from '../ajustes.js';
import { calcularAlertas, calcularRanking, desdeDe } from '../analitica.js';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { audit, nowIso, requireRole } from '../security.js';

const periodoSchema = z.object({ periodo: z.enum(['24h', '7d', '30d', 'todo']).default('7d') });
const asignarSchema = z.object({ id_operador: z.number().int().positive().nullable() });

/**
 * Operación diaria: asignación de operadores a batches, ranking de desempeño y alertas
 * (pedidos por el docente para la ES4). Supervisor y administrador gestionan; el operador
 * solo ve los trabajos que tiene asignados.
 */
export function operacionesRouter(db: Db, _cfg: Config) {
  const r = asyncRouter();
  const gestion = requireRole(db, 'SUPERVISOR', 'ADMINISTRADOR');
  const soloOperador = requireRole(db, 'OPERADOR');

  // Operadores activos que se pueden asignar a un batch.
  r.get('/operadores', gestion, async (_req, res) => {
    res.json(
      await db.all(
        `SELECT u.id_usuario AS id, u.nombre || ' ' || u.apellido AS nombre
         FROM usuario u JOIN rol r ON r.id_rol=u.id_rol
         WHERE r.nombre='OPERADOR' AND u.activo=1 ORDER BY u.nombre, u.apellido`,
      ),
    );
  });

  // Asignar (o quitar, con id_operador null) el operador responsable de un batch.
  r.put('/batches/:id/operador', gestion, async (req, res) => {
    const id = Number(req.params.id);
    const p = asignarSchema.safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: 'Indique el operador (id) o null para quitar la asignación' });
    const batch = Number.isInteger(id) ? await db.get<{ codigo: string }>('SELECT codigo FROM batch WHERE id_batch=?', id) : undefined;
    if (!batch) return res.status(404).json({ error: 'Batch no encontrado' });
    const nuevo = p.data.id_operador;
    if (nuevo != null) {
      const op = await db.get(
        "SELECT u.id_usuario FROM usuario u JOIN rol r ON r.id_rol=u.id_rol WHERE u.id_usuario=? AND r.nombre='OPERADOR' AND u.activo=1",
        nuevo,
      );
      if (!op) return res.status(422).json({ error: 'El usuario indicado no es un operador activo' });
    }
    const actual = await db.get<{ id_operador: number }>('SELECT id_operador FROM asignacion_batch WHERE id_batch=? AND vigente=1', id);
    if ((actual?.id_operador ?? null) === nuevo) return res.json({ ok: true, sin_cambios: true });
    await db.tx(async () => {
      await db.run('UPDATE asignacion_batch SET vigente=0 WHERE id_batch=? AND vigente=1', id);
      if (nuevo != null) {
        await db.run('INSERT INTO asignacion_batch (id_batch, id_operador, id_asignador, fecha_hora, vigente) VALUES (?,?,?,?,1)', id, nuevo, req.user!.id, nowIso());
      }
    });
    await audit(db, {
      id_usuario: req.user!.id,
      accion: nuevo == null ? 'BATCH_DESASIGNADO' : 'BATCH_ASIGNADO',
      tabla: 'asignacion_batch',
      id_registro: id,
      detalle: { batch: batch.codigo, de: actual?.id_operador ?? null, a: nuevo },
      origen: req.ip,
    });
    res.json({ ok: true });
  });

  // Ranking de operadores (supervisor y administrador).
  r.get('/ranking-operadores', gestion, async (req, res) => {
    const p = periodoSchema.safeParse(req.query);
    if (!p.success) return res.status(422).json({ error: 'Período no válido' });
    res.json({ periodo: p.data.periodo, generado: nowIso(), items: await calcularRanking(db, desdeDe(p.data.periodo)) });
  });

  // Alertas vigentes (supervisor y administrador).
  r.get('/alertas', gestion, async (_req, res) => {
    const umbrales = await cargarAjustes(db);
    const alertas = await calcularAlertas(db, umbrales);
    res.json({
      generado: nowIso(),
      total: alertas.length,
      altas: alertas.filter((a) => a.severidad === 'ALTA').length,
      umbrales: {
        rechazos_seguidos: umbrales.alerta_rechazos_seguidos,
        tasa_pct: umbrales.alerta_tasa_pct,
        ventana_h: umbrales.alerta_ventana_h,
      },
      alertas,
    });
  });

  // Trabajos asignados al operador que inició sesión.
  r.get('/mis-trabajos', soloOperador, async (req, res) => {
    const batches = await db.all<{ id_batch: number; batch: string; estado: string; lote: string; receta: string | null; asignado: string }>(
      `SELECT b.id_batch, b.codigo AS batch, b.estado, l.codigo AS lote, r.codigo AS receta, a.fecha_hora AS asignado
       FROM asignacion_batch a JOIN batch b ON b.id_batch=a.id_batch JOIN lote l ON l.id_lote=b.id_lote
       LEFT JOIN receta r ON r.id_receta=b.id_receta
       WHERE a.id_operador=? AND a.vigente=1 ORDER BY b.codigo`,
      req.user!.id,
    );
    const items = await Promise.all(
      batches.map(async (b) => {
        const cuentas = await db.all<{ estado: string; n: number }>(
          'SELECT res.resultado AS estado, COUNT(*) AS n FROM inspeccion i JOIN resultado res ON res.id_inspeccion=i.id_inspeccion WHERE i.id_batch=? GROUP BY res.resultado',
          b.id_batch,
        );
        const n = (e: string) => Number(cuentas.find((c) => c.estado === e)?.n ?? 0);
        const tol = b.receta
          ? await db.get<{ valor_min: number; valor_max: number }>(
              "SELECT p.valor_min, p.valor_max FROM parametro_receta p JOIN receta r ON r.id_receta=p.id_receta WHERE r.codigo=? AND p.nombre='TOLERANCIA_ANGULAR'",
              b.receta,
            )
          : undefined;
        return {
          batch: b.batch, lote: b.lote, receta: b.receta, estado: b.estado, asignado: b.asignado,
          tol_min: tol?.valor_min ?? null, tol_max: tol?.valor_max ?? null,
          inspecciones: cuentas.reduce((s, c) => s + Number(c.n), 0), aprobadas: n('APROBADO'), rechazadas: n('RECHAZADO'),
        };
      }),
    );
    res.json({ generado: nowIso(), items });
  });

  return r;
}
