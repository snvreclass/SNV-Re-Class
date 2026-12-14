# SNV Re-Class (R Shiny)

Local R Shiny application for clinical re-mapping of germline variants in **ClinVar (NCBI)** and **Franklin / ACMG**, featuring a local disk cache, NCBI rate-limit control, an editable variant table, and color-coded Excel (`.xlsx`) export.

## Prerequisites

- **R** (>= 4.2) and optionally **RStudio**.
- Internet connection to query NCBI E-utilities (ClinVar), Ensembl REST (MANE/VEP), and MyVariant.info.

## Local installation and launch

1. Open a terminal or the **RStudio** console inside this folder (`r-shiny/`).
2. Install required dependencies (first time only):

```r
source("install_packages.R")
```

3. Run the application:

```r
shiny::runApp("app.R")
```

## Available input modes

1. **Optimal (3 columns with transcript)**: `HGNC_Gene`, `HGVS_c`, `Transcript` (e.g. `NM_007294.4`).
2. **Alternative when transcript is missing (3 columns with protein)**: `HGNC_Gene`, `HGVS_c`, `HGVS_p` (e.g. `p.Arg1699Trp`). Prioritizes MANE (latest to previous), canonical, and non-canonical transcripts, reporting the exact transcript and version in the output.
3. **Last resort (2 columns)**: `HGNC_Gene`, `HGVS_c` (uses the latest available MANE Select transcript).

Any additional columns to the right (for example, `Previous_Verdict`) are not evaluated and are preserved intact in the exported Excel workbook.

## Local cache

Completed queries are automatically cached in `./snvreclass_local_cache` next to `app.R` to speed up repeat runs and stay within NCBI rate limits (maximum 3 requests/second per IP without an API key).


## Github open project
[Access the web application](https://snvreclass.com/)