import type { Db } from './db.js';
import { nowIso } from './security.js';

/**
 * Parámetros de seguridad editables por el administrador sin tocar el código
 * (observación del docente en la ES3). Se guardan en la tabla `configuracion`;
 * si un valor no existe o es inválido se usa el predeterminado.
 */
export interface Ajustes {
  /** Intentos fallidos de ingreso antes de bloquear la cuenta. */
  max_intentos: number;
  /** Minutos que dura el bloqueo de la cuenta. */
  bloqueo_min: number;
  /** Largo mínimo de las claves nuevas. */
  min_clave: number;
  /** Rechazos consecutivos en un batch que disparan una alerta. */
  alerta_rechazos_seguidos: number;
  /** Porcentaje de rechazo de un batch (en la ventana) que dispara una alerta. */
  alerta_tasa_pct: number;
  /** Ventana de tiempo, en horas, que miran las alertas. */
  alerta_ventana_h: number;
}

export const AJUSTES_PREDETERMINADOS: Ajustes = {
  max_intentos: 5,
  bloqueo_min: 15,
  min_clave: 10,
  alerta_rechazos_seguidos: 3,
  alerta_tasa_pct: 30,
  alerta_ventana_h: 24,
};

/** Rangos permitidos [mínimo, máximo]; evitan configuraciones que dejen el sistema inutilizable. */
export const AJUSTES_LIMITES: Record<keyof Ajustes, [number, number]> = {
  max_intentos: [1, 20],
  bloqueo_min: [1, 1440],
  min_clave: [8, 64],
  alerta_rechazos_seguidos: [2, 20],
  alerta_tasa_pct: [5, 100],
  alerta_ventana_h: [1, 168],
};

export const CLAVES_AJUSTES = Object.keys(AJUSTES_PREDETERMINADOS) as (keyof Ajustes)[];

const valido = (k: keyof Ajustes, n: number) =>
  Number.isInteger(n) && n >= AJUSTES_LIMITES[k][0] && n <= AJUSTES_LIMITES[k][1];

/** Lee los ajustes vigentes (una consulta pequeña por inicio de sesión). */
export async function cargarAjustes(db: Db): Promise<Ajustes> {
  const filas = await db.all<{ clave: string; valor: string }>('SELECT clave, valor FROM configuracion');
  const out: Ajustes = { ...AJUSTES_PREDETERMINADOS };
  for (const f of filas) {
    const k = f.clave as keyof Ajustes;
    if (!CLAVES_AJUSTES.includes(k)) continue;
    const n = Number(f.valor);
    if (valido(k, n)) out[k] = n;
  }
  return out;
}

/** Guarda los valores indicados (inserta o actualiza) y devuelve los ajustes resultantes. */
export async function guardarAjustes(db: Db, cambios: Partial<Ajustes>, idUsuario: number): Promise<Ajustes> {
  await db.tx(async () => {
    for (const k of CLAVES_AJUSTES) {
      const v = cambios[k];
      if (v === undefined) continue;
      if (!valido(k, v)) throw new Error(`Valor fuera de rango para ${k}`);
      await db.run(
        'INSERT INTO configuracion (clave, valor, actualizado, id_usuario) VALUES (?,?,?,?) ' +
          'ON CONFLICT (clave) DO UPDATE SET valor = excluded.valor, actualizado = excluded.actualizado, id_usuario = excluded.id_usuario',
        k,
        String(v),
        nowIso(),
        idUsuario,
      );
    }
  });
  return cargarAjustes(db);
}
