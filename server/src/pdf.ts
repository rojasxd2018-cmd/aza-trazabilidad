/**
 * Generador mínimo de PDF (sin dependencias): texto y tablas en hoja A4 horizontal,
 * con fuentes estándar (Helvetica / Courier), numeración de páginas y pie.
 * Courier es de ancho fijo, por lo que las columnas se alinean sin necesitar métricas de fuente.
 */
export interface Columna {
  titulo: string;
  /** Ancho en caracteres. */
  ancho: number;
  alinear?: 'izq' | 'der';
}

export type Bloque =
  | { tipo: 'titulo'; texto: string }
  | { tipo: 'subtitulo'; texto: string }
  | { tipo: 'texto'; texto: string }
  | { tipo: 'espacio' }
  | { tipo: 'tabla'; columnas: Columna[]; filas: string[][] };

const W = 842; // A4 horizontal, en puntos
const H = 595;
const M = 40;
const TAM = 8.5;
const ANCHO_CAR = 0.6 * TAM; // Courier: 600/1000 del cuerpo
const INTERLINEA = 11.5;
export const MAX_CARACTERES = Math.floor((W - 2 * M) / ANCHO_CAR);

/** Unicode -> WinAnsi (lo que usan las fuentes estándar). Lo que no existe se reemplaza por «?». */
const ESPECIALES: Record<string, number> = { '€': 0x80, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '™': 0x99 };
function winAnsi(s: string): string {
  let hex = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    let b: number;
    if (c >= 0x20 && c < 0x7f) b = c;
    else if (c >= 0xa0 && c <= 0xff) b = c;
    else if (ESPECIALES[ch] !== undefined) b = ESPECIALES[ch];
    else b = 0x3f;
    hex += b.toString(16).padStart(2, '0');
  }
  return `<${hex}>`;
}

const recortar = (s: string, n: number) => (s.length <= n ? s : n <= 1 ? s.slice(0, n) : `${s.slice(0, n - 1)}…`);

/** Parte un texto en líneas de como máximo `n` caracteres, cortando en espacios. */
function envolver(texto: string, n: number): string[] {
  const out: string[] = [];
  for (const parrafo of texto.split('\n')) {
    let linea = '';
    for (const palabra of parrafo.split(/\s+/).filter(Boolean)) {
      if (!linea) linea = palabra;
      else if (linea.length + 1 + palabra.length <= n) linea += ` ${palabra}`;
      else { out.push(linea); linea = palabra; }
      while (linea.length > n) { out.push(linea.slice(0, n)); linea = linea.slice(n); }
    }
    out.push(linea);
  }
  return out;
}

const celda = (valor: string, c: Columna) => {
  const t = recortar(valor.replace(/\s+/g, ' ').trim(), c.ancho);
  return c.alinear === 'der' ? t.padStart(c.ancho) : t.padEnd(c.ancho);
};

export function crearPdf(bloques: Bloque[], pie: string): Buffer {
  const paginas: string[][] = [[]];
  let y = H - M;
  const pag = () => paginas[paginas.length - 1];
  const salto = () => { paginas.push([]); y = H - M; };
  const asegurar = (alto: number) => { if (y - alto < M + 20) salto(); };
  const texto = (fuente: 'F1' | 'F2' | 'F3', tam: number, x: number, yy: number, s: string) =>
    pag().push(`BT /${fuente} ${tam} Tf ${x.toFixed(2)} ${yy.toFixed(2)} Td ${winAnsi(s)} Tj ET`);
  const linea = (yy: number) => pag().push(`0.5 w ${M} ${yy.toFixed(2)} m ${W - M} ${yy.toFixed(2)} l S`);

  for (const b of bloques) {
    if (b.tipo === 'espacio') { y -= INTERLINEA; continue; }
    if (b.tipo === 'titulo') {
      asegurar(30);
      texto('F1', 17, M, y - 14, b.texto);
      y -= 30;
    } else if (b.tipo === 'subtitulo') {
      asegurar(30);
      y -= 6;
      texto('F1', 11.5, M, y - 10, b.texto);
      y -= 18;
    } else if (b.tipo === 'texto') {
      for (const l of envolver(b.texto, MAX_CARACTERES)) {
        asegurar(INTERLINEA);
        texto('F2', TAM, M, y - TAM, l);
        y -= INTERLINEA;
      }
    } else {
      const sep = 2;
      const fila = (celdas: string[]) => celdas.map((v, i) => celda(v, b.columnas[i])).join(' '.repeat(sep));
      const cabecera = () => {
        asegurar(INTERLINEA * 3);
        texto('F3', TAM, M, y - TAM, fila(b.columnas.map((c) => c.titulo)));
        y -= INTERLINEA;
        linea(y - 1);
        y -= 4;
      };
      cabecera();
      if (!b.filas.length) {
        texto('F2', TAM, M, y - TAM, 'Sin datos para el período seleccionado.');
        y -= INTERLINEA;
      }
      for (const f of b.filas) {
        if (y - INTERLINEA < M + 20) { salto(); cabecera(); }
        texto('F2', TAM, M, y - TAM, fila(f));
        y -= INTERLINEA;
      }
    }
  }

  // Armado del documento: 1 catálogo, 2 páginas, 3-5 fuentes, luego (página, contenido) por cada hoja.
  const objetos: string[] = [];
  const kids = paginas.map((_, i) => `${6 + i * 2} 0 R`).join(' ');
  objetos[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objetos[2] = `<< /Type /Pages /Kids [${kids}] /Count ${paginas.length} >>`;
  objetos[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  objetos[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>';
  objetos[5] = '<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>';
  paginas.forEach((ops, i) => {
    const contenido = [...ops, `BT /F2 7 Tf ${M} 22 Td ${winAnsi(`${pie}  -  Página ${i + 1} de ${paginas.length}`)} Tj ET`].join('\n');
    objetos[6 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${7 + i * 2} 0 R >>`;
    objetos[7 + i * 2] = `<< /Length ${Buffer.byteLength(contenido, 'latin1')} >>\nstream\n${contenido}\nendstream`;
  });

  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let n = 1; n < objetos.length; n++) {
    offsets[n] = Buffer.byteLength(out, 'latin1');
    out += `${n} 0 obj\n${objetos[n]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objetos.length}\n0000000000 65535 f \n`;
  for (let n = 1; n < objetos.length; n++) out += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objetos.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** Valor de celda CSV seguro: comillas escapadas y sin «inyección de fórmulas» al abrirlo en Excel. */
export function celdaCsv(v: string | number | null | undefined): string {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+([.,]\d+)?$/.test(s)) s = `'${s}`;
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV para Excel en configuración regional chilena: separador «;», BOM UTF-8 y saltos CRLF. */
export function crearCsv(encabezados: string[], filas: (string | number | null | undefined)[][]): string {
  const lineas = [encabezados, ...filas].map((f) => f.map(celdaCsv).join(';'));
  return `\uFEFF${lineas.join('\r\n')}\r\n`;
}
