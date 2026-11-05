import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { canManageFinanzas, canManageStudents, getSessionUser } from "./auth-guard";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./env";
import { registrarActividad } from "./activity-log";

/**
 * Configuración compartida (tabla `app_config`): las listas que antes vivían
 * en el navegador de cada persona. Cada clave tiene dueño: finanzas no toca
 * las aulas y control de estudio no toca las categorías de dinero.
 */
const CLAVES_FINANZAS = [
  "categorias_ingreso",
  "categorias_gasto",
  "bancos",
  "plantillas_whatsapp",
  "prestamos_alias",
  "prestamos_descartes",
  // Reglas de "Importar Manual" que nombran personas (no van en el código).
  "importar_manual_reglas",
] as const;
const CLAVES_ESTUDIO = ["aulas"] as const;
const CLAVES = [...CLAVES_FINANZAS, ...CLAVES_ESTUDIO] as const;
export type ClaveConfig = (typeof CLAVES)[number];

function puedeEscribir(role: string, clave: ClaveConfig): boolean {
  if ((CLAVES_ESTUDIO as readonly string[]).includes(clave)) return canManageStudents(role);
  return canManageFinanzas(role);
}

async function cliente(accessToken?: string) {
  const { createClient } = await import("@supabase/supabase-js");
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}

/** Devuelve todas las claves guardadas: { clave: valor }. Las que no existen no vienen. */
export const cargarConfig = createServerFn({ method: "POST" })
  .inputValidator(z.object({ accessToken: z.string().optional() }))
  .handler(async ({ data }) => {
    const session = await getSessionUser(data.accessToken);
    if (!session) return { ok: false as const, error: "No autorizado" };
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY)
      return { ok: false as const, error: "Supabase not configured" };
    const supabase = await cliente(data.accessToken);
    const { data: rows, error } = await supabase.from("app_config").select("clave, valor");
    if (error) return { ok: false as const, error: error.message };
    const valores: Record<string, unknown> = {};
    for (const r of rows ?? []) valores[r.clave as string] = r.valor;
    // Como texto JSON: el valor es libre (jsonb) y el serializador del servidor
    // no acepta `unknown`.
    return { ok: true as const, valores: JSON.stringify(valores) };
  });

export const guardarConfig = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      clave: z.enum(CLAVES),
      valor: z.any(),
      accessToken: z.string().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const session = await getSessionUser(data.accessToken);
    if (!session || !puedeEscribir(session.role, data.clave)) {
      return { ok: false as const, error: "No autorizado" };
    }
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY)
      return { ok: false as const, error: "Supabase not configured" };
    const supabase = await cliente(data.accessToken);
    const { error } = await supabase
      .from("app_config")
      .upsert(
        { clave: data.clave, valor: data.valor ?? null, updated_by: session.email },
        { onConflict: "clave" },
      );
    if (error) return { ok: false as const, error: error.message };
    await registrarActividad(supabase, session, `config:${data.clave}`, "actualizada");
    return { ok: true as const };
  });
