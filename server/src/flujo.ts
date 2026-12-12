import type { Db } from './db.js';
import { nowIso } from './security.js';

/**
 * Flujo de proceso industrial por etapas (vista «Flujo de Proceso Industrial en Vivo»).
 *
 *   1 Ingeniería y orden   ADMINISTRADOR  emite/libera la orden (batch + receta)
 *   2 Trefilado y cámara   (estación óptica) mide el ángulo; fuera de tolerancia detiene la línea
 *   3 Ajuste en línea      OPERADOR       recalibra dentro de tolerancia y avisa al supervisor
 *   4 Control de calidad   SUPERVISOR     valida la recalibración y aprueba la calidad
 *   5 Cierre y auditoría   SUPERVISOR     cierra el batch; ADMINISTRADOR puede reabrirlo
 *
 * El estado vive en `flujo_batch` (una fila por batch, creada al primer uso). Los batches que ya
 * existían antes de este módulo no tienen fila: se derivan de `batch.estado` sin escribir nada.
 * Todas las transiciones son UPDATE condicionados a la etapa de origen: si dos personas actúan a la
 * vez, solo una gana y la otra recibe 409.
 */

export type EstadoFlujo = 'ORDEN_EMITIDA' | 'EN_PROCESO' | 'DETENIDA_ANGULO' | 'CALIDAD_PENDIENTE' | 'CALIDAD_APROBADA' | 'CERRADO';
export type TipoAviso = 'Orden' | 'Alerta' | 'Confirmación' | 'Cierre';

export interface FlujoFila {
  id_batch: number;
  etapa: number;
  estado: EstadoFlujo;
  motivo_detencion: string | null;
  ajuste_angulo: number | null;
  ajuste_detalle: string | null;
  ajuste_fecha: string | null;
  ajuste_id_usuario: number | null;
  actualizado: string;
}

/** Destinos que puede elegir una persona en el canal de avisos. */
export const DESTINOS = ['Supervisor', 'Operador', 'Administrador', 'Supervisor / Operador'] as const;
/** Tipos que puede enviar una persona; «Cierre» lo genera solo el sistema al cerrar el batch. */
export const TIPOS_MANUALES = ['Orden', 'Alerta', 'Confirmación'] as const;

export const grados = (n: number) => n.toFixed(1).replace('.', ',');

/** Etapa y estado de un batch que todavía no tiene fila de flujo. */
export function derivar(estadoBatch: string): { etapa: number; estado: EstadoFlujo } {
  if (estadoBatch === 'EN_PROCESO') return { etapa: 2, estado: 'EN_PROCESO' };
  if (estadoBatch === 'FINALIZADO') return { etapa: 5, estado: 'CERRADO' };
  return { etapa: 1, estado: 'ORDEN_EMITIDA' }; // PLANIFICADO (y CANCELADO, que no admite acciones)
}

/** Crea la fila de flujo si no existe (idempotente). No abre transacción: se puede llamar dentro de una. */
export async function asegurarFlujo(db: Db, b: { id_batch: number; estado: string }): Promise<void> {
  const d = derivar(b.estado);
  await db.run('INSERT OR IGNORE INTO flujo_batch (id_batch, etapa, estado, actualizado) VALUES (?,?,?,?)', b.id_batch, d.etapa, d.estado, nowIso());
}

/** Estado de flujo de un batch: la fila si existe; si no, el derivado (sin escribir). */
export async function leerFlujo(db: Db, b: { id_batch: number; estado: string }): Promise<FlujoFila> {
  const f = await db.get<FlujoFila>('SELECT * FROM flujo_batch WHERE id_batch=?', b.id_batch);
  if (f) return f;
  const d = derivar(b.estado);
  return { id_batch: b.id_batch, ...d, motivo_detencion: null, ajuste_angulo: null, ajuste_detalle: null, ajuste_fecha: null, ajuste_id_usuario: null, actualizado: nowIso() };
}

export async function registrarAviso(
  db: Db,
  a: { id_batch: number; id_usuario?: number | null; origen: string; destino: string; tipo: TipoAviso; mensaje: string },
) {
  const r = await db.run(
    'INSERT INTO flujo_aviso (id_batch, id_usuario, origen, destino, tipo, mensaje, fecha_hora) VALUES (?,?,?,?,?,?,?)',
    a.id_batch, a.id_usuario ?? null, a.origen, a.destino, a.tipo, a.mensaje.slice(0, 500), nowIso(),
  );
  return r.id;
}

/**
 * Gancho de la estación óptica: una medición RECHAZADA detiene la línea del batch (etapa 2 → 3) y
 * publica el aviso automático. Solo actúa si el batch está en etapa 2; si ya estaba detenido, en
 * calidad o cerrado, la medición se guarda igual pero no genera otra detención.
 * Se llama dentro de la transacción de la carga para que medición, detención y aviso queden juntos.
 */
export async function detenerPorAngulo(
  db: Db,
  b: { id_batch: number; codigo: string; estado: string },
  angulo: number,
  tol: { valor_min: number; valor_max: number },
  numeroPalanquilla: number,
): Promise<boolean> {
  if (b.estado !== 'EN_PROCESO') return false;
  await asegurarFlujo(db, b);
  const motivo = `Ángulo medido ${grados(angulo)}° fuera de la tolerancia ${grados(tol.valor_min)}°–${grados(tol.valor_max)}°`;
  const r = await db.run(
    "UPDATE flujo_batch SET etapa=3, estado='DETENIDA_ANGULO', motivo_detencion=?, actualizado=? WHERE id_batch=? AND etapa=2",
    motivo, nowIso(), b.id_batch,
  );
  if (r.changes !== 1) return false;
  await registrarAviso(db, {
    id_batch: b.id_batch,
    origen: 'ESTACION_OPTICA',
    destino: 'OPERADOR / SUPERVISOR',
    tipo: 'Alerta',
    mensaje: `Palanquilla ${numeroPalanquilla} detenida: ángulo ${grados(angulo)}°, fuera de la tolerancia ${grados(tol.valor_min)}°–${grados(tol.valor_max)}°. Se requiere recalibración.`,
  });
  return true;
}
