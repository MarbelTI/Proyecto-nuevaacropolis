import { useEffect, useState } from "react";
import { toast } from "sonner";
import { cargarConfig, guardarConfig, type ClaveConfig } from "./api/config.functions";
import { getAccessToken, useRefresco, useSesionId } from "./nube";

/**
 * Configuración compartida en la nube (tabla `app_config`): categorías,
 * bancos, aulas, plantillas de WhatsApp, alias y descartes de préstamos.
 *
 * Un solo almacén para toda la página: se baja todo de una vez y cada pantalla
 * se suscribe a su clave. Guardar es inmediato (no hay "subir a nube").
 */
type Store = {
  valores: Record<string, unknown>;
  cargado: boolean;
  enCurso: Promise<void> | null;
  ultimo: number;
  subs: Set<() => void>;
};
const store: Store = { valores: {}, cargado: false, enCurso: null, ultimo: 0, subs: new Set() };
const avisar = () => store.subs.forEach((f) => f());

async function refrescar(forzar = false): Promise<void> {
  if (store.enCurso) return store.enCurso;
  if (!forzar && Date.now() - store.ultimo < 5000) return;
  store.enCurso = (async () => {
    try {
      const accessToken = await getAccessToken();
      if (!accessToken) return;
      const res = await cargarConfig({ data: { accessToken } });
      if (!res.ok) return;
      store.ultimo = Date.now();
      const antes = JSON.stringify(store.valores);
      store.valores = JSON.parse(res.valores) as Record<string, unknown>;
      const primera = !store.cargado;
      store.cargado = true;
      if (primera || antes !== JSON.stringify(store.valores)) avisar();
    } catch {
      // Sin red: se queda lo que hay en pantalla y se reintenta en el próximo ciclo.
    } finally {
      store.enCurso = null;
    }
  })();
  return store.enCurso;
}

async function guardar(clave: ClaveConfig, valor: unknown, silencioso = false): Promise<boolean> {
  store.valores = { ...store.valores, [clave]: valor };
  avisar();
  try {
    const accessToken = await getAccessToken();
    const res = await guardarConfig({ data: { clave, valor, accessToken } });
    if (res.ok) return true;
    if (!silencioso) toast.error(`No se guardó en la nube: ${res.error}`);
  } catch {
    if (!silencioso) toast.error("Sin conexión: el cambio no se guardó.");
  }
  await refrescar(true);
  return false;
}

/** Lo que había en este navegador antes del cambio a nube directa. */
function leerLocal(key: string): unknown {
  if (typeof window === "undefined") return undefined;
  try {
    const v = localStorage.getItem(key);
    return v ? JSON.parse(v) : undefined;
  } catch {
    return undefined;
  }
}

const migradas = new Set<string>();

export function useConfigNube<T>(
  clave: ClaveConfig,
  defecto: T,
  opciones: {
    /** Clave de localStorage vieja: si la nube no tiene esta clave, se sube lo local una vez. */
    legado?: string;
    normalizar?: (v: unknown) => T;
  } = {},
): [T, (next: T) => void] {
  const sesionId = useSesionId();
  const [, forzar] = useState(0);

  useEffect(() => {
    const f = () => forzar((n) => n + 1);
    store.subs.add(f);
    return () => {
      store.subs.delete(f);
    };
  }, []);

  useEffect(() => {
    if (sesionId) void refrescar(true);
  }, [sesionId]);

  useRefresco(!!sesionId, () => void refrescar());

  // Migración única: la nube no tiene esta clave pero este equipo sí la tenía.
  useEffect(() => {
    if (!store.cargado || !opciones.legado || migradas.has(clave)) return;
    migradas.add(clave);
    if (clave in store.valores) return;
    const local = leerLocal(opciones.legado);
    if (local !== undefined) void guardar(clave, local, true);
  });

  const crudo = clave in store.valores ? store.valores[clave] : undefined;
  let valor: T = defecto;
  if (crudo !== undefined && crudo !== null) {
    // Misma referencia mientras el dato no cambie: si `normalizar` armara un
    // arreglo nuevo en cada render, los useEffect que dependen de él no
    // pararían de dispararse.
    const c = cache.get(clave);
    if (c && c.crudo === crudo) valor = c.valor as T;
    else {
      valor = opciones.normalizar ? opciones.normalizar(crudo) : (crudo as T);
      cache.set(clave, { crudo, valor });
    }
  }
  return [valor, (next: T) => void guardar(clave, next)];
}

const cache = new Map<string, { crudo: unknown; valor: unknown }>();

/** Lectura suelta (fuera de React). Devuelve lo último que se bajó de la nube. */
export function leerConfig<T>(clave: ClaveConfig): T | undefined {
  return store.valores[clave] as T | undefined;
}
