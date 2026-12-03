import "server-only";
import { consultar, sql, tablaFallasHora, tablaValores } from "./db";
import { sinPrefijo, type FilaHistorico, type Tags } from "./dominio";
import { historicoDemo, tagsDemo, type Variante } from "./demo";
import type { Celda } from "./celdas";

type Fila = {
  NombreTag: string;
  Valor: number | null;
  Estado: boolean;
  SegLectura: number;
  SegCambio: number;
  Ahora: string;
};

/**
 * DATOS_DEMO: "si" muestra la celda andando; "falla" y "viejo" sirven para
 * ver como se presentan una falla y un dato desactualizado.
 */
function variante(): Variante | null {
  const v = (process.env.DATOS_DEMO ?? "").trim().toLowerCase();
  return v === "si" ? "normal" : v === "falla" || v === "viejo" ? v : null;
}

export function modoDemo(): boolean {
  return variante() !== null;
}

/** Hora del servidor como "YYYY-MM-DD HH:MM:SS" (para el modo demo). */
function ahoraLocal(): string {
  const d = new Date();
  const dos = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())} ${dos(d.getHours())}:${dos(d.getMinutes())}:${dos(d.getSeconds())}`;
}

/**
 * Todas las tags de una celda, sin el prefijo, mas la hora del SQL Server.
 *
 * Las antiguedades se calculan en SQL contra GETDATE(): FechaLectura y
 * FechaHora son datetime sin zona, escritos con la hora local, y asi no hay
 * que adivinar la zona del contenedor.
 */
export async function leerCelda(celda: Celda): Promise<{ tags: Tags; ahora: string }> {
  const demo = variante();
  if (demo) return { tags: tagsDemo(new Date(), demo), ahora: ahoraLocal() };

  const filas = await consultar<Fila>(
    `SELECT NombreTag, Valor, Estado,
            DATEDIFF(SECOND, FechaLectura, GETDATE()) AS SegLectura,
            DATEDIFF(SECOND, FechaHora,    GETDATE()) AS SegCambio,
            CONVERT(varchar(19), GETDATE(), 120)      AS Ahora
       FROM ${tablaValores()}
      WHERE NombreTag LIKE @patron`,
    { patron: [sql.VarChar(60), `${celda.prefijo}.%`] },
  );

  const tags: Tags = {};
  for (const f of filas) {
    const clave = sinPrefijo(f.NombreTag, celda.prefijo);
    if (!clave) continue;
    tags[clave] = { valor: f.Valor, ok: !!f.Estado, segLectura: f.SegLectura, segCambio: f.SegCambio };
  }

  let ahora = filas[0]?.Ahora;
  if (!ahora) {
    const r = await consultar<{ Ahora: string }>("SELECT CONVERT(varchar(19), GETDATE(), 120) AS Ahora");
    ahora = r[0].Ahora;
  }
  return { tags, ahora };
}

export type Historico = {
  filas: FilaHistorico[];
  /** Primera hora registrada de esta celda ("YYYY-MM-DD HH:MM"), o null si todavia no hay nada. */
  desde: string | null;
};

/**
 * Fallas sumadas por codigo entre dos fechas (YYYY-MM-DD, ambas inclusive),
 * con la hora del SQL Server, que es con la que el trigger anota cada hora.
 */
export async function leerHistorico(celda: Celda, desde: string, hasta: string): Promise<Historico> {
  if (variante()) return historicoDemo(desde, hasta);

  const tabla = tablaFallasHora();
  const filas = await consultar<FilaHistorico>(
    `SELECT Codigo AS codigo, SUM(Veces) AS veces, SUM(Seg) AS seg
       FROM ${tabla}
      WHERE Celda = @celda AND Hora >= CAST(@desde AS date) AND Hora < DATEADD(day, 1, CAST(@hasta AS date))
      GROUP BY Codigo`,
    {
      celda: [sql.VarChar(16), celda.prefijo],
      // Como texto y CAST en SQL: un Date de JS pasaria por UTC y podria correr el dia.
      desde: [sql.VarChar(10), desde],
      hasta: [sql.VarChar(10), hasta],
    },
  );
  const primera = await consultar<{ Desde: string | null }>(
    `SELECT CONVERT(varchar(16), MIN(Hora), 120) AS Desde FROM ${tabla} WHERE Celda = @celda`,
    { celda: [sql.VarChar(16), celda.prefijo] },
  );
  return { filas, desde: primera[0]?.Desde ?? null };
}
