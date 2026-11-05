import type * as XLSXType from "xlsx";
import type { Transaction } from "./lists-store";

/**
 * "Importar Manual": la planilla mensual que Manuela lleva a mano (una hoja por
 * mes, una columna por concepto, un monto por celda y un comentario con fecha,
 * nombre y mes que se paga) -> transacciones de la app.
 *
 * Reglas acordadas con Said (2026-11-04/05). Se probaron contra julio, agosto y
 * septiembre 2026: cada columna da exacto su fila de totales.
 *
 *  - La verdad es la FILA DE TOTALES (=SUM) de cada columna: se lee justo el
 *    rango que suma cada total.
 *  - Columnas antes de PROFESOR = ingresos; PROFESOR y las siguientes = gastos.
 *  - Celda: número = USD; "=Bs/tasa" = bolívares; "=x/4" = miles de pesos a
 *    4.000; "=x/3000" (o 3600, 4000) = pesos con esa tasa.
 *  - La base no acepta negativos: un negativo entra como EGRESO positivo y
 *    queda POR REVISAR, para que Manuela confirme.
 *  - Fondo azul = USDT -> banco Binance.
 *  - El comentario da el día, la descripción y el mes (o meses) que se paga.
 *  - El nombre se busca en la lista de integrantes de la app y se pone, tal
 *    cual está ahí, al inicio de la descripción.
 *  - Pago de varias personas y/o varios meses: una fila por persona y por mes,
 *    misma tasa, monto repartido (si el comentario dice cuánto va a cada uno,
 *    se usa eso).
 *
 * Las reglas que nombran a personas concretas NO están en el código (el
 * repositorio no lleva datos personales): vienen de la configuración
 * `importar_manual_reglas` en la nube.
 */

export type ReglasManual = {
  /** Mismo nombre, dos personas: se distingue por la moneda del pago. */
  porMoneda?: { todas: string[]; alguna?: string[]; bolivares: string; otra: string }[];
  /** "surley y luis": si aparece `si`, la palabra suelta `palabra` es `es`. */
  acompanante?: { si: string; palabra: string; es: string }[];
};

export type FilaManual = Omit<Transaction, "id"> & { celda: string };
export type CuadreColumna = {
  columna: string;
  celda: string;
  planilla: number;
  leido: number;
  ingreso: number;
  egreso: number;
};
export type ResultadoManual = {
  hoja: string;
  anio: number;
  mes: number;
  filas: FilaManual[];
  cuadre: CuadreColumna[];
};

const MESES = [
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Septiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
];
const ABR = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const MES_NUM: Record<string, number> = {
  ene: 1,
  feb: 2,
  mar: 3,
  abr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  ago: 8,
  sep: 9,
  set: 9,
  oct: 10,
  nov: 11,
  dic: 12,
};
// Errores de tipeo que aparecen en la planilla.
const ARREGLOS: Record<string, string> = {
  agsoto: "agosto",
  agostoto: "agosto",
  septeimbre: "septiembre",
  septeimabre: "septiembre",
  septiebre: "septiembre",
  setpeibmre: "septiembre",
  septimebre: "septiembre",
  septi: "septiembre",
  septiemb: "septiembre",
};

const sinTildes = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");

function texto(s: string): string {
  let t = sinTildes((s || "").toLowerCase());
  for (const [k, v] of Object.entries(ARREGLOS)) t = t.replace(new RegExp(`\\b${k}\\b`, "g"), v);
  return t;
}

const VACIAS = new Set(["de", "del", "la", "las", "los", "y", "e", "da", "do", "cs", "c", "s"]);
function palabras(s: string): string[] {
  return sinTildes((s || "").toLowerCase())
    .replace(/[^a-z0-9ñ\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !VACIAS.has(w));
}

// ------------------------------------------------------------------ hojas

/** "SEPTIEMBRE26", "JULIO 26", "DICIEMBRE25" -> año y mes. */
export function mesDeHoja(nombre: string): { anio: number; mes: number } | null {
  const t = texto(nombre).replace(/[^a-z0-9]/g, "");
  const m = t.match(/^([a-z]+?)(\d{2,4})$/);
  if (!m) return null;
  const i = MESES.findIndex((x) => texto(x).startsWith(m[1]!.slice(0, 4)));
  if (i < 0) return null;
  const y = Number(m[2]);
  return { anio: y < 100 ? 2000 + y : y, mes: i + 1 };
}

export function hojasDelLibro(wb: XLSXType.WorkBook) {
  return wb.SheetNames.map((nombre) => ({ nombre, ...mesDeHoja(nombre) })).filter(
    (h): h is { nombre: string; anio: number; mes: number } => !!h.anio,
  );
}

// ------------------------------------------------------------------ celdas

type Leido = {
  moneda: "USD" | "Bolívares" | "Pesos";
  monto: number;
  tasa: number | null;
  usd: number;
};

function leerCelda(c: XLSXType.CellObject): Leido | null {
  const f = (c.f ?? "").replace(/\s/g, "").replace(/^=/, "");
  if (!f) {
    if (typeof c.v === "number" && isFinite(c.v))
      return { moneda: "USD", monto: c.v, tasa: null, usd: c.v };
    return null;
  }
  const div = f.match(/^(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)$/);
  if (div) {
    const a = Number(div[1]);
    const b = Number(div[2]);
    if (b === 4) return { moneda: "Pesos", monto: a * 1000, tasa: 4000, usd: a / 4 };
    if (b === 3000 || b === 3600 || b === 4000)
      return { moneda: "Pesos", monto: a, tasa: b, usd: a / b };
    return { moneda: "Bolívares", monto: a, tasa: b, usd: a / b };
  }
  if (/^-?\d+(?:\.\d+)?([+-]\d+(?:\.\d+)?)+$/.test(f)) {
    const v = (f.match(/[+-]?\d+(?:\.\d+)?/g) ?? []).reduce((s, x) => s + Number(x), 0);
    return { moneda: "USD", monto: v, tasa: null, usd: v };
  }
  // Otra fórmula: se toma el valor que calculó Excel, en dólares.
  if (typeof c.v === "number" && isFinite(c.v))
    return { moneda: "USD", monto: c.v, tasa: null, usd: c.v };
  return null;
}

function colorDe(c: XLSXType.CellObject): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const s = (c as any).s;
  const rgb: unknown = s?.patternType === "solid" ? s?.fgColor?.rgb : undefined;
  if (typeof rgb !== "string") return "";
  const x = rgb.slice(-6).toUpperCase();
  return x === "000000" || x === "FFFFFF" ? "" : x;
}

// ------------------------------------------------------------------ comentario

function leerComentario(raw: string, mes: number, ultimo: number) {
  let lineas = raw
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  lineas = lineas
    .filter((l) => !/^usuario de( windows)?:?$/i.test(l))
    .map((l) => l.replace(/^usuario de windows:\s*/i, ""));
  let dia: number | null = null;
  const resto: string[] = [];
  for (const l of lineas) {
    const m = l.match(/^(\d{1,3})\s*[/-]\s*(\d{1,2})\+?\s*$/);
    if (dia === null && m) {
      let d = Number(m[1]);
      if (d > 31 && m[1]!.length === 3) d = Number(m[1]!.slice(1)); // "117-9" -> 17
      if (Number(m[2]) === mes && d >= 1 && d <= ultimo) dia = d;
      continue;
    }
    if (/^\d{1,2}\s*[/-]\s*\d{1,2}$/.test(l)) continue;
    resto.push(l);
  }
  const desc = resto
    .join(" · ")
    .replace(/\s+/g, " ")
    .replace(/^[\s·]+|[\s·]+$/g, "");
  const t = texto(desc);
  const banco = /usdt/.test(t)
    ? "Binance"
    : /bancolombia/.test(t)
      ? "Bancolombia"
      : /pago movil|apgo movil/.test(t)
        ? "Pago Móvil"
        : null;
  return { dia, desc, banco };
}

type MesPos = { ini: number; fin: number; anio: number; mes: number };
const MES_RE =
  /\b(ene|feb|mar|abr|may|jun|jul|ago|sep|set|oct|nov|dic)[a-z]*\b(?:[\s-]*(\d{2,4})\b)?/g;

function mesesEn(s: string, anioHoja: number): MesPos[] {
  const out: MesPos[] = [];
  const vistos = new Set<string>();
  for (const m of texto(s).matchAll(MES_RE)) {
    const palabra = m[0];
    const raiz = m[1]!;
    if (raiz === "mar" && !palabra.startsWith("marzo")) continue; // "marlyn", "maria"
    if (raiz === "may" && !palabra.startsWith("mayo")) continue; // "mayra"
    let anio = anioHoja;
    if (m[2]) {
      const y = Number(m[2]);
      // "julio 26" es año; "junio 40 USDT" o "junio 10$" son montos.
      if (y >= 24 && y <= 27) anio = 2000 + y;
      else if (y >= 2024 && y <= 2027) anio = y;
    }
    const mes = MES_NUM[raiz]!;
    const k = `${anio}-${mes}`;
    if (vistos.has(k)) continue;
    vistos.add(k);
    const ini = m.index ?? 0;
    out.push({ ini, fin: ini + (palabra.match(/^[a-z]+/)?.[0].length ?? 0), anio, mes });
  }
  return out;
}

const etiquetaMes = (m: { anio: number; mes: number }) => `${ABR[m.mes - 1]}-${m.anio}`;

// ------------------------------------------------------------------ personas

/** Letras en común, en orden (subsecuencia común más larga). */
function enComun(a: string, b: string): number {
  const prev = Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let diag = 0;
    for (let j = 1; j <= b.length; j++) {
      const arriba = prev[j];
      prev[j] = a[i - 1] === b[j - 1] ? diag + 1 : Math.max(prev[j], prev[j - 1]);
      diag = arriba;
    }
  }
  return prev[b.length];
}

/**
 * Misma palabra, cortada (>= 4 letras) o con un error de tipeo: "rodriugez"
 * es "rodriguez", "yasabella" es "isabella", "zamabrano" es "zambrano".
 */
function parecida(a: string, b: string): boolean {
  if (a === b) return true;
  if ((a.length >= 4 && b.startsWith(a)) || (b.length >= 4 && a.startsWith(b))) return true;
  return a.length >= 4 && b.length >= 4 && (2 * enComun(a, b)) / (a.length + b.length) >= 0.8;
}

function puntaje(desc: string, nombre: string): number {
  const n = palabras(nombre);
  const d = palabras(desc);
  if (!n.length) return 0;
  const esta = (w: string) => d.some((x) => parecida(x, w));
  if (n.length === 1) return esta(n[0]!) ? 1 : 0;
  const hay = n.filter(esta).length;
  return hay >= 2 ? hay : 0; // primer nombre + otra, o dos palabras del nombre
}

function buscarPersona(
  desc: string,
  nombres: string[],
): { nombre: string | null; empate: string[] } {
  const p = nombres.map((n) => ({ n, s: puntaje(desc, n) })).sort((a, b) => b.s - a.s);
  const top = p[0];
  if (!top || top.s === 0) {
    // Solo el nombre de pila: vale si una sola persona lo tiene.
    const d0 = palabras(desc)[0];
    if (d0 && d0.length >= 4) {
      const con = nombres.filter((n) => palabras(n)[0] === d0);
      if (con.length === 1) return { nombre: con[0]!, empate: [] };
    }
    return { nombre: null, empate: [] };
  }
  const iguales = p.filter((x) => x.s === top.s).map((x) => x.n);
  // Desempate: gana quien aparece con el nombre completo.
  const completos = iguales.filter((n) => palabras(n).length === top.s);
  if (iguales.length === 1) return { nombre: top.n, empate: [] };
  if (completos.length === 1) return { nombre: completos[0]!, empate: [] };
  return { nombre: null, empate: iguales };
}

// ------------------------------------------------------------------ reparto

const MONTO_RE = /(\d+(?:[.,]\d+)?)\s*(usdt|\$|mil|cop|k)(?![a-z])/g;
function montosEn(s: string, aUsd: (v: number, u: string) => number) {
  return [...texto(s).matchAll(MONTO_RE)].map((m) => ({
    pos: m.index ?? 0,
    usd: aUsd(Number(m[1]!.replace(",", ".")), m[2] === "usdt" || m[2] === "$" ? "usd" : "cop"),
  }));
}

type Parte = { nombre: string; mens: string; usd: number };

function repartir(
  desc: string,
  usdTotal: number,
  leido: Leido,
  anio: number,
  nombres: string[],
  reglas: ReglasManual,
): Parte[] | null {
  const aUsd = (v: number, u: string) =>
    u === "usd" ? v : (v * 1000) / (leido.moneda === "Pesos" && leido.tasa ? leido.tasa : 4000);
  let trozos = desc.split(/\s+y\s+|\s*·\s*|,|\|/i).filter((x) => x.trim());
  for (const r of reglas.acompanante ?? []) {
    if (!texto(desc).includes(r.si)) continue;
    trozos = trozos.map((tr) =>
      texto(tr).trim().startsWith(r.palabra) &&
      !palabras(tr).some((w) => palabras(r.es).slice(1).includes(w))
        ? `${r.es} ${tr.trim().slice(r.palabra.length)}`
        : tr,
    );
  }
  const personas: { nombre: string; trozo: string }[] = [];
  for (const tr of trozos) {
    const { nombre } = buscarPersona(tr, nombres);
    if (nombre && !personas.some((p) => p.nombre === nombre)) personas.push({ nombre, trozo: tr });
  }
  const meses = mesesEn(desc, anio);
  if (!personas.length || (personas.length === 1 && meses.length <= 1)) return null;

  const partes: Parte[] = [];
  if (personas.length > 1) {
    let propios: (number | null)[] = personas.map((p) => {
      const ex = montosEn(p.trozo, aUsd).filter((m) => Math.abs(m.usd - usdTotal) > 0.05);
      return ex.length === 1 ? ex[0]!.usd : null;
    });
    const suma = (xs: (number | null)[]) => xs.reduce<number>((s, x) => s + (x ?? 0), 0);
    if (propios.every((v) => v !== null) && Math.abs(suma(propios) - usdTotal) > 0.05) {
      propios = propios.map((v) => (v! <= usdTotal ? v : Math.floor(v! / 10))); // "401$" por "40$"
    }
    const reparto =
      propios.every((v) => v !== null) && Math.abs(suma(propios) - usdTotal) < 0.05
        ? (propios as number[])
        : personas.map(() => usdTotal / personas.length);
    personas.forEach((p, i) => {
      const ms = mesesEn(p.trozo, anio);
      const lista = ms.length ? ms : meses.length ? meses : [null];
      for (const m of lista)
        partes.push({
          nombre: p.nombre,
          mens: m ? etiquetaMes(m) : "",
          usd: reparto[i]! / lista.length,
        });
    });
  } else {
    const nombre = personas[0]!.nombre;
    const asignado = new Map<string, number>();
    // Cada cifra va al mes escrito justo antes ("febrero 11cop"); si ese ya
    // tiene monto, al siguiente ("4$ a c/s septiembre").
    for (const { pos, usd } of montosEn(desc, aUsd).filter(
      (m) => Math.abs(m.usd - usdTotal) > 0.05,
    )) {
      const antes = meses.filter(
        (m) => pos - m.fin >= 0 && pos - m.fin <= 6 && !asignado.has(etiquetaMes(m)),
      );
      const despues = meses.filter((m) => m.ini > pos && !asignado.has(etiquetaMes(m)));
      const elegido = antes[0] ?? despues[0];
      if (elegido) asignado.set(etiquetaMes(elegido), usd);
    }
    const resto = usdTotal - [...asignado.values()].reduce((s, x) => s + x, 0);
    const sin = meses.filter((m) => !asignado.has(etiquetaMes(m)));
    if (asignado.size && resto > -0.05 && (sin.length || Math.abs(resto) < 0.05)) {
      for (const m of meses)
        partes.push({
          nombre,
          mens: etiquetaMes(m),
          usd: asignado.get(etiquetaMes(m)) ?? resto / sin.length,
        });
    } else {
      for (const m of meses)
        partes.push({ nombre, mens: etiquetaMes(m), usd: usdTotal / meses.length });
    }
  }
  const dif = usdTotal - partes.reduce((s, p) => s + p.usd, 0);
  if (partes.length && Math.abs(dif) > 1e-9) partes[partes.length - 1]!.usd += dif;
  return partes;
}

// ------------------------------------------------------------------ categorías

const REGLAS_CAT: [RegExp, string][] = [
  [/profesor/, "PROFESOR"],
  [/herbolaria/, "HERBOLARIA"],
  [/arte terapia|f ?cafearte/, "Filosofia Café"],
  [/eventos/, "EVENTOS F.C."],
  [/vitalmentis/, "VITALMENTIS"],
  [/\bmtc\b/, "MTC"],
  [/miembros/, "MIEMBROS"],
  [/probas/, "PROBAS"],
  [/clase/, "CLASE"],
  [/intereses/, "INTERESES PTAMO"],
  [/insc/, "INSC FILOS"],
  [/taichi|tai chi/, "TAICHI"],
  [/mitologia/, "MITOLOGIA"],
  [/difusion/, "DIFUSION"],
  [/propaganda|publicidad/, "PROPAGANDA RRSS"],
  [/alqui/, "ALQUILER"],
  [/integra/, "INTEGRACON"],
  [/servicios|serv publicos/, "SERVICIOS PUBLICOS"],
  [/honorarios/, "HONORARIOS PROFESIONALES"],
  [/mantenimi/, "MANTENIMI"],
  [/internet/, "INTERNET"],
  [/secretaria/, "SECRETARIAS"],
  [/impuesto/, "IMPUESTOS"],
  [/prestamo/, "PRESTAMO"],
];
function categoria(header: string): string {
  const h = palabras(header).join(" ");
  for (const [re, cat] of REGLAS_CAT) if (re.test(h)) return cat;
  return header.trim().toUpperCase();
}

// ------------------------------------------------------------------ hoja -> filas

export function convertirHoja(
  XLSX: typeof XLSXType,
  wb: XLSXType.WorkBook,
  hoja: string,
  nombresIntegrantes: string[],
  reglas: ReglasManual = {},
): ResultadoManual {
  const ws = wb.Sheets[hoja];
  const fecha = mesDeHoja(hoja);
  if (!ws || !fecha)
    throw new Error(`La hoja «${hoja}» no tiene nombre de mes (ej. «OCTUBRE 26»).`);
  const { anio, mes } = fecha;
  const ultimo = new Date(anio, mes, 0).getDate();
  const finDeMes = `${String(ultimo).padStart(2, "0")}/${String(mes).padStart(2, "0")}/${anio}`;
  const rango = XLSX.utils.decode_range(ws["!ref"] ?? "A1:A1");
  const celda = (r: number, c: number) =>
    ws[XLSX.utils.encode_cell({ r, c })] as XLSXType.CellObject | undefined;

  const headers = new Map<number, string>();
  for (let c = 0; c <= Math.min(rango.e.c, 30); c++) {
    const v = celda(0, c)?.v;
    if (v != null && String(v).trim()) headers.set(c, String(v).trim());
  }
  const cols = [...headers.keys()].sort((a, b) => a - b);
  const iProf = cols.findIndex((c) => palabras(headers.get(c)!).includes("profesor"));
  const esIngreso = (c: number) => iProf < 0 || cols.indexOf(c) < iProf;

  // Fila de totales: la primera con fórmulas SUM(...).
  let filaTot = -1;
  for (let r = 1; r <= rango.e.r && filaTot < 0; r++)
    for (const c of cols) if (/^SUM\(/i.test(celda(r, c)?.f ?? "")) filaTot = r;
  if (filaTot < 0) throw new Error("No encontré la fila de totales (=SUMA) en esa hoja.");

  const porMoneda = reglas.porMoneda ?? [];
  const filas: FilaManual[] = [];
  const cuadre: CuadreColumna[] = [];

  for (const c of cols) {
    const tot = celda(filaTot, c);
    const m = (tot?.f ?? "").replace(/\s/g, "").match(/^SUM\(([A-Z]+)(\d+):([A-Z]+)(\d+)\)$/i);
    if (!m) continue;
    const r1 = Number(m[2]) - 1;
    const r2 = Number(m[4]) - 1;
    const header = headers.get(c)!;
    const cat = categoria(header);
    const cuota = cat === "MIEMBROS" || cat === "PROBAS";
    const q: CuadreColumna = {
      columna: header,
      celda: XLSX.utils.encode_cell({ r: filaTot, c }),
      planilla: Number(tot?.v) || 0,
      leido: 0,
      ingreso: 0,
      egreso: 0,
    };
    for (let r = r1; r <= r2; r++) {
      const cel = celda(r, c);
      if (!cel || cel.v == null || cel.v === "") continue;
      const leido = leerCelda(cel);
      if (!leido) continue;
      q.leido += leido.usd;
      const ref = XLSX.utils.encode_cell({ r, c });
      const revisar: string[] = [];
      let tipo: "Ingreso" | "Gasto" = esIngreso(c) ? "Ingreso" : "Gasto";
      let { monto, usd } = leido;
      if (usd < 0) {
        tipo = "Gasto";
        monto = -monto;
        usd = -usd;
        revisar.push("era negativo en la planilla: se cargó como egreso, confirmar con Manuela");
      }
      const color = colorDe(cel);
      let banco =
        leido.moneda === "USD"
          ? "Efectivo USD"
          : leido.moneda === "Bolívares"
            ? "Efectivo Bs"
            : "Efectivo Pesos";
      if (color === "00B0F0" && leido.moneda === "USD") banco = "Binance";
      let fechaMov = finDeMes;
      let desc = `${header} (sin comentario en la planilla)`;
      let mens = "";
      const comentario = (cel.c ?? []).map((x) => x.t).join("\n");
      if (comentario) {
        const cm = leerComentario(comentario, mes, ultimo);
        if (cm.dia)
          fechaMov = `${String(cm.dia).padStart(2, "0")}/${String(mes).padStart(2, "0")}/${anio}`;
        else revisar.push("el comentario no trae el día: quedó el último del mes");
        desc = cm.desc || desc;
        const ms = mesesEn(cm.desc, anio);
        mens = ms.length
          ? etiquetaMes(ms.reduce((a, b) => (b.anio * 12 + b.mes > a.anio * 12 + a.mes ? b : a)))
          : "";
        if (cm.banco && !(cm.banco === "Binance" && leido.moneda !== "USD")) banco = cm.banco;
        if (cuota && tipo === "Ingreso" && !mens)
          revisar.push("el comentario no dice qué mes paga");
      } else {
        revisar.push("celda sin comentario en la planilla");
      }
      if (color && color !== "FFFF00" && color !== "00B0F0")
        revisar.push(`celda con color ${color} en la planilla`);
      if (tipo === "Ingreso") q.ingreso += usd;
      else q.egreso += usd;

      const base = {
        mes: MESES[mes - 1]!,
        tipo,
        categoria: cat,
        moneda: leido.moneda,
        tasa: leido.tasa,
        banco,
        celda: `${hoja} ${ref}`,
      };

      // Varias personas o varios meses -> una fila por persona y por mes.
      const partes =
        comentario && cuota && tipo === "Ingreso"
          ? repartir(desc, usd, leido, anio, nombresIntegrantes, reglas)
          : null;
      if (partes) {
        const varias = new Set(partes.map((p) => p.nombre)).size > 1;
        const aviso = `repartido de un pago de ${usd.toFixed(2)} $ (${partes.length} filas): confirmar`;
        partes.forEach((p, i) => {
          filas.push({
            ...base,
            fecha: fechaMov,
            // Con varias personas la descripción no lleva los otros nombres: si
            // los llevara, Solvencias vería empate y no se lo abonaría a nadie.
            descripcion: varias
              ? `${p.nombre} · c/s ${p.mens} · parte ${i + 1} de ${partes.length} de un pago conjunto (planilla ${hoja} ${ref})`
              : `${p.nombre} · ${desc} (parte ${i + 1} de ${partes.length})`,
            mensualidad: p.mens,
            monto: Math.round(((monto * p.usd) / usd) * 100) / 100,
            montoUsd: p.usd,
            revisar: capital([...revisar, aviso].join("; ")),
          });
        });
        continue;
      }

      if (comentario && tipo === "Ingreso") {
        let { nombre, empate } = buscarPersona(desc, nombresIntegrantes);
        const pd = palabras(desc);
        for (const r of porMoneda) {
          const hay = (w: string) => pd.some((x) => parecida(x, w));
          if (r.todas.every(hay) && (!r.alguna?.length || r.alguna.some(hay))) {
            nombre = leido.moneda === "Bolívares" ? r.bolivares : r.otra;
            empate = [];
          }
        }
        if (nombre) desc = `${nombre} · ${desc}`;
        else if (cuota)
          revisar.push(
            empate.length
              ? `pago de varias personas o nombre ambiguo (${empate.join(" / ")}): asignar a mano`
              : "el nombre no está en la lista de integrantes",
          );
      }
      filas.push({
        ...base,
        fecha: fechaMov,
        descripcion: desc,
        mensualidad: cuota ? mens : "",
        monto: Math.round(monto * 100) / 100,
        montoUsd: usd,
        revisar: capital(revisar.join("; ")),
      });
    }
    cuadre.push(q);
  }
  return { hoja, anio, mes, filas, cuadre };
}

const capital = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : "");
