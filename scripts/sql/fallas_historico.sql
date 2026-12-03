/*
  Historico de fallas por hora: test.FallaHora + trigger sobre test.ValorActual.

  Cuando el adquisidor actualiza <Celda>.Falla.Fccc.Veces / .Seg (contadores
  del bloque SCADA del PLC: D6300+c y D6420+2c), el trigger suma la diferencia
  en la fila de la hora actual. La hora es la del SQL Server (GETDATE()), asi
  que no depende del reloj del PLC ni del de la PC de adquisicion.

  - Contador que baja (puesto en 0 en el PLC): lo nuevo es lo contado desde ahi.
  - Lecturas malas (Estado = 0) se ignoran.
  - Si el adquisidor estuvo caido, al volver suma todo en la hora en que volvio.
  - Un error del trigger se ignora: nunca corta el upsert del adquisidor.

  Lo lee la web: /api/celda/[id]/fallas (Pareto por rango de fechas).
  Ejecutar entero en SSMS sobre la base Mantenimiento (los GO hacen falta).
*/
USE Mantenimiento;
GO
IF OBJECT_ID('test.FallaHora', 'U') IS NULL
CREATE TABLE test.FallaHora (
    Celda  varchar(16) NOT NULL,          -- 'FCA0203'
    Hora   datetime    NOT NULL,          -- inicio de la hora, reloj del SQL Server
    Codigo smallint    NOT NULL,          -- F073 -> 73
    Veces  int NOT NULL CONSTRAINT DF_FallaHora_Veces DEFAULT 0,
    Seg    int NOT NULL CONSTRAINT DF_FallaHora_Seg   DEFAULT 0,
    CONSTRAINT PK_FallaHora PRIMARY KEY (Celda, Hora, Codigo)
);
GO
CREATE OR ALTER TRIGGER test.trg_ValorActual_FallaHora
ON test.ValorActual
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT OFF;
    IF NOT EXISTS (SELECT 1 FROM inserted WHERE NombreTag LIKE '%.Falla.F[0-9][0-9][0-9].%')
        RETURN;

    BEGIN TRY
        DECLARE @hora datetime = DATEADD(hour, DATEDIFF(hour, 0, GETDATE()), 0);

        WITH cambios AS (
            SELECT LEFT(i.NombreTag, p.pos - 1)                          AS Celda,
                   CAST(SUBSTRING(i.NombreTag, p.pos + 8, 3) AS smallint) AS Codigo,
                   SUBSTRING(i.NombreTag, p.pos + 12, 10)                 AS Campo,
                   CAST(i.Valor AS int) AS Nuevo,
                   CAST(d.Valor AS int) AS Viejo
            FROM inserted i
            JOIN deleted  d ON d.NombreTag = i.NombreTag
            CROSS APPLY (SELECT CHARINDEX('.Falla.F', i.NombreTag) AS pos) p
            WHERE (i.NombreTag LIKE '%.Falla.F[0-9][0-9][0-9].Veces'
                OR i.NombreTag LIKE '%.Falla.F[0-9][0-9][0-9].Seg')
              AND i.Estado = 1 AND d.Estado = 1
              AND i.Valor IS NOT NULL AND d.Valor IS NOT NULL
              AND i.Valor <> d.Valor
              AND i.Valor >= 0
        ),
        delta AS (
            SELECT Celda, Codigo,
                   SUM(CASE WHEN Campo = 'Veces' THEN IIF(Nuevo > Viejo, Nuevo - Viejo, Nuevo) ELSE 0 END) AS Veces,
                   SUM(CASE WHEN Campo = 'Seg'   THEN IIF(Nuevo > Viejo, Nuevo - Viejo, Nuevo) ELSE 0 END) AS Seg
            FROM cambios
            GROUP BY Celda, Codigo
        )
        MERGE test.FallaHora WITH (HOLDLOCK) AS t
        USING (SELECT * FROM delta WHERE Veces > 0 OR Seg > 0) AS s
           ON t.Celda = s.Celda AND t.Hora = @hora AND t.Codigo = s.Codigo
        WHEN MATCHED THEN
            UPDATE SET Veces = t.Veces + s.Veces, Seg = t.Seg + s.Seg
        WHEN NOT MATCHED THEN
            INSERT (Celda, Hora, Codigo, Veces, Seg)
            VALUES (s.Celda, @hora, s.Codigo, s.Veces, s.Seg);
    END TRY
    BEGIN CATCH
        -- nunca cortar el upsert del adquisidor
    END CATCH
END;
GO

/* --- Consultas utiles -------------------------------------------------------

-- Ultimas horas registradas
SELECT TOP 20 * FROM test.FallaHora ORDER BY Hora DESC;

-- Pareto de un periodo (el texto de cada codigo esta en plc/bloque_scada/fallas.py)
DECLARE @desde datetime = '2026-11-01', @hasta datetime = '2026-12-01';
SELECT Codigo,
       SUM(Veces) AS Veces,
       SUM(Seg)   AS Seg,
       100.0 * SUM(SUM(Veces)) OVER (ORDER BY SUM(Veces) DESC, Codigo ROWS UNBOUNDED PRECEDING)
             / NULLIF(SUM(SUM(Veces)) OVER (), 0) AS PctAcumulado
FROM test.FallaHora
WHERE Celda = 'FCA0203' AND Hora >= @desde AND Hora < @hasta
GROUP BY Codigo
ORDER BY Veces DESC;

-- Desinstalar
DROP TRIGGER IF EXISTS test.trg_ValorActual_FallaHora;
DROP TABLE   IF EXISTS test.FallaHora;
*/
