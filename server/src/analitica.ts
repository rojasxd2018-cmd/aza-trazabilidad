import { cargarAjustes, type Ajustes } from './ajustes.js';
import type { Db } from './db.js';

export type PeriodoRanking = '24h' | '7d' | '30d' | 'todo';
export const PERIODOS_RANKING: PeriodoRanking[] = ['24h', '7d', '30d', 'todo'];

export const desdeDe = (periodo: PeriodoRanking, ahora = Date.now()): string => {
  const horas = { '24h': 24, '7d': 24 * 7, '30d': 24 * 30, todo: 0 }[periodo];
  return horas ? new Date(ahora - horas * 3600_000).toISOString() : '1970-01-01T00:00:00.000Z';
};

const redondear = (n: number) => Math.round(n * 10) / 10;

/* ------------------------------------------------------------------ Ranking */

export interface FilaRanking {
  posicion: number | null;
  id_operador: number | null;
  operador: string;
  activo: boolean;
  batches_asignados: number;
  inspecciones: number;
  aprobadas: number;
  rechazadas: number;
  sin_receta: number;
  /** Aprobadas sobre evaluadas (aprobadas + rechazadas), en %. null si todavía no hay evaluadas. */
  tasa_aprobacion: number | null;
}

/**
 * Desempeño por operador. Una inspección se atribuye al operador registrado al capturarla
 * (el que tenía asignado el batch en ese momento); las capturadas antes de existir la
 * asignación se atribuyen al operador vigente del batch. Sin asignación → «Sin operador asignado».
 * La tasa solo considera inspecciones evaluadas contra una receta (aprobadas + rechazadas).
 */
export async function calcularRanking(db: Db, desde: string): Promise<FilaRanking[]> {
  const filas = await db.all<{ id_operador: number | null; estado: string }>(
    `SELECT COALESCE(i.id_usuario, (SELECT a.id_operador FROM asignacion_batch a WHERE a.id_batch=i.id_batch AND a.vigente=1)) AS id_operador,
            res.resultado AS estado
     FROM inspeccion i JOIN resultado res ON res.id_inspeccion=i.id_inspeccion
     WHERE i.fecha_inicio >= ?`,
    desde,
  );
  const operadores = await db.all<{ id_usuario: number; nombre: string; apellido: string; activo: number }>(
    `SELECT u.id_usuario, u.nombre, u.apellido, u.activo
     FROM usuario u JOIN rol r ON r.id_rol=u.id_rol WHERE r.nombre='OPERADOR' ORDER BY u.nombre, u.apellido`,
  );
  const asignados = await db.all<{ id_operador: number; n: number }>(
    'SELECT id_operador, COUNT(*) AS n FROM asignacion_batch WHERE vigente=1 GROUP BY id_operador',
  );
  const nAsignados = new Map(asignados.map((a): [number, number] => [a.id_operador, Number(a.n)]));

  const cuenta = new Map<number | null, { insp: number; ap: number; re: number; sr: number }>();
  for (const f of filas) {
    const c = cuenta.get(f.id_operador) ?? { insp: 0, ap: 0, re: 0, sr: 0 };
    c.insp++;
    if (f.estado === 'APROBADO') c.ap++;
    else if (f.estado === 'RECHAZADO') c.re++;
    else c.sr++;
    cuenta.set(f.id_operador, c);
  }

  const armar = (id: number | null, nombre: string, activo: boolean): FilaRanking => {
    const c = cuenta.get(id) ?? { insp: 0, ap: 0, re: 0, sr: 0 };
    const evaluadas = c.ap + c.re;
    return {
      posicion: null,
      id_operador: id,
      operador: nombre,
      activo,
      batches_asignados: id == null ? 0 : nAsignados.get(id) ?? 0,
      inspecciones: c.insp,
      aprobadas: c.ap,
      rechazadas: c.re,
      sin_receta: c.sr,
      tasa_aprobacion: evaluadas ? redondear((c.ap / evaluadas) * 100) : null,
    };
  };

  // Operadores activos, o inactivos que tengan datos en el período.
  const lista = operadores
    .filter((o) => o.activo === 1 || (cuenta.get(o.id_usuario)?.insp ?? 0) > 0)
    .map((o) => armar(o.id_usuario, `${o.nombre} ${o.apellido}`, o.activo === 1));
  lista.sort((a, b) => {
    if (a.tasa_aprobacion == null && b.tasa_aprobacion == null) return a.operador.localeCompare(b.operador);
    if (a.tasa_aprobacion == null) return 1;
    if (b.tasa_aprobacion == null) return -1;
    return b.tasa_aprobacion - a.tasa_aprobacion || b.aprobadas + b.rechazadas - (a.aprobadas + a.rechazadas) || a.operador.localeCompare(b.operador);
  });
  let pos = 0;
  for (const f of lista) if (f.tasa_aprobacion != null) f.posicion = ++pos;
  if (cuenta.has(null)) lista.push(armar(null, 'Sin operador asignado', true));
  return lista;
}

/* ------------------------------------------------------------------ Alertas */

export type Severidad = 'ALTA' | 'MEDIA' | 'BAJA';
export interface Alerta {
  tipo: 'RECHAZOS_SEGUIDOS' | 'TASA_RECHAZO_ALTA' | 'BATCH_SIN_RECETA' | 'CUENTA_BLOQUEADA' | 'BATCH_SIN_OPERADOR';
  severidad: Severidad;
  batch: string | null;
  titulo: string;
  detalle: string;
  /** Fecha del último evento que originó la alerta. */
  fecha: string | null;
}

/** Cantidad mínima de inspecciones evaluadas para que la tasa de rechazo de un batch sea una señal confiable. */
export const MUESTRA_MINIMA = 5;
const ORDEN: Record<Severidad, number> = { ALTA: 0, MEDIA: 1, BAJA: 2 };

/**
 * Alertas operativas calculadas sobre los datos vigentes (no se almacenan: siempre reflejan el
 * estado actual). Los umbrales los edita el administrador en «Parámetros de seguridad».
 */
export async function calcularAlertas(db: Db, aj?: Ajustes, ahora = Date.now()): Promise<Alerta[]> {
  const p = aj ?? (await cargarAjustes(db));
  const desde = new Date(ahora - p.alerta_ventana_h * 3600_000).toISOString();
  const alertas: Alerta[] = [];

  const filas = await db.all<{ batch: string; estado: string; fecha: string; id_operador: number | null; sin_receta_batch: number }>(
    `SELECT b.codigo AS batch, res.resultado AS estado, i.fecha_inicio AS fecha,
            (SELECT a.id_operador FROM asignacion_batch a WHERE a.id_batch=b.id_batch AND a.vigente=1) AS id_operador,
            CASE WHEN b.id_receta IS NULL THEN 1 ELSE 0 END AS sin_receta_batch
     FROM inspeccion i JOIN batch b ON b.id_batch=i.id_batch JOIN resultado res ON res.id_inspeccion=i.id_inspeccion
     WHERE i.fecha_inicio >= ? AND b.estado <> 'CANCELADO'
     ORDER BY i.fecha_inicio DESC, i.id_inspeccion DESC`,
    desde,
  );

  type Acum = { racha: number; rachaViva: boolean; ap: number; re: number; sr: number; ultima: string; ultimaRechazo: string; sinOperador: boolean };
  const porBatch = new Map<string, Acum>();
  for (const f of filas) {
    // Se recorre de la más reciente a la más antigua: la racha de rechazos es la que está «viva» al día de hoy.
    const a = porBatch.get(f.batch) ?? { racha: 0, rachaViva: true, ap: 0, re: 0, sr: 0, ultima: f.fecha, ultimaRechazo: '', sinOperador: f.id_operador == null };
    if (f.estado === 'RECHAZADO') {
      a.re++;
      if (a.rachaViva) { a.racha++; if (!a.ultimaRechazo) a.ultimaRechazo = f.fecha; }
    } else if (f.estado === 'APROBADO') {
      a.ap++;
      a.rachaViva = false;
    } else {
      a.sr++;
    }
    porBatch.set(f.batch, a);
  }

  for (const [batch, a] of porBatch) {
    if (a.racha >= p.alerta_rechazos_seguidos) {
      alertas.push({
        tipo: 'RECHAZOS_SEGUIDOS',
        severidad: 'ALTA',
        batch,
        titulo: `${a.racha} rechazos seguidos en el batch ${batch}`,
        detalle: `Las últimas ${a.racha} inspecciones evaluadas del batch fueron rechazadas (umbral: ${p.alerta_rechazos_seguidos}). Conviene detener el batch y revisar el proceso.`,
        fecha: a.ultimaRechazo || a.ultima,
      });
    }
    const evaluadas = a.ap + a.re;
    if (evaluadas >= MUESTRA_MINIMA) {
      const tasa = redondear((a.re / evaluadas) * 100);
      if (tasa >= p.alerta_tasa_pct) {
        alertas.push({
          tipo: 'TASA_RECHAZO_ALTA',
          severidad: tasa >= p.alerta_tasa_pct * 1.5 ? 'ALTA' : 'MEDIA',
          batch,
          titulo: `Rechazo de ${String(tasa).replace('.', ',')} % en el batch ${batch}`,
          detalle: `${a.re} de ${evaluadas} inspecciones evaluadas fueron rechazadas en las últimas ${p.alerta_ventana_h} h (umbral: ${p.alerta_tasa_pct} %).`,
          fecha: a.ultima,
        });
      }
    }
    if (a.sr > 0) {
      alertas.push({
        tipo: 'BATCH_SIN_RECETA',
        severidad: 'MEDIA',
        batch,
        titulo: `El batch ${batch} recibe inspecciones sin receta`,
        detalle: `${a.sr} inspecciones no se pudieron evaluar porque el batch no tiene receta asociada. Asigne una receta para que se comparen con su tolerancia.`,
        fecha: a.ultima,
      });
    }
    if (a.sinOperador) {
      alertas.push({
        tipo: 'BATCH_SIN_OPERADOR',
        severidad: 'BAJA',
        batch,
        titulo: `El batch ${batch} no tiene operador asignado`,
        detalle: 'Está recibiendo inspecciones sin un operador responsable. Asígnelo en «Lotes y batches».',
        fecha: a.ultima,
      });
    }
  }

  const bloqueos = await db.all<{ nombre: string; n: number; ultima: string }>(
    `SELECT COALESCE(u.nombre || ' ' || u.apellido, 'Usuario desconocido') AS nombre, COUNT(*) AS n, MAX(a.fecha_hora) AS ultima
     FROM auditoria a LEFT JOIN usuario u ON u.id_usuario=a.id_usuario
     WHERE a.accion='CUENTA_BLOQUEADA' AND a.fecha_hora >= ? GROUP BY a.id_usuario, u.nombre, u.apellido`,
    desde,
  );
  for (const b of bloqueos) {
    alertas.push({
      tipo: 'CUENTA_BLOQUEADA',
      severidad: 'MEDIA',
      batch: null,
      titulo: `Cuenta bloqueada por intentos fallidos: ${b.nombre}`,
      detalle: `${Number(b.n)} ${Number(b.n) === 1 ? 'bloqueo' : 'bloqueos'} en las últimas ${p.alerta_ventana_h} h. Si no fue el propio usuario, podría ser un intento de acceso indebido.`,
      fecha: b.ultima,
    });
  }

  return alertas.sort((x, y) => ORDEN[x.severidad] - ORDEN[y.severidad] || (y.fecha ?? '').localeCompare(x.fecha ?? ''));
}
