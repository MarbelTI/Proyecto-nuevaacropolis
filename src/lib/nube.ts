import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { supabase } from "./supabase";

/**
 * Piezas comunes para trabajar directo contra Supabase.
 *
 * Desde el 2026-11-04 la nube es la ÚNICA fuente de los datos: no hay copia en
 * el navegador ni botones de subir/bajar. Lo que ve una persona es lo que ven
 * todas, y lo que se borra se borra para todas. Ver
 * openspec/changes/todo-en-la-nube/.
 */

export async function getAccessToken(): Promise<string | undefined> {
  try {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? undefined;
  } catch {
    return undefined;
  }
}

/** Id del usuario con sesión, o null. Cambia al entrar o salir. */
export function useSesionId(): string | null {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    let vivo = true;
    supabase.auth
      .getSession()
      .then(({ data }) => vivo && setId(data.session?.user.id ?? null))
      .catch(() => {});
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setId(s?.user.id ?? null));
    return () => {
      vivo = false;
      data.subscription.unsubscribe();
    };
  }, []);
  return id;
}

/** Cada cuánto se mira si otra persona cambió algo. */
export const REFRESCO_MS = 20_000;

/**
 * Llama a `fn` cada `ms` y cuando la pestaña vuelve a primer plano. No corre
 * con la pestaña oculta: nadie la está mirando y gasta cuota de Supabase.
 */
export function useRefresco(activo: boolean, fn: () => void, ms = REFRESCO_MS) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!activo || typeof window === "undefined") return;
    const tick = () => {
      if (document.visibilityState === "visible") ref.current();
    };
    const t = window.setInterval(tick, ms);
    window.addEventListener("focus", tick);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("focus", tick);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [activo, ms]);
}

/**
 * Mantiene un estado de React como espejo de un dato de la nube.
 *
 *  - Al haber sesión, baja el valor y lo pone en pantalla.
 *  - Cada cambio local se guarda solo, medio segundo después (agrupa los
 *    cambios seguidos: escribir un nombre no son veinte guardados).
 *  - Cada `REFRESCO_MS` vuelve a bajar el valor; si otra persona lo cambió y
 *    aquí no hay nada a medio guardar, se reemplaza.
 *  - Si guardar falla, se avisa y se vuelve a bajar lo que de verdad hay en la
 *    nube: la pantalla nunca muestra como guardado algo que no lo está.
 *
 * Para datos de "una pieza" (listas de configuración, tasas, alumnos,
 * asistencias). Las transacciones tienen su propio hook, fila por fila y con
 * bloqueo optimista, porque ahí sí importa no pisar el cambio de otra persona.
 */
export function useEspejoNube<T>(opts: {
  nombre: string;
  sesionId: string | null;
  valor: T;
  aplicarRemoto: (v: T) => void;
  /** null = no se pudo leer (sin permiso, sin red). */
  cargar: (token: string) => Promise<T | null>;
  /** Devuelve un mensaje de error, o null si salió bien. */
  guardar: (anterior: T, nuevo: T, token: string) => Promise<string | null>;
  puedeGuardar: boolean;
  /**
   * Al primer arranque, con lo que hay en la nube: si devuelve algo, se usa
   * eso y se guarda (para subir una sola vez lo que había en este equipo antes
   * del cambio a nube directa).
   */
  primeraCarga?: (remoto: T) => T | null;
}): { listo: boolean } {
  const [listo, setListo] = useState(false);
  const snap = useRef<{ json: string; valor: T } | null>(null);
  const timer = useRef<number | null>(null);
  const guardando = useRef(false);
  const o = useRef(opts);
  o.current = opts;

  const recargar = async (forzar: boolean) => {
    const token = await getAccessToken();
    if (!token) return;
    const remoto = await o.current.cargar(token).catch(() => null);
    if (remoto == null) return;
    const json = JSON.stringify(remoto);
    if (!forzar) {
      // Hay un cambio local esperando a guardarse: no se le pisa.
      if (guardando.current || timer.current != null) return;
      if (
        o.current.puedeGuardar &&
        snap.current &&
        JSON.stringify(o.current.valor) !== snap.current.json
      )
        return;
      if (snap.current?.json === json) return;
    }
    snap.current = { json, valor: remoto };
    o.current.aplicarRemoto(remoto);
  };

  // Carga inicial (y al cambiar de usuario).
  useEffect(() => {
    setListo(false);
    snap.current = null;
    if (!opts.sesionId) return;
    let vivo = true;
    (async () => {
      const token = await getAccessToken();
      if (!token || !vivo) return;
      const remoto = await o.current.cargar(token).catch(() => null);
      if (!vivo || remoto == null) return;
      snap.current = { json: JSON.stringify(remoto), valor: remoto };
      o.current.aplicarRemoto(remoto);
      const migrado = o.current.puedeGuardar ? o.current.primeraCarga?.(remoto) : null;
      if (migrado != null) o.current.aplicarRemoto(migrado); // el efecto de abajo lo guarda
      setListo(true);
    })();
    return () => {
      vivo = false;
    };
  }, [opts.sesionId]);

  // Guardado automático de los cambios locales.
  useEffect(() => {
    if (!listo || !snap.current) return;
    const json = JSON.stringify(opts.valor);
    if (json === snap.current.json) return;
    if (!opts.puedeGuardar) return;
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(async () => {
      timer.current = null;
      const anterior = snap.current;
      const nuevo = o.current.valor;
      const nuevoJson = JSON.stringify(nuevo);
      if (!anterior || nuevoJson === anterior.json) return;
      guardando.current = true;
      try {
        const token = await getAccessToken();
        const error = token
          ? await o.current.guardar(anterior.valor, nuevo, token).catch((e) => String(e))
          : "La sesión venció. Vuelve a entrar.";
        if (error) {
          toast.error(`${o.current.nombre}: no se guardó en la nube (${error}).`);
          await recargar(true);
        } else {
          snap.current = { json: nuevoJson, valor: nuevo };
        }
      } finally {
        guardando.current = false;
      }
    }, 600);
  }, [opts.valor, listo, opts.puedeGuardar]);

  useRefresco(listo, () => void recargar(false));

  return { listo };
}
