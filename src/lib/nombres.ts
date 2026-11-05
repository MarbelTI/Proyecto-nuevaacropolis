/**
 * ¿De quién es este movimiento? Una sola regla para TODA la app (Solvencias,
 * Ficha del participante, Transacciones). Antes había tres reglas distintas y
 * cada pantalla daba un resultado diferente para el mismo pago: la ficha
 * exigía el nombre completo y Solvencias no, así que un pago anotado como
 * "milagro elena cs julio" contaba en Solvencias y no aparecía en la ficha.
 *
 * La regla, "como un comodín": el nombre puede estar en cualquier parte de la
 * descripción, con texto antes o después ("*milagro elena*"). Hace falta:
 *   - el primer nombre de la persona, y
 *   - al menos otra palabra de su nombre (segundo nombre o un apellido).
 * Se toleran palabras cortadas: "Milagro Eliza" es "Milagro Elizabeth".
 *
 * Si la descripción encaja igual de bien con dos personas (las dos "Milagro
 * Contreras"), no se le atribuye a ninguna: es preferible un pago sin dueño, que
 * se ve y se corrige, que abonárselo a quien no es.
 */

const VACIAS = new Set(["de", "del", "la", "las", "los", "y", "e", "da", "do"]);

export function palabras(s: string): string[] {
  return (s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9ñ\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !VACIAS.has(w));
}

/** Misma palabra, o una es el comienzo de la otra (mínimo 4 letras). */
function igualOCortada(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length >= 4 && b.startsWith(a)) return true;
  if (b.length >= 4 && a.startsWith(b)) return true;
  return false;
}

/**
 * Cuántas palabras del nombre aparecen en la descripción (0 = no es esta
 * persona). Exige el primer nombre y, si el nombre tiene más de una palabra,
 * al menos otra.
 */
export function puntajeNombre(descripcion: string, nombre: string): number {
  const n = palabras(nombre);
  if (!n.length) return 0;
  const d = palabras(descripcion);
  const esta = (w: string) => d.some((x) => igualOCortada(x, w));
  if (!esta(n[0]!)) return 0;
  if (n.length === 1) return 1;
  const otras = n.slice(1).filter(esta).length;
  return otras ? 1 + otras : 0;
}

/** La persona de la lista a la que corresponde la descripción, o null si no hay o hay empate. */
export function personaDeDescripcion<T extends { nombre: string }>(
  descripcion: string,
  personas: readonly T[],
): T | null {
  let mejor: T | null = null;
  let max = 0;
  let empate = false;
  for (const p of personas) {
    const base = puntajeNombre(descripcion, p.nombre);
    // Desempate: gana quien aparece con el nombre COMPLETO. "Carlos Jimenez ·
    // …" es Carlos Jimenez, no Carlos Angel Jimenez (a quien le falta "Angel").
    const completo = base > 0 && base === palabras(p.nombre).length;
    const s = base * 2 + (completo ? 1 : 0);
    if (s > max) {
      max = s;
      mejor = p;
      empate = false;
    } else if (s === max && s > 0) {
      empate = true;
    }
  }
  return empate ? null : mejor;
}
