import { z } from 'zod';
import type { Db } from './db.js';
import { detenerPorAngulo } from './flujo.js';
import { nowIso } from './security.js';

/** Contrato de la API de carga (CU-09, R/F 08, 11 y 14). */
export const cargaSchema = z
  .object({
    id_externo: z.string().trim().min(1).max(64),
    batch: z.string().trim().min(1).max(40),
    medicion_angular: z.number().finite().gte(0).lt(360),
    // Trazabilidad de la app de escritorio: quien opero y carpeta local de la rafaga.
    operador: z.string().trim().min(1).max(60).optional(),
    carpeta: z.string().trim().min(1).max(300).optional(),
    resultado_informado: z.enum(['APROBADO', 'RECHAZADO']).optional(),
    fecha_hora: z.string().datetime({ offset: true }).optional(),
    imagen: z
      .object({
        ruta: z.string().min(1).max(300),
        frame: z.number().int().gte(0),
        fps: z.number().positive(),
      })
      .optional(),
  })
  .strict();

export interface RespuestaCarga {
  status: 201 | 409 | 422;
  body: Record<string, unknown>;
}

const ESTADO_POR_RESULTADO: Record<string, string> = {
  APROBADO: 'APROBADA',
  RECHAZADO: 'RECHAZADA',
  SIN_RECETA: 'FINALIZADA',
};

/**
 * Valida y guarda una inspeccion. La carga original se conserva siempre
 * (tambien las rechazadas) en `carga_cruda`; la inspeccion validada va a las
 * tablas relacionales. Respuestas: 201 guardada, 409 repetida, 422 rechazada.
 */
export async function registrarInspeccion(
  db: Db,
  fuente: { id: number; nombre: string },
  raw: unknown,
  /** `flujo: false` desactiva la detención automática de línea (la usa la siembra de datos de ejemplo). */
  opciones: { flujo?: boolean } = {},
): Promise<RespuestaCarga> {
  const guardarCruda = async (codigo: number, error: string | null, idExterno: string | null) => {
    await db.run(
      'INSERT INTO carga_cruda (id_fuente, id_externo, recibido, payload, codigo_http, error) VALUES (?,?,?,?,?,?)',
      fuente.id,
      idExterno,
      nowIso(),
      JSON.stringify(raw ?? null).slice(0, 5000),
      codigo,
      error,
    );
  };
  const idRaw =
    raw && typeof raw === 'object' && typeof (raw as any).id_externo === 'string' ? (raw as any).id_externo.slice(0, 64) : null;

  const parsed = cargaSchema.safeParse(raw);
  if (!parsed.success) {
    const detalle = parsed.error.issues.map((i) => `${i.path.join('.') || 'cuerpo'}: ${i.message}`);
    await guardarCruda(422, detalle.join('; '), idRaw);
    return { status: 422, body: { error: 'Validación fallida', detalle } };
  }
  const c = parsed.data;

  if (await db.get('SELECT 1 FROM inspeccion WHERE id_externo=?', c.id_externo)) {
    await guardarCruda(409, 'id_externo repetido', c.id_externo);
    return { status: 409, body: { error: 'La inspección ya existe', id_externo: c.id_externo } };
  }

  const batch = await db.get<{ id_batch: number; id_receta: number | null; estado: string }>(
    'SELECT id_batch, id_receta, estado FROM batch WHERE codigo=?',
    c.batch,
  );
  if (!batch) {
    await guardarCruda(422, 'batch inexistente', c.id_externo);
    return { status: 422, body: { error: 'Validación fallida', detalle: [`batch: el batch "${c.batch}" no existe`] } };
  }
  if (batch.estado === 'CANCELADO') {
    await guardarCruda(422, 'batch cancelado', c.id_externo);
    return { status: 422, body: { error: 'Validación fallida', detalle: [`batch: el batch "${c.batch}" está cancelado`] } };
  }

  // Resultado: sin receta no se puede evaluar; con receta se contrasta con la tolerancia.
  let resultado: 'APROBADO' | 'RECHAZADO' | 'SIN_RECETA';
  let motivo: string;
  let discrepancia = false;
  let tolerancia: { valor_min: number; valor_max: number } | undefined;
  if (batch.id_receta == null) {
    resultado = 'SIN_RECETA';
    motivo = 'El batch no tiene receta asociada; no se puede evaluar contra tolerancias.';
  } else {
    const tol = await db.get<{ valor_min: number; valor_max: number }>(
      "SELECT valor_min, valor_max FROM parametro_receta WHERE id_receta=? AND nombre='TOLERANCIA_ANGULAR'",
      batch.id_receta,
    );
    tolerancia = tol;
    if (tol) {
      // El sistema es la fuente de verdad: el resultado siempre se calcula con la tolerancia de la receta
      // (limites incluidos). Si la fuente informa otro resultado, no se acepta y queda constancia en el motivo.
      const calculado = c.medicion_angular >= tol.valor_min && c.medicion_angular <= tol.valor_max ? 'APROBADO' : 'RECHAZADO';
      resultado = calculado;
      motivo = `Medición ${c.medicion_angular}° ${calculado === 'APROBADO' ? 'dentro' : 'fuera'} de la tolerancia ${tol.valor_min}°–${tol.valor_max}°.`;
      if (c.resultado_informado && c.resultado_informado !== calculado) {
        discrepancia = true;
        motivo += ` La fuente informó ${c.resultado_informado}; prevalece el cálculo del sistema.`;
      }
    } else {
      resultado = c.resultado_informado ?? 'APROBADO';
      motivo = 'La receta no define tolerancia angular; se registra el resultado informado.';
    }
  }

  const fecha = c.fecha_hora ? new Date(c.fecha_hora).toISOString() : nowIso();
  // La inspección queda atribuida al operador que tiene asignado el batch en este momento (si lo hay).
  const asignado = await db.get<{ id_operador: number }>('SELECT id_operador FROM asignacion_batch WHERE id_batch=? AND vigente=1', batch.id_batch);
  const out = await db.tx(async () => {
    const estado = await db.get<{ id_estado: number }>('SELECT id_estado FROM estado_inspeccion WHERE nombre=?', ESTADO_POR_RESULTADO[resultado]);
    const ins = await db.run(
      'INSERT INTO inspeccion (id_batch, id_usuario, id_estado, id_fuente, id_externo, fecha_inicio, fecha_fin, operador_origen, carpeta_origen) VALUES (?,?,?,?,?,?,?,?,?)',
      batch.id_batch,
      asignado?.id_operador ?? null,
      estado!.id_estado,
      fuente.id,
      c.id_externo,
      fecha,
      fecha,
      c.operador ?? null,
      c.carpeta ?? null,
    );
    await db.run('INSERT INTO medicion (id_inspeccion, medicion_angular, unidad, fecha_hora) VALUES (?,?,?,?)', ins.id, c.medicion_angular, 'grados', fecha);
    await db.run('INSERT INTO resultado (id_inspeccion, resultado, motivo, fecha_hora) VALUES (?,?,?,?)', ins.id, resultado, motivo, fecha);
    if (c.imagen) {
      await db.run(
        'INSERT INTO imagen (id_inspeccion, nombre, ruta, fecha_hora, numero_frame, fps) VALUES (?,?,?,?,?,?)',
        ins.id,
        c.imagen.ruta.split('/').pop() ?? c.imagen.ruta,
        c.imagen.ruta,
        fecha,
        c.imagen.frame,
        c.imagen.fps,
      );
    }
    // Estación óptica: una medición fuera de tolerancia detiene la línea del batch (etapa 3 del flujo).
    if (opciones.flujo !== false && resultado === 'RECHAZADO' && tolerancia) {
      const n = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM inspeccion WHERE id_batch=?', batch.id_batch))!.n;
      await detenerPorAngulo(db, { id_batch: batch.id_batch, codigo: c.batch, estado: batch.estado }, c.medicion_angular, tolerancia, Number(n));
    }
    return ins.id;
  });
  await guardarCruda(201, null, c.id_externo);
  return { status: 201, body: { id: out, id_externo: c.id_externo, resultado, motivo, ...(discrepancia ? { discrepancia: true } : {}) } };
}
