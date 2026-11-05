import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  loadTransactionsFromSupabase,
  syncTransactionsToSupabase,
  actualizarTransaccionEnNube,
  eliminarTransaccionesEnNube,
  huellaTransacciones,
  syncBcvRatesToSupabase,
  loadBcvRatesFromSupabase,
  eliminarTasasBcvEnNube,
} from "./api/transactions.functions";
import {
  syncStudentsToSupabase,
  loadStudentsFromSupabase,
  eliminarAlumnosEnNube,
} from "./api/students.functions";
import { getAccessToken, useEspejoNube, useRefresco, useSesionId } from "./nube";
import { useConfigNube } from "./config-store";
import {
  AULAS_DEFAULT,
  CATEGORIAS_GASTO,
  CATEGORIAS_INGRESO,
  type Actividad,
  type Condicion,
  type CuotaOverrideTemporal,
} from "./students-data";
import { nuevoId } from "./utils";

// Claves de localStorage de ANTES del cambio a nube directa (2026-11-04). Ya no
// se escribe en ellas: solo se leen una vez para subir a la nube lo que un
// equipo tuviera y nunca llegó a subirse.
const K_ING = "lector_ocr_ingresos";
const K_GAS = "lector_ocr_gastos";
const K_BNC = "lector_ocr_bancos";
const K_STU = "lector_ocr_alumnos_v3";
const K_AULAS = "lector_ocr_aulas";
const K_TX = "lector_ocr_transacciones_v1";
const K_BCV = "lector_ocr_bcv_v1";
const K_TX_LEGADO_RESUELTO = "lector_ocr_transacciones_legado_resuelto";

// Los opcionales se declaran `?: T | undefined` y no solo `?: T`.
//
// Con exactOptionalPropertyTypes (ver tsconfig.strict.json), `?: string`
// significa "o está con un valor, o no está la clave" — y escribir
// `{ telefono: undefined }` pasa a ser un error. Este código hace eso a
// propósito en todas partes: `celda()` del importador devuelve undefined para
// decir "no toques esto", y los formularios ponen undefined para vaciar un
// campo. Añadir `| undefined` es declarar lo que el código ya hace, no relajar
// la comprobación: los campos siguen siendo opcionales y hay que comprobarlos
// antes de usarlos.
export type Student = {
  id?: string | undefined;
  nombre: string;
  aulas: string[];
  condicion?: Condicion | undefined;
  actividad?: Actividad | undefined;
  celador?: boolean | undefined;
  cuotaOverride?: number | undefined;
  cuotaOverridesTemporales?: CuotaOverrideTemporal[] | undefined;
  telefono?: string | undefined;
  fechaIngreso?: string | undefined;
  // Datos de "Ficha" (control de estudio) — solo celador_estudios/super_admin
  // los ven completos; finanzas/celador reciben una vista sin estos campos.
  cedula?: string | undefined;
  correo?: string | undefined;
  direccion?: string | undefined;
  redesSociales?: string | undefined;
  ocupacion?: string | undefined;
  habilidades?: string | undefined;
  gradoParticipacion?: string | undefined;
  fechaMiembro?: string | undefined;
  fechaFfvv?: string | undefined;
  sede?: string | undefined;
  instructor?: string | undefined;
  celadorNombre?: string | undefined;
  horario?: string | undefined;
  materias?: string | undefined;
};

export type Transaction = {
  id: string;
  fecha: string; // dd/mm/yyyy
  mes: string;
  tipo: "Ingreso" | "Gasto" | "";
  categoria: string;
  descripcion: string;
  mensualidad: string;
  moneda: "USD" | "Bolívares" | "Pesos" | "";
  monto: number;
  tasa: number | null;
  montoUsd: number;
  banco: string;
  /** Nota de revisión pendiente; vacío = sin marcar. */
  revisar: string;
  /** Posición dentro del mismo día (flechas arriba/abajo). La pone el hook. */
  orden?: number | undefined;
};

/**
 * Tasas BCV de una fecha: bolívares por dólar y/o por euro. Ambas son
 * opcionales por separado — una fecha puede tener solo una de las dos (ej.
 * carga manual de solo la tasa euro para una fecha que aún no tiene dólar).
 */
export type BcvRateEntry = { dolar?: number; euro?: number };
/** Mapa fecha ISO (YYYY-MM-DD) -> tasas BCV de esa fecha. */
export type BcvRates = Record<string, BcvRateEntry>;

// Los datos viejos de localStorage guardaban directamente el número de la
// tasa dólar (`Record<string, number>`): se envuelven como `{ dolar }`.
function normalizeBcvRates(raw: Record<string, unknown>): BcvRates {
  const out: BcvRates = {};
  for (const [iso, v] of Object.entries(raw)) {
    if (typeof v === "number") out[iso] = { dolar: v };
    else if (v && typeof v === "object") {
      const entry = v as BcvRateEntry;
      if (typeof entry.dolar === "number" || typeof entry.euro === "number") out[iso] = entry;
    }
  }
  return out;
}

function leerLocal<T>(key: string): T | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : undefined;
  } catch {
    return undefined;
  }
}

const puedeFinanzas = (rol?: string) => rol === "super_admin" || rol === "finanzas";
const puedeAlumnos = (rol?: string) =>
  rol === "super_admin" || rol === "finanzas" || rol === "celador_estudios";

// ==================== Listas de configuración (nube) ====================

const BANCOS_DEFAULT = [
  "Efectivo USD",
  "Efectivo Bs",
  "Binance",
  "Bancolombia",
  "Bco Venezuela",
  "Bco Mercantil",
  "Bco Provincial",
  "Pago Móvil",
];
const DEF_ING: string[] = [...CATEGORIAS_INGRESO];
const DEF_GAS: string[] = [...CATEGORIAS_GASTO];

const comoLista = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

export function useEditableList(
  kind: "ingresos" | "gastos" | "bancos",
): [string[], (next: string[]) => void] {
  const ing = useConfigNube<string[]>("categorias_ingreso", DEF_ING, {
    legado: K_ING,
    normalizar: comoLista,
  });
  const gas = useConfigNube<string[]>("categorias_gasto", DEF_GAS, {
    legado: K_GAS,
    normalizar: comoLista,
  });
  const bnc = useConfigNube<string[]>("bancos", BANCOS_DEFAULT, {
    legado: K_BNC,
    normalizar: comoLista,
  });
  return kind === "ingresos" ? ing : kind === "gastos" ? gas : bnc;
}

const normalizarAulas = (v: unknown): string[] =>
  // Las aulas nuevas por defecto siempre están incluidas.
  Array.from(new Set([...comoLista(v), ...AULAS_DEFAULT]));

export function useEditableAulas(): [string[], (next: string[]) => void] {
  return useConfigNube<string[]>("aulas", AULAS_DEFAULT, {
    legado: K_AULAS,
    normalizar: normalizarAulas,
  });
}

// ==================== Alumnos (nube) ====================

/** Igualdad de contenido de un alumno, para no reescribir filas que no cambiaron. */
const mismoAlumno = (a: Student, b: Student) => JSON.stringify(a) === JSON.stringify(b);

export function useEditableStudents(rol?: string): [Student[], (next: Student[]) => void] {
  const sesionId = useSesionId();
  const [items, setItems] = useState<Student[]>([]);

  useEspejoNube<Student[]>({
    nombre: "Alumnos",
    sesionId,
    valor: items,
    aplicarRemoto: setItems,
    puedeGuardar: puedeAlumnos(rol),
    cargar: async (accessToken) => {
      const res = await loadStudentsFromSupabase({ data: { accessToken } });
      return res.ok ? (res.data as Student[]) : null;
    },
    guardar: async (anterior, nuevo, accessToken) => {
      const prev = new Map(anterior.map((s) => [s.id, s]));
      const cambiados = nuevo.filter((s) => {
        const p = prev.get(s.id);
        return !p || !mismoAlumno(p, s);
      });
      const vivos = new Set(nuevo.map((s) => s.id));
      const quitados = anterior.filter((s) => s.id && !vivos.has(s.id)).map((s) => s.id!);
      if (cambiados.length) {
        const r = await syncStudentsToSupabase({
          data: { students: cambiados as (Student & { id: string })[], accessToken },
        });
        if (!r.ok) return r.error ?? "error";
      }
      if (quitados.length) {
        const r = await eliminarAlumnosEnNube({ data: { ids: quitados, accessToken } });
        if (!r.ok) return r.error ?? "error";
      }
      return null;
    },
    // Si la nube no tiene ningún alumno pero este equipo sí, se suben.
    primeraCarga: (remoto) => {
      if (remoto.length) return null;
      const local = leerLocal<Student[]>(K_STU);
      return local?.length ? local.map((s) => (s.id ? s : { ...s, id: nuevoId() })) : null;
    },
  });

  // Todo alumno nuevo nace con id: es la clave con la que se guarda en la nube.
  const setter = (next: Student[]) =>
    setItems(next.map((s) => (s.id ? s : { ...s, id: nuevoId() })));
  return [items, setter];
}

// ==================== Transacciones (nube, fila por fila) ====================

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function filaATransaccion(r: any): Transaction {
  return {
    id: r.id,
    fecha: r.fecha,
    mes: r.mes,
    tipo: r.tipo,
    categoria: r.categoria,
    descripcion: r.descripcion,
    mensualidad: r.mensualidad,
    moneda: r.moneda,
    monto: Number(r.monto),
    tasa: r.tasa != null ? Number(r.tasa) : null,
    montoUsd: Number(r.monto_usd),
    banco: r.banco,
    revisar: r.revisar ?? "",
    orden: r.orden ?? 0,
  };
}

const fechaSortKey = (t: Transaction) => {
  const [d, m, y] = t.fecha.split("/");
  return `${y}-${m}-${d}`;
};

/** Orden cronológico; dentro del mismo día, el que se fijó con las flechas. */
function ordenar(list: Transaction[]): Transaction[] {
  return [...list].sort(
    (a, b) => fechaSortKey(a).localeCompare(fechaSortKey(b)) || (a.orden ?? 0) - (b.orden ?? 0),
  );
}

/**
 * Fija `orden` según la posición en la lista. Se ordena SOLO por fecha (sort
 * estable) para respetar el orden en que vienen dentro de cada día: así es
 * como las flechas expresan "este va antes que aquel".
 */
function renumerarPorDia(list: Transaction[]): Transaction[] {
  const porFecha = [...list].sort((a, b) => fechaSortKey(a).localeCompare(fechaSortKey(b)));
  const contador = new Map<string, number>();
  return porFecha.map((t) => {
    const n = contador.get(t.fecha) ?? 0;
    contador.set(t.fecha, n + 1);
    return t.orden === n ? t : { ...t, orden: n };
  });
}

export function useTransactions(rol?: string): {
  list: Transaction[];
  append: (rows: Omit<Transaction, "id">[]) => void;
  update: <K extends keyof Transaction>(id: string, field: K, value: Transaction[K]) => void;
  replace: (id: string, transaction: Transaction) => void;
  /** Reemplaza la lista completa (correcciones en lote, reordenar, restaurar): guarda la diferencia. */
  replaceAll: (rows: Transaction[]) => void;
  remove: (id: string) => void;
  removeMany: (ids: Set<string>) => void;
  duplicateAfter: (id: string) => void;
  /** Cargando la lista desde Supabase la primera vez. */
  cargandoDeNube: boolean;
  /** Movimientos que este equipo tenía guardados y que no están en la nube. */
  huerfanasLocales: Transaction[];
  resolverHuerfanas: (subir: boolean) => void;
  /** Importación que reemplaza meses: guarda lo nuevo y, solo si salió bien, borra lo viejo. */
  reemplazarConNuevas: (
    rows: Omit<Transaction, "id">[],
    idsViejos: Set<string>,
  ) => Promise<boolean>;
} {
  const sesionId = useSesionId();
  const [list, setList] = useState<Transaction[]>([]);
  const [cargandoDeNube, setCargando] = useState(false);
  const [huerfanas, setHuerfanas] = useState<Transaction[]>([]);
  // `updated_at` que trajo Supabase por fila: es la base del bloqueo optimista.
  const meta = useRef<Record<string, string>>({});
  const listRef = useRef<Transaction[]>([]);
  listRef.current = list;
  const enVuelo = useRef(0);
  const huella = useRef("");
  const escribe = puedeFinanzas(rol);

  const aplicar = (next: Transaction[]) => {
    listRef.current = next;
    setList(next);
  };

  const recargar = async (motivo?: string) => {
    const accessToken = await getAccessToken();
    if (!accessToken) return;
    const res = await loadTransactionsFromSupabase({ data: { accessToken } });
    if (!res.ok) {
      if (motivo) toast.error(`No se pudo leer la nube: ${res.error}`);
      return;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const filas = res.data as any[];
    const m: Record<string, string> = {};
    for (const r of filas) m[r.id] = r.updated_at;
    meta.current = m;
    aplicar(ordenar(filas.map(filaATransaccion)));
    const h = await huellaTransacciones({ data: { accessToken } }).catch(() => null);
    if (h?.ok) huella.current = h.huella;
    return filas;
  };

  // Primera carga, y al cambiar de usuario.
  useEffect(() => {
    aplicar([]);
    meta.current = {};
    if (!sesionId) return;
    let vivo = true;
    setCargando(true);
    recargar("inicio")
      .then((filas) => {
        if (!vivo || !filas || !escribe) return;
        // Lo que este equipo tenía guardado antes del cambio a nube directa y
        // nunca llegó a la nube. No se sube solo: puede ser algo que otra
        // persona ya borró a propósito. Se muestra y decide quien lo ve.
        if (leerLocal<string>(K_TX_LEGADO_RESUELTO)) return;
        const local = leerLocal<Transaction[]>(K_TX) ?? [];
        const enNube = new Set(filas.map((r) => r.id as string));
        const faltan = local.filter((t) => t && t.id && !enNube.has(t.id));
        if (faltan.length) setHuerfanas(faltan);
        else localStorage.setItem(K_TX_LEGADO_RESUELTO, "1");
      })
      .finally(() => vivo && setCargando(false));
    return () => {
      vivo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sesionId]);

  // Ver lo que hacen los demás: se consulta la huella y solo si cambió se baja todo.
  useRefresco(!!sesionId, async () => {
    if (enVuelo.current > 0) return;
    const accessToken = await getAccessToken();
    if (!accessToken) return;
    const h = await huellaTransacciones({ data: { accessToken } }).catch(() => null);
    if (!h?.ok || h.huella === huella.current || enVuelo.current > 0) return;
    await recargar();
  });

  /** Ejecuta una escritura; si falla, avisa y vuelve a mostrar lo que hay en la nube. */
  /** Devuelve true si se guardó. */
  const escribir = async (accion: (token: string) => Promise<string | null>): Promise<boolean> => {
    if (!escribe) {
      toast.error("Tu rol solo puede ver las transacciones.");
      await recargar();
      return false;
    }
    enVuelo.current++;
    try {
      const token = await getAccessToken();
      const error = token ? await accion(token).catch(() => "sin conexión") : "la sesión venció";
      if (error) {
        toast.error(`No se guardó: ${error}. Se muestra lo que hay en la nube.`, {
          duration: 8000,
        });
        await recargar();
        return false;
      }
      return true;
    } finally {
      enVuelo.current--;
    }
  };

  const guardarFilas = (filas: Transaction[]) =>
    escribir(async (accessToken) => {
      if (!filas.length) return null;
      const r = await syncTransactionsToSupabase({ data: { transactions: filas, accessToken } });
      if (!r.ok) {
        // Se sube en tandas de 500: si falló una tanda, las anteriores ya
        // entraron. Se quitan para que no quede una carga a medias.
        await eliminarTransaccionesEnNube({
          data: { ids: filas.map((t) => t.id), accessToken },
        }).catch(() => null);
        return r.error ?? "error";
      }
      Object.assign(meta.current, r.updatedAt ?? {});
      return null;
    });

  const borrarFilas = (ids: string[]) =>
    escribir(async (accessToken) => {
      if (!ids.length) return null;
      const r = await eliminarTransaccionesEnNube({ data: { ids, accessToken } });
      if (!r.ok) return r.error;
      for (const id of ids) delete meta.current[id];
      return null;
    });

  /** Edición de UNA fila con bloqueo optimista: si otra persona la cambió antes, no se pisa. */
  const guardarUna = (t: Transaction) =>
    escribir(async (accessToken) => {
      const esperado = meta.current[t.id];
      if (!esperado) {
        const r = await syncTransactionsToSupabase({ data: { transactions: [t], accessToken } });
        if (!r.ok) return r.error ?? "error";
        Object.assign(meta.current, r.updatedAt ?? {});
        return null;
      }
      const r = await actualizarTransaccionEnNube({
        data: { transaction: t, expectedUpdatedAt: esperado, accessToken },
      });
      if (r.ok) {
        meta.current[t.id] = r.updatedAt;
        return null;
      }
      if ("conflict" in r && r.conflict) {
        return `"${t.descripcion || "esa transacción"}" la cambió otra persona hace un momento — revisa y repite tu cambio`;
      }
      return "error" in r ? r.error : "error";
    });

  const conOrdenNuevo = (base: Transaction[], nuevas: Transaction[]) => {
    const max = new Map<string, number>();
    for (const t of base) max.set(t.fecha, Math.max(max.get(t.fecha) ?? -1, t.orden ?? 0));
    return nuevas.map((t) => {
      const n = (max.get(t.fecha) ?? -1) + 1;
      max.set(t.fecha, n);
      return { ...t, orden: n };
    });
  };

  return {
    list,
    append: (rows) => {
      const base = listRef.current;
      const nuevas = conOrdenNuevo(
        base,
        rows.map((r) => ({ ...r, id: nuevoId() })),
      );
      aplicar(ordenar([...base, ...nuevas]));
      void guardarFilas(nuevas);
    },
    update: (id, field, value) => {
      let cambiada: Transaction | undefined;
      const next = listRef.current.map((r) => {
        if (r.id !== id) return r;
        cambiada = { ...r, [field]: value };
        return cambiada;
      });
      if (!cambiada) return;
      aplicar(ordenar(next));
      void guardarUna(cambiada);
    },
    replace: (id, transaction) => {
      aplicar(ordenar(listRef.current.map((r) => (r.id === id ? transaction : r))));
      void guardarUna(transaction);
    },
    replaceAll: (rows) => {
      const prev = new Map(listRef.current.map((t) => [t.id, t]));
      const next = renumerarPorDia(rows);
      const vivos = new Set(next.map((t) => t.id));
      const cambiadas = next.filter((t) => {
        const p = prev.get(t.id);
        return !p || JSON.stringify(p) !== JSON.stringify(t);
      });
      const borradas = [...prev.keys()].filter((id) => !vivos.has(id));
      aplicar(ordenar(next));
      void guardarFilas(cambiadas);
      void borrarFilas(borradas);
    },
    remove: (id) => {
      aplicar(listRef.current.filter((r) => r.id !== id));
      void borrarFilas([id]);
    },
    removeMany: (ids) => {
      aplicar(listRef.current.filter((r) => !ids.has(r.id)));
      void borrarFilas([...ids]);
    },
    duplicateAfter: (id) => {
      const arr = [...listRef.current];
      const idx = arr.findIndex((r) => r.id === id);
      const orig = arr[idx];
      if (!orig) return;
      arr.splice(idx + 1, 0, { ...orig, id: nuevoId() });
      const prev = new Map(listRef.current.map((t) => [t.id, t]));
      const next = renumerarPorDia(arr);
      const cambiadas = next.filter((t) => {
        const p = prev.get(t.id);
        return !p || p.orden !== t.orden;
      });
      aplicar(ordenar(next));
      void guardarFilas(cambiadas);
    },
    cargandoDeNube,
    huerfanasLocales: huerfanas,
    reemplazarConNuevas: async (rows, idsViejos) => {
      // PRIMERO se guarda lo nuevo y SOLO si entró completo se borra lo viejo.
      // Al revés (como estaba), un error al guardar dejaba los meses vacíos.
      const base = listRef.current;
      const nuevas = conOrdenNuevo(
        base.filter((t) => !idsViejos.has(t.id)),
        rows.map((r) => ({ ...r, id: nuevoId() })),
      );
      const ok = await guardarFilas(nuevas);
      if (!ok) return false;
      await borrarFilas([...idsViejos]);
      await recargar();
      return true;
    },
    resolverHuerfanas: (subir) => {
      const filas = huerfanas;
      setHuerfanas([]);
      localStorage.setItem(K_TX_LEGADO_RESUELTO, "1");
      if (!subir || !filas.length) return;
      const nuevas = conOrdenNuevo(
        listRef.current,
        filas.map((t) => ({ ...t, revisar: t.revisar ?? "" })),
      );
      aplicar(ordenar([...listRef.current, ...nuevas]));
      void guardarFilas(nuevas);
    },
  };
}

// ==================== Tasas BCV (nube) ====================

export function useBcvRates(rol?: string): {
  rates: BcvRates;
  /**
   * Vista derivada de solo la tasa dólar, en el formato de antes de este
   * cambio (`Record<string, number>`). Existe para que las pantallas que
   * todavía solo convierten con el dólar (Dashboard, Resumen, Calculadora,
   * la carga masiva desde Excel) sigan funcionando sin tocar su código.
   */
  ratesDolar: Record<string, number>;
  /**
   * Igual que `ratesDolar` pero para la tasa euro. La usan las pantallas que
   * sugieren tasa por transacción (edición manual, OCR) para Bolívares desde
   * el 24/06/2026 en adelante en filas de Ingreso.
   */
  ratesEuro: Record<string, number>;
  merge: (next: BcvRates) => void;
  set: (isoDate: string, partial: { dolar?: number; euro?: number }) => void;
  clean: (predicate: (isoDate: string) => boolean) => void;
} {
  const sesionId = useSesionId();
  const [rates, setRates] = useState<BcvRates>({});
  const escribe = puedeFinanzas(rol);

  useEspejoNube<BcvRates>({
    nombre: "Tasas BCV",
    sesionId,
    valor: rates,
    // Quien no puede escribir conserva las tasas que bajó del BCV en esta
    // sesión (la del día en el encabezado): si se le reemplazaran por las de
    // la nube, volvería a pedirla al BCV en cada refresco.
    aplicarRemoto: (remoto) => setRates((prev) => (escribe ? remoto : { ...prev, ...remoto })),
    puedeGuardar: escribe,
    cargar: async (accessToken) => {
      const res = await loadBcvRatesFromSupabase({ data: { accessToken } });
      return res.ok ? (res.data as BcvRates) : null;
    },
    guardar: async (anterior, nuevo, accessToken) => {
      const cambiadas = Object.entries(nuevo)
        .filter(([iso, r]) => JSON.stringify(anterior[iso]) !== JSON.stringify(r))
        .filter(([, r]) => r.dolar != null || r.euro != null)
        .map(([isoDate, r]) => ({
          isoDate,
          rate: r.dolar ?? null,
          ...(r.euro != null ? { rateEuro: r.euro } : {}),
        }));
      const quitadas = Object.keys(anterior).filter((iso) => !(iso in nuevo));
      if (cambiadas.length) {
        const r = await syncBcvRatesToSupabase({ data: { rates: cambiadas, accessToken } });
        if (!r.ok) return r.error ?? "error";
      }
      if (quitadas.length) {
        const r = await eliminarTasasBcvEnNube({ data: { isoDates: quitadas, accessToken } });
        if (!r.ok) return r.error;
      }
      return null;
    },
    // Las fechas que este equipo tenía y la nube no: se suben (son datos del
    // BCV, no hay nada que alguien haya querido borrar).
    primeraCarga: (remoto) => {
      const local = normalizeBcvRates(leerLocal<Record<string, unknown>>(K_BCV) ?? {});
      const faltan = Object.keys(local).filter((iso) => !(iso in remoto));
      if (!faltan.length) return null;
      const out = { ...remoto };
      for (const iso of faltan) out[iso] = local[iso]!;
      return out;
    },
  });

  const ratesDolar = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [iso, entry] of Object.entries(rates)) {
      if (entry.dolar != null) out[iso] = entry.dolar;
    }
    return out;
  }, [rates]);
  const ratesEuro = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [iso, entry] of Object.entries(rates)) {
      if (entry.euro != null) out[iso] = entry.euro;
    }
    return out;
  }, [rates]);
  return {
    rates,
    ratesDolar,
    ratesEuro,
    // Merge por fecha: si `next` trae solo `euro` para una fecha que ya tenía
    // `dolar` guardado (o viceversa), se combinan en vez de pisarse.
    merge: (next) => {
      setRates((prev) => {
        const merged: BcvRates = { ...prev };
        for (const [iso, entry] of Object.entries(next)) {
          merged[iso] = { ...merged[iso], ...entry };
        }
        return merged;
      });
    },
    set: (iso, partial) => {
      setRates((prev) => ({ ...prev, [iso]: { ...prev[iso], ...partial } }));
    },
    clean: (predicate) => {
      setRates((prev) => {
        const next: BcvRates = {};
        for (const [k, v] of Object.entries(prev)) {
          if (!predicate(k)) next[k] = v;
        }
        return next;
      });
    },
  };
}

/**
 * "Huella" de un movimiento, para detectar que ya fue registrado.
 *
 * Compara TODOS los campos visibles: fecha, mes, tipo, categoría,
 * descripción, mensualidad, moneda, banco, monto, tasa y monto en USD.
 *
 * Es importante que estén todos: un alumno puede pagar dos mensualidades
 * distintas el mismo día y por el mismo monto (ene-26 y feb-26). Si se
 * ignorara `mensualidad`, esos dos pagos legítimos se marcarían como
 * repetidos.
 *
 * El texto se normaliza sin tildes, sin mayúsculas y sin espacios de más,
 * para que "José  Pérez" y "jose perez" cuenten como el mismo.
 */
export function firmaTransaccion(t: {
  fecha: string;
  mes?: string;
  tipo: string;
  categoria: string;
  descripcion: string;
  mensualidad?: string;
  moneda: string;
  banco?: string;
  monto: number | string;
  tasa?: number | string | null;
  montoUsd?: number | string;
}): string {
  const texto = (v: unknown) =>
    String(v ?? "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  // Los importes se comparan redondeados a 2 decimales: 170 y 170.004 son el
  // mismo pago, y así no dependemos de cómo se guardó el número.
  const num = (v: unknown) => {
    const n = Number(v);
    return isFinite(n) ? Math.round(n * 100) / 100 : 0;
  };
  return [
    texto(t.fecha),
    texto(t.mes),
    texto(t.tipo),
    texto(t.categoria),
    texto(t.descripcion),
    texto(t.mensualidad),
    texto(t.moneda),
    texto(t.banco),
    num(t.monto),
    num(t.tasa),
    num(t.montoUsd),
  ].join("|");
}

/**
 * Devuelve la tasa BCV del día, o la más cercana anterior si no existe.
 *
 * Opera sobre un mapa fecha->tasa dólar ya reducido a un solo número (ej.
 * `useBcvRates().ratesDolar`), no sobre el mapa completo de dos tasas — el
 * resto de la app (Dashboard, Resumen, Calculadora, OCR, Transacciones)
 * sigue convirtiendo solo con la tasa dólar, sin cambios (ver design.md de
 * add-euro-bcv-rate, Non-Goals).
 */
export function bcvRateFor(rates: Record<string, number>, isoDate: string): number | null {
  const exacta = rates[isoDate];
  if (exacta != null) return exacta;
  let best: number | null = null;
  for (const k of Object.keys(rates).sort()) {
    if (k > isoDate) break;
    best = rates[k] ?? best;
  }
  return best;
}

/**
 * Igual que `bcvRateFor`, pero si la fecha es ANTERIOR a todas las tasas
 * registradas devuelve la primera disponible en vez de null.
 *
 * Se usa al importar movimientos viejos: lo correcto es la tasa vigente ese día
 * (la última publicada antes o en esa fecha), pero si el histórico no llega tan
 * atrás es preferible la tasa más próxima que dejar el movimiento sin convertir.
 * Devuelve también de dónde salió, para poder avisar cuando es aproximada.
 */
export function bcvRateNearest(
  rates: Record<string, number>,
  isoDate: string,
): { rate: number; exacta: boolean } | null {
  const exact = rates[isoDate];
  if (exact != null) return { rate: exact, exacta: true };

  const previa = bcvRateFor(rates, isoDate);
  if (previa != null) return { rate: previa, exacta: false };

  // No hay ninguna tasa anterior: tomar la primera posterior.
  const primera = Object.keys(rates).sort()[0];
  const rate = primera ? rates[primera] : undefined;
  return rate == null ? null : { rate, exacta: false };
}

/**
 * Desde esta fecha los bolívares se reciben a la tasa "Binance" en la
 * práctica — sin fuente oficial ni histórico fijo, así que se usa la tasa
 * Euro del BCV como aproximación (suele ser parecida, a veces incluso más
 * alta). Antes de esta fecha esa práctica no existía: todo se convertía con
 * la tasa dólar.
 */
export const CORTE_TASA_BINANCE_ISO = "2026-06-24";

/**
 * Sugiere la tasa a usar para una transacción en Bolívares, según el tipo:
 * Ingreso -> Euro (aproximación a Binance), Gasto -> dólar BCV. Solo aplica
 * desde `CORTE_TASA_BINANCE_ISO`; antes de esa fecha siempre sugiere la tasa
 * dólar, sin importar el tipo (antes de esa fecha no existía la práctica de
 * recibir a tasa Binance/Euro).
 *
 * Es una SUGERENCIA para precargar el campo, no una regla obligatoria: quien
 * carga la transacción puede cambiarla a mano (hay casos, como pagos
 * puntuales a la tasa del banco, que no siguen el patrón general).
 *
 * Si la tasa "preferida" para el caso no está disponible para esa fecha (ej.
 * falta la tasa euro ese día), cae a la tasa dólar como respaldo en vez de
 * dejar el campo vacío.
 */
export function bcvRateSugerida(
  tipo: string,
  isoDate: string,
  ratesDolar: Record<string, number>,
  ratesEuro: Record<string, number>,
): number | null {
  const usarEuro = tipo === "Ingreso" && isoDate >= CORTE_TASA_BINANCE_ISO;
  if (usarEuro) {
    const euro = bcvRateFor(ratesEuro, isoDate);
    if (euro != null) return euro;
  }
  return bcvRateFor(ratesDolar, isoDate);
}
