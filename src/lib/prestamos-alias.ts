import { useConfigNube } from "./config-store";

/**
 * Equivalencias de nombre para los préstamos.
 *
 * En el libro, la misma persona aparece escrita de varias formas: "profesor",
 * "Ricardo", "Ricardo García". Son la misma deuda y tienen que sumarse juntas.
 *
 * `claves` son los textos que, si aparecen en la descripción, significan que
 * ese movimiento es de `persona`.
 *
 * ESTO NO VA EN EL CÓDIGO. Quién recibe préstamos de la escuela es información
 * de personas concretas, y el repositorio lo ve cualquiera que programe. Por
 * eso vive aquí, como dato que se carga desde la pantalla.
 */
export type GrupoPrestamo = {
  persona: string;
  claves: string[];
};

const K_ALIAS = "lector_ocr_prestamo_alias_v1";

const SIN_GRUPOS: GrupoPrestamo[] = [];

/** Compartidas en la nube: lo que une una persona lo ven todas. */
export function usePrestamoAliases(): [GrupoPrestamo[], (next: GrupoPrestamo[]) => void] {
  return useConfigNube<GrupoPrestamo[]>("prestamos_alias", SIN_GRUPOS, {
    legado: K_ALIAS,
    normalizar: (v) => (Array.isArray(v) ? (v as GrupoPrestamo[]) : []),
  });
}

/** Añade una clave a una persona, creándola si todavía no existe. */
export function unir(grupos: GrupoPrestamo[], persona: string, clave: string): GrupoPrestamo[] {
  const nombre = persona.trim();
  const c = clave.trim();
  if (!nombre || !c) return grupos;

  const existe = grupos.find((g) => g.persona.toLowerCase() === nombre.toLowerCase());
  if (!existe) return [...grupos, { persona: nombre, claves: [c] }];

  return grupos.map((g) => {
    if (g !== existe) return g;
    const yaEsta = g.claves.some((k) => k.toLowerCase() === c.toLowerCase());
    return yaEsta ? g : { ...g, claves: [...g.claves, c] };
  });
}

const K_DESCARTES = "lector_ocr_prestamo_descartes_v1";

/**
 * Movimientos que NO son préstamos, aunque estén en esa categoría.
 *
 * Se guardan los ids de las transacciones que hay que dejar fuera de la
 * pantalla de Préstamos. El caso real: comisiones del banco anotadas como
 * "INTERESES PTAMO", o cualquier cosa mal clasificada que ensucia los totales.
 *
 * NO se borra la transacción. Sigue en el libro, en los informes y en el
 * balance, porque es dinero que se movió de verdad. Lo único que se dice aquí
 * es "esto no es un préstamo de nadie", que es una afirmación sobre cómo
 * mostrarlo, no sobre si ocurrió.
 */
export function usePrestamoDescartes(): [string[], (next: string[]) => void] {
  return useConfigNube<string[]>("prestamos_descartes", SIN_DESCARTES, {
    legado: K_DESCARTES,
    normalizar: (v) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [],
  });
}
const SIN_DESCARTES: string[] = [];

/** Quita una clave. Si la persona se queda sin ninguna, desaparece. */
export function separar(grupos: GrupoPrestamo[], persona: string, clave: string): GrupoPrestamo[] {
  return grupos
    .map((g) =>
      g.persona === persona
        ? { ...g, claves: g.claves.filter((k) => k.toLowerCase() !== clave.toLowerCase()) }
        : g,
    )
    .filter((g) => g.claves.length > 0);
}
