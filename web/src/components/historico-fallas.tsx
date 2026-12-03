"use client";

import { useEffect, useMemo, useState } from "react";
import { CORTE_PARETO, pareto, refFalla, type FilaHistorico, type OrdenPareto, type RenglonPareto } from "@/lib/dominio";
import { FALLAS, type GrupoFalla } from "@/lib/fallas";
import type { Celda } from "@/lib/celdas";
import { horasMin, miles } from "./formato";

/** El historico cambia despacio: alcanza con refrescar cada minuto. */
const REFRESCO_MS = 60_000;
const VISIBLES = 15;

const RANGOS = [
  { id: "7", texto: "7 días", dias: 7 },
  { id: "30", texto: "30 días", dias: 30 },
  { id: "90", texto: "90 días", dias: 90 },
  { id: "pers", texto: "Elegir fechas", dias: null },
] as const;
type IdRango = (typeof RANGOS)[number]["id"];

const GRUPOS = [...new Set(FALLAS.map((f) => f.grupo))] as GrupoFalla[];

/** Fecha local del navegador como YYYY-MM-DD. */
function iso(d: Date): string {
  const dos = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
}

function haceDias(dias: number): string {
  const d = new Date();
  d.setDate(d.getDate() - (dias - 1));
  return iso(d);
}

/** "2026-11-03" -> "03/11/2026". */
function ddmmaaaa(fecha: string): string {
  const [a, m, d] = fecha.slice(0, 10).split("-");
  return `${d}/${m}/${a}`;
}

function duracion(seg: number): string {
  if (seg < 60) return `${seg} s`;
  return horasMin(Math.round(seg / 60));
}

const porcentaje = (n: number) => `${n.toLocaleString("es-AR", { maximumFractionDigits: 1 })} %`;

/** CSV para Excel en castellano: separador ';', coma decimal y BOM para que tome las tildes. */
function descargarCsv(celda: Celda, desde: string, hasta: string, filas: RenglonPareto[], orden: OrdenPareto) {
  const celdaCsv = (v: string | number) => {
    const t = typeof v === "number" ? v.toLocaleString("es-AR", { useGrouping: false, maximumFractionDigits: 1 }) : v;
    return /[;"\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const encabezado = ["Codigo", "Marca", "Equipo", "Falla", "Veces", "Segundos", "Horas", "% " + orden, "% acumulado"];
  const lineas = filas.map((r) =>
    [
      `F${String(r.codigo).padStart(3, "0")}`,
      r.def?.dispositivo ?? "",
      r.def?.grupo ?? "",
      r.def?.texto ?? `Código ${r.codigo}`,
      r.veces,
      r.seg,
      r.seg / 3600,
      r.pct,
      r.pctAcum,
    ]
      .map(celdaCsv)
      .join(";"),
  );
  const texto = "﻿" + [encabezado.join(";"), ...lineas].join("\r\n");
  const url = URL.createObjectURL(new Blob([texto], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `fallas_${celda.prefijo}_${desde}_a_${hasta}_${orden}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

type Respuesta = { filas: FilaHistorico[]; desde: string | null };

/** Historico de fallas (test.FallaHora) y Pareto por veces o por tiempo, para un rango de fechas. */
export function HistoricoFallas({ celda }: { celda: Celda }) {
  const [rango, setRango] = useState<IdRango>("30");
  const [persDesde, setPersDesde] = useState(() => haceDias(30));
  const [persHasta, setPersHasta] = useState(() => iso(new Date()));
  const [orden, setOrden] = useState<OrdenPareto>("veces");
  const [grupo, setGrupo] = useState<string>("");
  const [todas, setTodas] = useState(false);
  const [datos, setDatos] = useState<Respuesta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);

  const elegido = RANGOS.find((r) => r.id === rango)!;
  const desde = elegido.dias ? haceDias(elegido.dias) : persDesde;
  const hasta = elegido.dias ? iso(new Date()) : persHasta;
  const rangoOk = desde <= hasta;

  useEffect(() => {
    if (!rangoOk) return;
    let vivo = true;
    const control = new AbortController();

    async function pedir() {
      setCargando(true);
      try {
        const r = await fetch(`/api/celda/${celda.id}/fallas?desde=${desde}&hasta=${hasta}`, {
          cache: "no-store",
          signal: control.signal,
        });
        const json = await r.json();
        if (!vivo) return;
        if (!r.ok) throw new Error(json.error ?? `HTTP ${r.status}`);
        setDatos(json);
        setError(null);
      } catch (e) {
        if (!vivo || (e as Error).name === "AbortError") return;
        setError((e as Error).message || "Sin conexión con el servidor.");
      } finally {
        if (vivo) setCargando(false);
      }
    }

    pedir();
    const intervalo = setInterval(pedir, REFRESCO_MS);
    return () => {
      vivo = false;
      control.abort();
      clearInterval(intervalo);
    };
  }, [celda.id, desde, hasta, rangoOk]);

  const renglones = useMemo(() => pareto(datos?.filas ?? [], orden, grupo || null), [datos, orden, grupo]);
  const vitales = renglones.filter((r) => r.vital).length;
  const totalVeces = renglones.reduce((s, r) => s + r.veces, 0);
  const totalSeg = renglones.reduce((s, r) => s + r.seg, 0);
  const maximo = Math.max(1, ...renglones.map((r) => r.medida));
  const visibles = todas ? renglones : renglones.slice(0, VISIBLES);

  return (
    <section className="panel">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-linea px-4 py-2">
        <h2 className="rotulo">Histórico de fallas · Pareto</h2>
        <span className="text-[0.75rem] text-tenue">
          {datos?.desde ? `Registrado desde el ${ddmmaaaa(datos.desde)}` : datos ? "Todavía no hay histórico" : ""}
          {cargando ? " · actualizando…" : ""}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-linea px-4 py-2">
        <div className="flex flex-wrap" role="group" aria-label="Período">
          {RANGOS.map((r, i) => (
            <button
              key={r.id}
              type="button"
              className={`boton ${i > 0 ? "-ml-px" : ""} ${i > 0 ? "rounded-l-none" : ""} ${i < RANGOS.length - 1 ? "rounded-r-none" : ""}`}
              aria-pressed={rango === r.id}
              onClick={() => setRango(r.id)}
            >
              {r.texto}
            </button>
          ))}
        </div>

        {rango === "pers" ? (
          <div className="flex flex-wrap items-center gap-2 text-[0.8rem]">
            <label className="flex items-center gap-1.5">
              <span className="rotulo">Desde</span>
              <input type="date" className="campo" value={persDesde} max={persHasta} onChange={(e) => setPersDesde(e.target.value)} />
            </label>
            <label className="flex items-center gap-1.5">
              <span className="rotulo">Hasta</span>
              <input type="date" className="campo" value={persHasta} min={persDesde} onChange={(e) => setPersHasta(e.target.value)} />
            </label>
          </div>
        ) : null}

        <div className="flex" role="group" aria-label="Ordenar por">
          {(["veces", "tiempo"] as const).map((o) => (
            <button
              key={o}
              type="button"
              className="boton first:rounded-r-none last:-ml-px last:rounded-l-none"
              aria-pressed={orden === o}
              onClick={() => setOrden(o)}
            >
              {o === "veces" ? "Veces" : "Tiempo"}
            </button>
          ))}
        </div>

        <label className="flex items-center gap-1.5 text-[0.8rem]">
          <span className="rotulo">Equipo</span>
          <select className="campo" value={grupo} onChange={(e) => setGrupo(e.target.value)}>
            <option value="">Todos</option>
            {GRUPOS.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          className="boton sm:ml-auto"
          disabled={renglones.length === 0}
          onClick={() => descargarCsv(celda, desde, hasta, renglones, orden)}
        >
          Descargar CSV
        </button>
      </div>

      <div className="px-4 py-3">
        {!rangoOk ? (
          <p className="text-tenue">La fecha &quot;desde&quot; tiene que ser anterior a &quot;hasta&quot;.</p>
        ) : error ? (
          <p className="texto-tono font-semibold" data-tono="aviso">
            No se pudo leer el histórico: {error}
          </p>
        ) : !datos ? (
          <p className="text-tenue">Leyendo histórico…</p>
        ) : renglones.length === 0 ? (
          <p className="text-tenue">
            Sin fallas entre el {ddmmaaaa(desde)} y el {ddmmaaaa(hasta)}
            {grupo ? ` para ${grupo}` : ""}.
            {!datos.desde ? " El histórico empieza a llenarse con la primera falla después de instalarlo." : ""}
          </p>
        ) : (
          <>
            <p className="mb-3 text-[0.8rem]">
              Del {ddmmaaaa(desde)} al {ddmmaaaa(hasta)}: <strong className="num">{miles(totalVeces)}</strong> fallas,{" "}
              <strong className="num">{duracion(totalSeg)}</strong> con falla activa.{" "}
              <span className="text-tenue">
                {vitales} de {renglones.length} tipos de falla explican el {CORTE_PARETO} % del{" "}
                {orden === "veces" ? "total de veces" : "tiempo"}.
              </span>
            </p>

            <ol className="flex flex-col gap-1.5">
              {visibles.map((r) => (
                <li
                  key={r.codigo}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 sm:grid-cols-[minmax(0,1fr)_5.5rem_4rem_4.5rem]"
                >
                  <span className="truncate">
                    <span className="rotulo mr-1.5 inline-block w-10">{r.def?.grupo ?? "—"}</span>
                    <span className={r.vital ? "font-semibold" : ""}>{r.def?.texto ?? `Código ${r.codigo}`}</span>
                    {r.def ? (
                      <span className="num ml-1.5 whitespace-nowrap text-[0.75rem] text-tenue">({refFalla(r.def)})</span>
                    ) : null}
                  </span>
                  <span className="num text-right text-[0.8rem]">{orden === "veces" ? miles(r.veces) : duracion(r.seg)}</span>
                  <span className="num hidden text-right text-[0.75rem] text-tenue sm:block">{porcentaje(r.pct)}</span>
                  <span className="num hidden text-right text-[0.75rem] sm:block" title="Porcentaje acumulado">
                    {porcentaje(r.pctAcum)}
                  </span>
                  <span className="col-span-2 block h-2 bg-[var(--panel-alt)] sm:col-span-4">
                    <span
                      className="block h-full"
                      style={{
                        width: `${(r.medida / maximo) * 100}%`,
                        background: r.vital ? "var(--barra-j1)" : "var(--barra-j2)",
                      }}
                    />
                  </span>
                </li>
              ))}
            </ol>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[0.75rem] text-tenue">
              <span>
                Barra oscura: fallas que suman el {CORTE_PARETO} %. Columnas: % del período y % acumulado.
              </span>
              {renglones.length > VISIBLES ? (
                <button type="button" className="boton" onClick={() => setTodas((t) => !t)}>
                  {todas ? `Ver las primeras ${VISIBLES}` : `Ver todas (${renglones.length})`}
                </button>
              ) : null}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
