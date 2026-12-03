import { NextResponse } from "next/server";
import { buscarCelda } from "@/lib/celdas";
import { leerHistorico } from "@/lib/lectura";

export const dynamic = "force-dynamic";

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DIAS = 800;

function fechaValida(texto: string | null): texto is string {
  return !!texto && FECHA.test(texto) && !Number.isNaN(Date.parse(texto));
}

/** Historico de fallas de la celda: GET ?desde=YYYY-MM-DD&hasta=YYYY-MM-DD (ambas inclusive). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const celda = buscarCelda(id);
  if (!celda || celda.enDesarrollo) return NextResponse.json({ error: `No existe la celda ${id}` }, { status: 404 });

  const url = new URL(req.url);
  const desde = url.searchParams.get("desde");
  const hasta = url.searchParams.get("hasta");
  if (!fechaValida(desde) || !fechaValida(hasta)) {
    return NextResponse.json({ error: "Fechas inválidas: usar desde=AAAA-MM-DD&hasta=AAAA-MM-DD." }, { status: 400 });
  }
  const dias = (Date.parse(hasta) - Date.parse(desde)) / 86_400_000;
  if (dias < 0 || dias > MAX_DIAS) {
    return NextResponse.json({ error: `El rango tiene que ir de 1 a ${MAX_DIAS} días.` }, { status: 400 });
  }

  try {
    const historico = await leerHistorico(celda, desde, hasta);
    return NextResponse.json(historico, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error(`[fallas ${id}] no se pudo leer:`, (error as Error).message);
    return NextResponse.json({ error: "No se pudo leer el histórico de fallas." }, { status: 503 });
  }
}
