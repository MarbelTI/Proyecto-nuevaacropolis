import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { getSessionUser } from "./auth-guard";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./env";
import { registrarActividad } from "./activity-log";

export type UserRole =
  | "super_admin"
  | "finanzas"
  | "director"
  | "celador"
  | "celador_estudios"
  | "pendiente"
  | "unknown";

export type UserProfile = {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
};

// Permisos por rol
const ROLE_PERMS: Record<
  UserRole,
  {
    canAccessExisting: boolean;
    canAccessAsistencias: boolean;
    canAccessDiagnostico: boolean;
    canEditAnyAula: boolean;
    readOnly: boolean;
  }
> = {
  super_admin: {
    canAccessExisting: true,
    canAccessAsistencias: true,
    canAccessDiagnostico: true,
    canEditAnyAula: true,
    readOnly: false,
  },
  finanzas: {
    canAccessExisting: true,
    canAccessAsistencias: false,
    canAccessDiagnostico: false,
    canEditAnyAula: false,
    readOnly: false,
  },
  director: {
    canAccessExisting: true,
    canAccessAsistencias: true,
    canAccessDiagnostico: true,
    canEditAnyAula: true,
    readOnly: true,
  },
  celador: {
    canAccessExisting: false,
    canAccessAsistencias: true,
    canAccessDiagnostico: false,
    canEditAnyAula: false,
    readOnly: false,
  },
  celador_estudios: {
    canAccessExisting: false,
    canAccessAsistencias: true,
    canAccessDiagnostico: true,
    canEditAnyAula: true,
    readOnly: false,
  },
  // Cuenta registrada pero todavía no habilitada: sin acceso a nada.
  pendiente: {
    canAccessExisting: false,
    canAccessAsistencias: false,
    canAccessDiagnostico: false,
    canEditAnyAula: false,
    readOnly: true,
  },
  unknown: {
    canAccessExisting: false,
    canAccessAsistencias: false,
    canAccessDiagnostico: false,
    canEditAnyAula: false,
    readOnly: false,
  },
};

/** Minutos de inactividad tras los que se cierra la sesión, según el rol.
 *  Un celador pasando lista puede estar horas sin tocar la pantalla; una
 *  sesión de finanzas desatendida en una PC compartida es un riesgo real. */
export const MINUTOS_INACTIVIDAD: Record<UserRole, number> = {
  super_admin: 15,
  finanzas: 30,
  director: 30,
  celador_estudios: 60,
  celador: 480,
  pendiente: 10,
  unknown: 10,
};

export function getPermsForRole(role: UserRole) {
  return ROLE_PERMS[role] ?? ROLE_PERMS.unknown;
}

// Verifica la sesión del usuario y devuelve su perfil con rol.
// El rol proviene de la tabla `profiles` (poblada por el trigger de signup en la
// base de datos), NUNCA de datos enviados por el navegador. Así no se puede
// suplantar un rol enviando un email arbitrario.
export const authCallback = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      accessToken: z.string().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const session = await getSessionUser(data.accessToken);
    if (!session) {
      return { ok: false, error: "No autorizado" };
    }

    const { createClient } = await import("@supabase/supabase-js");
    const supabaseUrl = SUPABASE_URL;
    const supabaseAnonKey = SUPABASE_ANON_KEY;

    const role = (session.role as UserRole) || "unknown";
    const full_name = session.email;

    if (!supabaseUrl || !supabaseAnonKey) {
      return {
        ok: true,
        profile: { id: session.userId, email: session.email, full_name, role },
        perms: getPermsForRole(role),
      };
    }

    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: `Bearer ${data.accessToken}` } },
    });

    // Buscar el perfil (creado por el trigger) y el full_name real.
    const { data: profile } = await supabase
      .from("profiles")
      .select("full_name, role, aprobado")
      .eq("id", session.userId)
      .maybeSingle();

    // getSessionUser ya degradó el rol a "pendiente" si la cuenta no está
    // aprobada; se respeta esa decisión en vez de volver a leer role de la BD.
    const roleFromDb = session.aprobado ? (profile?.role as UserRole) || role : "pendiente";

    return {
      ok: true,
      profile: {
        id: session.userId,
        email: session.email,
        full_name: profile?.full_name || full_name,
        role: roleFromDb,
      },
      aprobado: session.aprobado,
      perms: getPermsForRole(roleFromDb),
    };
  });

// ---------------- Aprobación de cuentas (solo super_admin) ----------------

const PerfilPendiente = z.object({
  id: z.string(),
  email: z.string(),
  full_name: z.string(),
  role: z.string(),
  created_at: z.string().optional(),
});
export type PerfilPendiente = z.infer<typeof PerfilPendiente>;

/** Lista las cuentas que se registraron y esperan habilitación. */
export const listarCuentasPendientes = createServerFn({ method: "POST" })
  .inputValidator(z.object({ accessToken: z.string().optional() }))
  .handler(async ({ data }) => {
    const session = await getSessionUser(data.accessToken);
    if (!session || session.role !== "super_admin") {
      return { ok: false, error: "No autorizado", data: [] as PerfilPendiente[] };
    }
    const { createClient } = await import("@supabase/supabase-js");
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      return { ok: false, error: "Supabase not configured", data: [] as PerfilPendiente[] };
    }
    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: `Bearer ${data.accessToken}` } },
    });
    const { data: rows, error } = await supabase
      .from("profiles")
      .select("id, email, full_name, role, created_at")
      .eq("aprobado", false)
      .order("created_at", { ascending: true });
    if (error) return { ok: false, error: error.message, data: [] as PerfilPendiente[] };
    return { ok: true, data: (rows ?? []) as PerfilPendiente[] };
  });

/** Habilita (o rechaza) una cuenta, asignándole el rol que corresponda. */
export const resolverCuentaPendiente = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      userId: z.string(),
      aprobar: z.boolean(),
      role: z.enum(["super_admin", "finanzas", "director", "celador", "celador_estudios"]),
      accessToken: z.string().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const session = await getSessionUser(data.accessToken);
    if (!session || session.role !== "super_admin") {
      return { ok: false, error: "No autorizado" };
    }
    // Un super_admin no puede quitarse a sí mismo el acceso por accidente.
    //
    // Antes esto solo cubría el rechazo, así que aprobarse a uno mismo con otro
    // rol —"super_admin" cambiándose a "celador"— pasaba sin más y dejaba la
    // cuenta sin panel: para recuperarla había que entrar al SQL Editor de
    // Supabase. Perder el acceso de administración no puede depender de haberle
    // dado a la casilla equivocada.
    if (data.userId === session.userId) {
      if (!data.aprobar) {
        return { ok: false, error: "No puedes desactivar tu propia cuenta" };
      }
      if (data.role !== "super_admin") {
        return {
          ok: false,
          error: "No puedes cambiarte el rol a ti mismo. Pídeselo al otro administrador.",
        };
      }
    }
    const { createClient } = await import("@supabase/supabase-js");
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      return { ok: false, error: "Supabase not configured" };
    }
    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: `Bearer ${data.accessToken}` } },
    });
    const { error } = await supabase
      .from("profiles")
      .update({ aprobado: data.aprobar, role: data.role })
      .eq("id", data.userId);
    if (error) return { ok: false, error: error.message };
    await registrarActividad(
      supabase,
      session,
      data.aprobar ? "cuenta:aprobar" : "cuenta:rechazar",
      `${data.userId}${data.aprobar ? ` como ${data.role}` : ""}`,
    );
    return { ok: true };
  });

// ---------------- Todas las cuentas (solo super_admin) ----------------

const PerfilCompleto = z.object({
  id: z.string(),
  email: z.string(),
  full_name: z.string(),
  role: z.string(),
  aprobado: z.boolean(),
  created_at: z.string().optional(),
  ultimo_acceso: z.string().nullable().optional(),
});
export type PerfilCompleto = z.infer<typeof PerfilCompleto>;

/** Lista TODAS las cuentas (no solo las pendientes), para el panel de usuarios. */
export const listarTodasLasCuentas = createServerFn({ method: "POST" })
  .inputValidator(z.object({ accessToken: z.string().optional() }))
  .handler(async ({ data }) => {
    const session = await getSessionUser(data.accessToken);
    if (!session || session.role !== "super_admin") {
      return { ok: false, error: "No autorizado", data: [] as PerfilCompleto[] };
    }
    const { createClient } = await import("@supabase/supabase-js");
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      return { ok: false, error: "Supabase not configured", data: [] as PerfilCompleto[] };
    }
    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: `Bearer ${data.accessToken}` } },
    });
    const { data: rows, error } = await supabase
      .from("profiles")
      .select("id, email, full_name, role, aprobado, created_at, ultimo_acceso")
      .order("email", { ascending: true });
    if (error) return { ok: false, error: error.message, data: [] as PerfilCompleto[] };
    return { ok: true, data: (rows ?? []) as PerfilCompleto[] };
  });

// ---------------- Contraseña temporal (solo super_admin) ----------------

// Sin 0/O, 1/l/I: la clave se dicta o se copia a mano más de una vez.
const LETRAS_CLAVE = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";

/**
 * Asigna una contraseña temporal a una cuenta aprobada y confirma su correo,
 * sin enviar ningún mensaje. Es la salida cuando el correo no llega.
 *
 * Usa la clave `service_role`, que se salta RLS: por eso se lee aquí dentro y
 * no en env.ts, y por eso la autorización se comprueba antes de tocarla. La
 * clave generada se devuelve una sola vez; nunca se guarda ni se registra.
 */
export const asignarClaveTemporal = createServerFn({ method: "POST" })
  .inputValidator(z.object({ userId: z.string().uuid(), accessToken: z.string().min(1) }))
  .handler(async ({ data }) => {
    const session = await getSessionUser(data.accessToken);
    // "dev-bypass" no es una persona con sesión real: no puede cambiar claves.
    if (!session || session.role !== "super_admin" || session.userId === "dev-bypass") {
      return { ok: false as const, error: "No autorizado" };
    }
    if (data.userId === session.userId) {
      return { ok: false as const, error: "No puedes ponerte una clave temporal a ti mismo" };
    }
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !serviceKey) {
      return { ok: false as const, error: "Falta SUPABASE_SERVICE_ROLE_KEY en el servidor" };
    }

    const { createClient } = await import("@supabase/supabase-js");
    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: `Bearer ${data.accessToken}` } },
    });
    const { data: perfil, error: errorPerfil } = await supabase
      .from("profiles")
      .select("email, aprobado")
      .eq("id", data.userId)
      .maybeSingle();
    if (errorPerfil) return { ok: false as const, error: errorPerfil.message };
    if (!perfil?.aprobado) {
      return { ok: false as const, error: "Primero hay que habilitar esa cuenta" };
    }

    const { randomInt } = await import("node:crypto");
    const clave = Array.from({ length: 4 }, () =>
      Array.from({ length: 4 }, () => LETRAS_CLAVE[randomInt(LETRAS_CLAVE.length)]).join(""),
    ).join("-");

    const admin = createClient(SUPABASE_URL, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await admin.auth.admin.updateUserById(data.userId, {
      password: clave,
      email_confirm: true,
    });
    if (error) return { ok: false as const, error: error.message };

    await registrarActividad(supabase, session, "cuenta:clave_temporal", perfil.email);
    return { ok: true as const, email: perfil.email as string, clave };
  });

// ---------------- Inicio de sesión (para "última conexión" y el registro) ----------------

/**
 * Se llama UNA vez por inicio de sesión real (evento `SIGNED_IN` de
 * Supabase), nunca en cada carga de página ni en cada refresco de token —
 * eso pasa por `authCallback`, que no toca esta tabla. Si se enganchara ahí,
 * "última conexión" cambiaría cada vez que alguien recarga la pestaña, y el
 * registro de actividad se llenaría de "inicios de sesión" que no lo son.
 */
export const registrarInicioSesion = createServerFn({ method: "POST" })
  .inputValidator(z.object({ accessToken: z.string().optional() }))
  .handler(async ({ data }) => {
    const session = await getSessionUser(data.accessToken);
    if (!session) return { ok: false, error: "No autorizado" };
    const { createClient } = await import("@supabase/supabase-js");
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      return { ok: false, error: "Supabase not configured" };
    }
    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: `Bearer ${data.accessToken}` } },
    });
    await supabase
      .from("profiles")
      .update({ ultimo_acceso: new Date().toISOString() })
      .eq("id", session.userId);
    await registrarActividad(supabase, session, "sesion:iniciar", "");
    return { ok: true };
  });

// ---------------- Registro de actividad (solo super_admin) ----------------

const ActivityLogRow = z.object({
  id: z.string(),
  actor_email: z.string(),
  actor_role: z.string(),
  accion: z.string(),
  resumen: z.string(),
  created_at: z.string(),
});
export type ActivityLogRow = z.infer<typeof ActivityLogRow>;

/** Lista el registro de actividad, más reciente primero. Solo super_admin. */
export const listarActividad = createServerFn({ method: "POST" })
  .inputValidator(z.object({ accessToken: z.string().optional() }))
  .handler(async ({ data }) => {
    const session = await getSessionUser(data.accessToken);
    if (!session || session.role !== "super_admin") {
      return { ok: false, error: "No autorizado", data: [] as ActivityLogRow[] };
    }
    const { createClient } = await import("@supabase/supabase-js");
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      return { ok: false, error: "Supabase not configured", data: [] as ActivityLogRow[] };
    }
    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: `Bearer ${data.accessToken}` } },
    });
    const { data: rows, error } = await supabase
      .from("activity_log")
      .select("id, actor_email, actor_role, accion, resumen, created_at")
      .order("created_at", { ascending: false })
      .range(0, 999);
    if (error) return { ok: false, error: error.message, data: [] as ActivityLogRow[] };
    return { ok: true, data: (rows ?? []) as ActivityLogRow[] };
  });
