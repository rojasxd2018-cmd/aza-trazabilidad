import type { Response } from 'express';
import { z } from 'zod';
import { asyncRouter } from '../asyncRouter.js';
import { calcularAlertas, calcularRanking, desdeDe, type FilaRanking } from '../analitica.js';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { crearCsv, crearPdf, type Bloque } from '../pdf.js';
import { audit, requireRole } from '../security.js';

const LIMITE_FILAS = 5000;
const PERIODO_TXT: Record<string, string> = { '24h': 'últimas 24 horas', '7d': 'últimos 7 días', '30d': 'últimos 30 días', todo: 'todo el historial' };

const periodoSchema = z.object({ periodo: z.enum(['24h', '7d', '30d', 'todo']).default('7d') });
const formatoSchema = z.enum(['csv', 'pdf']);
const inspeccionesSchema = z.object({
  formato: formatoSchema,
  desde: z.string().datetime({ offset: true }).optional(),
  hasta: z.string().datetime({ offset: true }).optional(),
  lote: z.string().max(40).optional(),
  receta: z.string().max(40).optional(),
  estado: z.enum(['APROBADO', 'RECHAZADO', 'SIN_RECETA']).optional(),
});

const coma = (n: number | null | undefined, d = 3) => (n == null ? '' : Number(n).toFixed(d).replace('.', ','));
const pct = (n: number | null | undefined) => (n == null ? '—' : `${String(n).replace('.', ',')} %`);

/** Informes de gestión descargables en PDF y CSV (supervisor y administrador). */
export function informesRouter(db: Db, cfg: Config) {
  const r = asyncRouter();
  const gestion = requireRole(db, 'SUPERVISOR', 'ADMINISTRADOR');
  const fechaHora = new Intl.DateTimeFormat('sv-SE', { timeZone: cfg.tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const ahoraTxt = () => fechaHora.format(new Date());
  const fh = (iso: string) => fechaHora.format(new Date(iso));

  const quien = async (id: number) => (await db.get<{ n: string }>("SELECT nombre || ' ' || apellido AS n FROM usuario WHERE id_usuario=?", id))?.n ?? 'Usuario';

  const enviar = (res: Response, tipo: 'csv' | 'pdf', base: string, cuerpo: string | Buffer) => {
    const nombre = `${base}_${ahoraTxt().slice(0, 10).replace(/-/g, '')}.${tipo}`;
    res.setHeader('Content-Type', tipo === 'csv' ? 'text/csv; charset=utf-8' : 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${nombre}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(cuerpo);
  };

  /* ---------------- Detalle de inspecciones ---------------- */
  r.get('/informes/inspecciones', gestion, async (req, res) => {
    const p = inspeccionesSchema.safeParse(req.query);
    if (!p.success) return res.status(422).json({ error: 'Parámetros no válidos (formato: csv o pdf)' });
    const f = p.data;
    const where: string[] = [];
    const args: string[] = [];
    if (f.desde) { where.push('i.fecha_inicio >= ?'); args.push(f.desde); }
    if (f.hasta) { where.push('i.fecha_inicio <= ?'); args.push(f.hasta); }
    if (f.lote) { where.push('l.codigo = ?'); args.push(f.lote); }
    if (f.receta) { where.push('r.codigo = ?'); args.push(f.receta); }
    if (f.estado) { where.push('res.resultado = ?'); args.push(f.estado); }
    const W = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const filas = await db.all<{ fecha: string; id_externo: string; lote: string; batch: string; receta: string | null; angulo: number | null; estado: string; motivo: string | null; operador: string | null }>(
      `SELECT i.fecha_inicio AS fecha, i.id_externo, l.codigo AS lote, b.codigo AS batch, r.codigo AS receta,
              m.medicion_angular AS angulo, res.resultado AS estado, res.motivo,
              (SELECT u.nombre || ' ' || u.apellido FROM usuario u
                WHERE u.id_usuario = COALESCE(i.id_usuario, (SELECT a.id_operador FROM asignacion_batch a WHERE a.id_batch=i.id_batch AND a.vigente=1))) AS operador
       FROM inspeccion i
       JOIN batch b ON b.id_batch = i.id_batch
       JOIN lote l ON l.id_lote = b.id_lote
       LEFT JOIN receta r ON r.id_receta = b.id_receta
       JOIN resultado res ON res.id_inspeccion = i.id_inspeccion
       LEFT JOIN medicion m ON m.id_medicion = (SELECT MIN(id_medicion) FROM medicion WHERE id_inspeccion = i.id_inspeccion)
       ${W} ORDER BY i.fecha_inicio DESC, i.id_inspeccion DESC LIMIT ${LIMITE_FILAS + 1}`,
      ...args,
    );
    const truncado = filas.length > LIMITE_FILAS;
    const datos = truncado ? filas.slice(0, LIMITE_FILAS) : filas;
    await audit(db, { id_usuario: req.user!.id, accion: 'INFORME_EXPORTADO', detalle: { informe: 'inspecciones', formato: f.formato, filas: datos.length }, origen: req.ip });

    if (f.formato === 'csv') {
      return enviar(res, 'csv', 'inspecciones', crearCsv(
        ['Fecha y hora', 'ID externo', 'Lote', 'Batch', 'Receta', 'Ángulo (°)', 'Resultado', 'Operador', 'Motivo'],
        datos.map((d) => [fh(d.fecha), d.id_externo, d.lote, d.batch, d.receta ?? '', coma(d.angulo), d.estado, d.operador ?? '', d.motivo ?? '']),
      ));
    }

    const ap = datos.filter((d) => d.estado === 'APROBADO').length;
    const re = datos.filter((d) => d.estado === 'RECHAZADO').length;
    const sr = datos.length - ap - re;
    const filtros = [
      f.desde && `desde ${fh(f.desde).slice(0, 10)}`, f.hasta && `hasta ${fh(f.hasta).slice(0, 10)}`,
      f.lote && `lote ${f.lote}`, f.receta && `receta ${f.receta}`, f.estado && `estado ${f.estado}`,
    ].filter(Boolean);
    const bloques: Bloque[] = [
      { tipo: 'titulo', texto: 'Informe de inspecciones' },
      { tipo: 'texto', texto: `Sistema de trazabilidad de trefilado - Aceros AZA. Generado el ${ahoraTxt()} por ${await quien(req.user!.id)}.` },
      { tipo: 'texto', texto: `Filtros aplicados: ${filtros.length ? filtros.join(', ') : 'ninguno (todas las inspecciones)'}.` },
      { tipo: 'texto', texto: `Resumen: ${datos.length} inspecciones - ${ap} aprobadas, ${re} rechazadas, ${sr} sin receta. Rechazo sobre evaluadas: ${pct(ap + re ? Math.round((re / (ap + re)) * 1000) / 10 : 0)}.${truncado ? ` Se muestran las primeras ${LIMITE_FILAS}; acote los filtros para ver el resto.` : ''}` },
      { tipo: 'espacio' },
      {
        tipo: 'tabla',
        columnas: [
          { titulo: 'Fecha y hora', ancho: 19 }, { titulo: 'ID externo', ancho: 18 }, { titulo: 'Lote', ancho: 8 }, { titulo: 'Batch', ancho: 9 },
          { titulo: 'Receta', ancho: 7 }, { titulo: 'Ángulo (°)', ancho: 11, alinear: 'der' }, { titulo: 'Resultado', ancho: 11 },
          { titulo: 'Operador', ancho: 22 }, { titulo: 'Motivo', ancho: 26 },
        ],
        filas: datos.map((d) => [fh(d.fecha), d.id_externo, d.lote, d.batch, d.receta ?? '—', coma(d.angulo), d.estado, d.operador ?? '—', d.motivo ?? '']),
      },
    ];
    enviar(res, 'pdf', 'inspecciones', crearPdf(bloques, 'Aceros AZA - Trazabilidad de trefilado'));
  });

  /* ---------------- Ranking de operadores ---------------- */
  r.get('/informes/ranking', gestion, async (req, res) => {
    const p = periodoSchema.extend({ formato: formatoSchema }).safeParse(req.query);
    if (!p.success) return res.status(422).json({ error: 'Parámetros no válidos (formato: csv o pdf)' });
    const items = await calcularRanking(db, desdeDe(p.data.periodo));
    await audit(db, { id_usuario: req.user!.id, accion: 'INFORME_EXPORTADO', detalle: { informe: 'ranking', formato: p.data.formato, periodo: p.data.periodo }, origen: req.ip });
    if (p.data.formato === 'csv') {
      return enviar(res, 'csv', 'ranking_operadores', crearCsv(
        ['Posición', 'Operador', 'Activo', 'Batches asignados', 'Inspecciones', 'Aprobadas', 'Rechazadas', 'Sin receta', 'Tasa de aprobación (%)'],
        items.map((x) => [x.posicion ?? '', x.operador, x.activo ? 'Sí' : 'No', x.batches_asignados, x.inspecciones, x.aprobadas, x.rechazadas, x.sin_receta, coma(x.tasa_aprobacion, 1)]),
      ));
    }
    enviar(res, 'pdf', 'ranking_operadores', crearPdf([
      { tipo: 'titulo', texto: 'Ranking de operadores' },
      { tipo: 'texto', texto: `Período: ${PERIODO_TXT[p.data.periodo]}. Generado el ${ahoraTxt()} por ${await quien(req.user!.id)}.` },
      { tipo: 'texto', texto: 'La tasa de aprobación considera solo inspecciones evaluadas contra una receta (aprobadas + rechazadas). Cada inspección se atribuye al operador asignado al batch al momento de capturarla.' },
      { tipo: 'espacio' },
      { tipo: 'tabla', columnas: columnasRanking, filas: items.map(filaRanking) },
    ], 'Aceros AZA - Trazabilidad de trefilado'));
  });

  /* ---------------- Informe de gestión (resumen + ranking + alertas) ---------------- */
  r.get('/informes/gestion', gestion, async (req, res) => {
    const p = periodoSchema.safeParse(req.query);
    if (!p.success) return res.status(422).json({ error: 'Período no válido' });
    const desde = desdeDe(p.data.periodo);
    const registros = await db.all<{ estado: string; receta: string | null }>(
      `SELECT res.resultado AS estado, r.codigo AS receta
       FROM inspeccion i JOIN resultado res ON res.id_inspeccion=i.id_inspeccion
       JOIN batch b ON b.id_batch=i.id_batch LEFT JOIN receta r ON r.id_receta=b.id_receta
       WHERE i.fecha_inicio >= ?`,
      desde,
    );
    let ap = 0, re = 0, sr = 0;
    const porReceta = new Map<string, { n: number; re: number }>();
    for (const x of registros) {
      if (x.estado === 'APROBADO') ap++; else if (x.estado === 'RECHAZADO') re++; else sr++;
      if (x.receta && (x.estado === 'APROBADO' || x.estado === 'RECHAZADO')) {
        const c = porReceta.get(x.receta) ?? { n: 0, re: 0 };
        c.n++; if (x.estado === 'RECHAZADO') c.re++;
        porReceta.set(x.receta, c);
      }
    }
    const evaluadas = ap + re;
    const ranking = await calcularRanking(db, desde);
    const alertas = await calcularAlertas(db);
    await audit(db, { id_usuario: req.user!.id, accion: 'INFORME_EXPORTADO', detalle: { informe: 'gestion', formato: 'pdf', periodo: p.data.periodo }, origen: req.ip });

    enviar(res, 'pdf', 'informe_gestion', crearPdf([
      { tipo: 'titulo', texto: 'Informe de gestión - Inspección de trefilado' },
      { tipo: 'texto', texto: `Aceros AZA. Período: ${PERIODO_TXT[p.data.periodo]}. Generado el ${ahoraTxt()} por ${await quien(req.user!.id)}.` },
      { tipo: 'subtitulo', texto: '1. Indicadores del período' },
      {
        tipo: 'tabla',
        columnas: [{ titulo: 'Indicador', ancho: 34 }, { titulo: 'Valor', ancho: 12, alinear: 'der' }],
        filas: [
          ['Inspecciones registradas', String(registros.length)], ['Aprobadas', String(ap)], ['Rechazadas', String(re)], ['Sin receta', String(sr)],
          ['Rechazo sobre evaluadas', pct(evaluadas ? Math.round((re / evaluadas) * 1000) / 10 : 0)],
        ],
      },
      { tipo: 'subtitulo', texto: '2. Tasa de rechazo por receta' },
      {
        tipo: 'tabla',
        columnas: [{ titulo: 'Receta', ancho: 10 }, { titulo: 'Evaluadas', ancho: 10, alinear: 'der' }, { titulo: 'Rechazadas', ancho: 11, alinear: 'der' }, { titulo: 'Tasa de rechazo', ancho: 15, alinear: 'der' }],
        filas: [...porReceta.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, c]) => [k, String(c.n), String(c.re), pct(Math.round((c.re / c.n) * 1000) / 10)]),
      },
      { tipo: 'subtitulo', texto: '3. Ranking de operadores (tasa de aprobación)' },
      { tipo: 'tabla', columnas: columnasRanking, filas: ranking.map(filaRanking) },
      { tipo: 'subtitulo', texto: '4. Alertas vigentes' },
      {
        tipo: 'tabla',
        columnas: [{ titulo: 'Severidad', ancho: 10 }, { titulo: 'Batch', ancho: 9 }, { titulo: 'Alerta', ancho: 70 }, { titulo: 'Último evento', ancho: 19 }],
        filas: alertas.map((a) => [a.severidad, a.batch ?? '—', a.titulo, a.fecha ? fh(a.fecha) : '—']),
      },
    ], 'Aceros AZA - Trazabilidad de trefilado'));
  });

  return r;
}

const columnasRanking = [
  { titulo: 'Pos.', ancho: 5, alinear: 'der' as const }, { titulo: 'Operador', ancho: 28 }, { titulo: 'Batches', ancho: 8, alinear: 'der' as const },
  { titulo: 'Inspecciones', ancho: 13, alinear: 'der' as const }, { titulo: 'Aprobadas', ancho: 10, alinear: 'der' as const },
  { titulo: 'Rechazadas', ancho: 11, alinear: 'der' as const }, { titulo: 'Sin receta', ancho: 11, alinear: 'der' as const },
  { titulo: 'Tasa aprobación', ancho: 16, alinear: 'der' as const },
];
const filaRanking = (x: FilaRanking) => [
  x.posicion == null ? '—' : String(x.posicion), x.operador + (x.activo ? '' : ' (inactivo)'), String(x.batches_asignados),
  String(x.inspecciones), String(x.aprobadas), String(x.rechazadas), String(x.sin_receta), pct(x.tasa_aprobacion),
];
