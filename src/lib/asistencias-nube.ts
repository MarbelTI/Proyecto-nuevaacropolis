import { useMemo, type Dispatch, type SetStateAction } from "react";
import { loadAttendanceFromSupabase, syncAttendanceToSupabase } from "./api/attendance.functions";
import type {
  AttendanceRecord,
  AulaMeta,
  ReflexionAsistencia,
  ReflexionMeta,
} from "./attendance-store";
import { useEspejoNube, useSesionId } from "./nube";

type Todo = {
  aulas: AulaMeta[];
  records: AttendanceRecord[];
  reflexionesMeta: ReflexionMeta[];
  reflexionAsistencia: ReflexionAsistencia[];
};

/** Lo de un aula, para saber cuáles cambiaron y subir solo esas. */
function delAula(t: Todo, aula: string): string {
  return JSON.stringify([
    t.aulas.find((a) => a.nombre === aula),
    t.records.filter((r) => r.aula === aula),
    t.reflexionesMeta.filter((r) => r.aula === aula),
    t.reflexionAsistencia.filter((r) => r.aula === aula),
  ]);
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

/**
 * Asistencias directo en la nube: se bajan al entrar, cada marca se guarda sola
 * y cada pocos segundos se ve lo que marcaron los demás. Se guarda por AULA: el
 * servidor reemplaza solo las aulas que van en el envío, así que un celador
 * marcando la suya no toca las de los demás.
 */
export function useAsistenciasEnNube(p: {
  rol?: string;
  aulas: AulaMeta[];
  setAulas: Dispatch<SetStateAction<AulaMeta[]>>;
  records: AttendanceRecord[];
  setRecords: Dispatch<SetStateAction<AttendanceRecord[]>>;
  reflexionesMeta: ReflexionMeta[];
  setReflexionesMeta: Dispatch<SetStateAction<ReflexionMeta[]>>;
  reflexionAsistencia: ReflexionAsistencia[];
  setReflexionAsistencia: Dispatch<SetStateAction<ReflexionAsistencia[]>>;
}): { listo: boolean } {
  const sesionId = useSesionId();
  const lee =
    p.rol === "super_admin" ||
    p.rol === "celador_estudios" ||
    p.rol === "director" ||
    p.rol === "celador";
  const escribe = p.rol === "super_admin" || p.rol === "celador_estudios" || p.rol === "celador";

  const valor = useMemo<Todo>(
    () => ({
      aulas: p.aulas,
      records: p.records,
      reflexionesMeta: p.reflexionesMeta,
      reflexionAsistencia: p.reflexionAsistencia,
    }),
    [p.aulas, p.records, p.reflexionesMeta, p.reflexionAsistencia],
  );

  return useEspejoNube<Todo>({
    nombre: "Asistencias",
    sesionId: lee ? sesionId : null,
    valor,
    aplicarRemoto: (t) => {
      p.setAulas(t.aulas);
      p.setRecords(t.records);
      p.setReflexionesMeta(t.reflexionesMeta);
      p.setReflexionAsistencia(t.reflexionAsistencia);
    },
    puedeGuardar: escribe,
    cargar: async (accessToken) => {
      const r = await loadAttendanceFromSupabase({ data: { accessToken } });
      if (!r.ok) return null;
      return {
        aulas: r.aulas as AulaMeta[],
        records: r.records as AttendanceRecord[],
        reflexionesMeta: r.reflexionesMeta as ReflexionMeta[],
        reflexionAsistencia: r.reflexionAsistencia as ReflexionAsistencia[],
      };
    },
    guardar: async (anterior, nuevo, accessToken) => {
      const nombres = new Set([...nuevo.aulas.map((a) => a.nombre)]);
      const cambiadas = [...nombres].filter((a) => delAula(anterior, a) !== delAula(nuevo, a));
      if (!cambiadas.length) return null;
      const set = new Set(cambiadas);
      const r = await syncAttendanceToSupabase({
        data: {
          aulas: nuevo.aulas.filter((a) => set.has(a.nombre)),
          records: nuevo.records.filter((x) => set.has(x.aula)),
          reflexionesMeta: nuevo.reflexionesMeta.filter((x) => set.has(x.aula)),
          reflexionAsistencia: nuevo.reflexionAsistencia.filter((x) => set.has(x.aula)),
          accessToken,
        },
      });
      return r.ok ? null : (r.error ?? "error");
    },
    // Aulas que este equipo tenía y la nube no: se suben una vez.
    primeraCarga: (remoto) => {
      const aulas = leerLocal<AulaMeta[]>("sisfia_aulas_meta_v2") ?? [];
      const enNube = new Set(remoto.aulas.map((a) => a.nombre));
      const faltan = new Set(aulas.filter((a) => !enNube.has(a.nombre)).map((a) => a.nombre));
      if (!faltan.size) return null;
      const rec = leerLocal<AttendanceRecord[]>("sisfia_asistencias_v1") ?? [];
      const rm = leerLocal<ReflexionMeta[]>("sisfia_reflexiones_meta_v1") ?? [];
      const ra = leerLocal<ReflexionAsistencia[]>("sisfia_reflexiones_asist_v1") ?? [];
      return {
        aulas: [...remoto.aulas, ...aulas.filter((a) => faltan.has(a.nombre))],
        records: [...remoto.records, ...rec.filter((x) => faltan.has(x.aula))],
        reflexionesMeta: [...remoto.reflexionesMeta, ...rm.filter((x) => faltan.has(x.aula))],
        reflexionAsistencia: [
          ...remoto.reflexionAsistencia,
          ...ra.filter((x) => faltan.has(x.aula)),
        ],
      };
    },
  });
}
