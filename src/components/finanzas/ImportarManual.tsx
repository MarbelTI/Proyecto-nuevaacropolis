import { useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { convertirHoja, hojasDelLibro, type ReglasManual } from "@/lib/importar-manual";
import { useConfigNube } from "@/lib/config-store";
import { usd } from "@/lib/formato";
import type { Transaction, useTransactions } from "@/lib/lists-store";

const SIN_REGLAS: ReglasManual = {};

/**
 * "Importar Manual": la planilla mensual de Manuela, UNA hoja (un mes) a la vez.
 * Muestra el cuadre contra la fila de totales antes de guardar nada.
 */
export function ImportarManual({
  archivo,
  onCerrar,
  tx,
  nombres,
  onPapelera,
}: {
  archivo: File | null;
  onCerrar: () => void;
  tx: ReturnType<typeof useTransactions>;
  nombres: string[];
  onPapelera: (t: Transaction) => void;
}) {
  const [reglas] = useConfigNube<ReglasManual>("importar_manual_reglas", SIN_REGLAS);
  const [libro, setLibro] = useState<XLSX.WorkBook | null>(null);
  const [hoja, setHoja] = useState("");
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    setLibro(null);
    setHoja("");
    if (!archivo) return;
    archivo
      .arrayBuffer()
      .then((buf) => {
        const wb = XLSX.read(buf, { type: "array", cellStyles: true, cellFormula: true });
        const hojas = hojasDelLibro(wb);
        if (!hojas.length) throw new Error("ninguna hoja tiene nombre de mes (ej. «OCTUBRE 26»)");
        setLibro(wb);
        // Por defecto, el mes más reciente del libro.
        const ultima = hojas.reduce((a, b) => (b.anio * 12 + b.mes > a.anio * 12 + a.mes ? b : a));
        setHoja(ultima.nombre);
      })
      .catch((e) => {
        toast.error(`No se pudo leer la planilla: ${e instanceof Error ? e.message : e}`);
        onCerrar();
      });
    // Solo al cambiar de archivo: `onCerrar` puede ser una función nueva en cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [archivo]);

  const hojas = useMemo(() => (libro ? hojasDelLibro(libro) : []), [libro]);

  const resultado = useMemo(() => {
    if (!libro || !hoja) return null;
    try {
      return { ok: true as const, r: convertirHoja(XLSX, libro, hoja, nombres, reglas) };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  }, [libro, hoja, nombres, reglas]);

  const r = resultado?.ok ? resultado.r : null;
  const delMes = (f: string) => f.split("/").slice(1).join("/");
  const existentes = useMemo(() => {
    if (!r) return [];
    const mm = `${String(r.mes).padStart(2, "0")}/${r.anio}`;
    return tx.list.filter((t) => delMes(t.fecha) === mm);
  }, [r, tx.list]);
  const ingresos = r
    ? r.filas.filter((f) => f.tipo === "Ingreso").reduce((s, f) => s + f.montoUsd, 0)
    : 0;
  const egresos = r
    ? r.filas.filter((f) => f.tipo === "Gasto").reduce((s, f) => s + f.montoUsd, 0)
    : 0;
  const porRevisar = r ? r.filas.filter((f) => f.revisar).length : 0;
  const descuadradas = r ? r.cuadre.filter((q) => Math.abs(q.leido - q.planilla) > 0.005) : [];

  const importar = async () => {
    if (!r) return;
    setGuardando(true);
    try {
      const filas = r.filas.map(({ celda: _celda, ...t }) => t);
      const ok = await tx.reemplazarConNuevas(filas, new Set(existentes.map((t) => t.id)));
      if (!ok) {
        toast.error("No se importó nada y no se borró nada.");
        return;
      }
      for (const t of existentes) onPapelera(t);
      toast.success(
        `${r.hoja}: ${filas.length} movimientos importados` +
          (existentes.length ? `; ${existentes.length} anteriores pasaron a la papelera` : ""),
      );
      onCerrar();
    } finally {
      setGuardando(false);
    }
  };

  return (
    <Dialog open={!!archivo} onOpenChange={(v) => !v && !guardando && onCerrar()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Importar Manual</DialogTitle>
        </DialogHeader>
        {!libro ? (
          <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Leyendo la planilla…
          </div>
        ) : (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground">Mes a importar:</span>
              <Select value={hoja} onValueChange={setHoja}>
                <SelectTrigger className="h-8 w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {hojas.map((h) => (
                    <SelectItem key={h.nombre} value={h.nombre}>
                      {h.nombre}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {resultado && !resultado.ok && <p className="text-destructive">{resultado.error}</p>}

            {r && (
              <>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <Dato etiqueta="Movimientos" valor={String(r.filas.length)} />
                  <Dato etiqueta="Ingresos" valor={`$${usd(ingresos)}`} />
                  <Dato etiqueta="Egresos" valor={`$${usd(egresos)}`} />
                  <Dato etiqueta="Por revisar" valor={String(porRevisar)} />
                </div>

                <div>
                  <p className="mb-1 font-medium">
                    Cuadre contra la fila de totales{" "}
                    {descuadradas.length ? (
                      <span className="text-destructive">
                        ({descuadradas.length} columna(s) no cuadran)
                      </span>
                    ) : (
                      <span className="text-emerald-700 dark:text-emerald-400">
                        (todas cuadran)
                      </span>
                    )}
                  </p>
                  <div className="max-h-56 overflow-y-auto rounded-md border">
                    <table className="w-full text-xs">
                      <thead className="sticky top-0 bg-muted">
                        <tr>
                          <th className="p-1 text-left">Columna</th>
                          <th className="p-1 text-right">Total planilla</th>
                          <th className="p-1 text-right">Leído</th>
                          <th className="p-1 text-right">Entra ingreso</th>
                          <th className="p-1 text-right">Entra egreso</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.cuadre.map((q) => {
                          const mal = Math.abs(q.leido - q.planilla) > 0.005;
                          return (
                            <tr key={q.celda} className={mal ? "bg-red-50 dark:bg-red-950/40" : ""}>
                              <td className="p-1">{q.columna}</td>
                              <td className="p-1 text-right tabular-nums">{usd(q.planilla)}</td>
                              <td className="p-1 text-right tabular-nums">{usd(q.leido)}</td>
                              <td className="p-1 text-right tabular-nums">{usd(q.ingreso)}</td>
                              <td className="p-1 text-right tabular-nums">{usd(q.egreso)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {existentes.length > 0 && (
                  <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300">
                    En {r.hoja} ya hay {existentes.length} movimientos en la nube. Si importas, se
                    reemplazan: los nuevos se guardan primero y solo si entran completos los
                    anteriores pasan a la papelera.
                  </p>
                )}
                {porRevisar > 0 && (
                  <p className="text-xs text-muted-foreground">
                    Los {porRevisar} movimientos por revisar quedan con la bandera puesta en
                    Transacciones (pagos repartidos, nombres no encontrados, montos que eran
                    negativos, etc.).
                  </p>
                )}
              </>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onCerrar} disabled={guardando}>
            Cancelar
          </Button>
          <Button onClick={importar} disabled={!r || guardando || descuadradas.length > 0}>
            {guardando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {existentes.length ? `Importar y reemplazar ${existentes.length}` : "Importar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Dato({ etiqueta, valor }: { etiqueta: string; valor: string }) {
  return (
    <div className="rounded-md border p-2">
      <div className="text-[11px] text-muted-foreground">{etiqueta}</div>
      <div className="text-base font-semibold tabular-nums">{valor}</div>
    </div>
  );
}
