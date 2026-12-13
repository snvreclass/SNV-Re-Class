# ClinVar Germline Re-Mapper (R Shiny)

Aplicación local en R Shiny para el remapeo clínico de variantes germinales en **ClinVar (NCBI)** y **Franklin / ACMG**, con caché local en disco, control de latencia, tabla editable y exportación a Excel (`.xlsx`) con código de colores.

## Requisitos previos

- **R** (>= 4.2) y opcionalmente **RStudio**.
- Conexión a internet para consultar NCBI E-utilities (ClinVar), Ensembl REST (MANE/VEP) y MyVariant.info.

## Instalación y ejecución en local

1. Abre una terminal o la consola de **RStudio** dentro de esta carpeta (`r-shiny/`).
2. Instala las dependencias necesarias (solo la primera vez):

```r
source("install_packages.R")
```

3. Ejecuta la aplicación:

```r
shiny::runApp("app.R")
```

## Modos de entrada disponibles

1. **Óptimo (3 columnas con transcrito)**: `Gen_HGNC`, `HGVS_c`, `Transcrito` (ej. `NM_007294.4`).
2. **Alternativo si falta el transcrito (3 columnas con proteína)**: `Gen_HGNC`, `HGVS_c`, `HGVS_p` (ej. `p.Arg1699Trp`). Prioriza racionalmente MANE (más reciente a anterior), canónicos y no canónicos, e indica el transcrito y versión exactos en la salida.
3. **Último recurso (2 columnas)**: `Gen_HGNC`, `HGVS_c` (usa el último MANE Select disponible).

Cualquier columna adicional a la derecha (por ejemplo `Veredicto_Previo`) no se evalúa y se conserva íntegra en el archivo Excel generado.

## Caché local

Las consultas completadas se guardan automáticamente en la carpeta `./clinvar_cache_local` junto a `app.R` para acelerar futuros remapeos y evitar límites de tasa de NCBI (máximo 3 consultas/segundo por IP).
