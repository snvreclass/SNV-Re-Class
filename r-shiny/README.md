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

## Variant input formats

SNV Re-Class supports **5 variant input formats** (all 5 available in the [web application](https://snvreclass.com/); the local R Shiny companion script supports the 3 HGVS-based modes: `3-column Transcript`, `3-column HGVS.p`, and `2-column MANE`).

| # | Format | Required columns | Recommended batch | Assembly dependent? | Ambiguity level | Status |
|---|---|---|---|---|---|---|
| 1 | **3 col. — Gene + Transcript + HGVS.c** | `Gene`, `Transcript` (`NM_...` / `ENST...`), `HGVSc_Change` | ≤ 300 / batch | No | None | **Optimal · Recommended** |
| 2 | **1 col. — ClinVar ID** | `ClinVar_ID` (Variation ID, `VCV...`, or ClinVar URL) | ≤ 300 / batch | No | None | **Optimal · Recommended** |
| 3 | **Genomic coordinates (1 or 4 col.)** | `Coordinate` (`chr17-41215948-G-A`) or `Chromosome`, `Position`, `Ref`, `Alt` | ≤ 300 / batch | **Yes** (`GRCh37` / `GRCh38`) | Low *(if build matches)* | **Recommended** |
| 4 | **3 col. — Gene + HGVS.c + HGVS.p** | `Gene_HGNC`, `HGVS_c`, `HGVS_p` | ≤ 150 / batch | No | Low *(protein/splice verified)* | **Recommended fallback** |
| 5 | **2 col. — Gene + HGVS.c** | `Gene_HGNC`, `HGVS_c` | ≤ 250 / batch | No | **High (isoform ambiguity)** | **Ambiguous · Last resort** |

### Recommended formats (unambiguous)

- **3 columns with Transcript (`Gene`, `Transcript`, `HGVS.c`)**: Fastest and most accurate HGVS mode. Queries ClinVar directly using the exact RefSeq transcript and version (e.g. `BRCA1`, `NM_007294.4`, `c.5277+1G>A`), eliminating isoform ambiguity. Ensembl `ENST` IDs are automatically mapped to RefSeq `NM_` when available.
- **1 column with ClinVar ID (`ClinVar_ID`)**: Direct NCBI lookup using a numeric Variation ID (`55480`), `VCV` accession (`VCV000009325` / `VCV000009325.10`), or ClinVar URL. Completely assembly-independent; automatically populates gene, RefSeq transcript, `HGVS.c`, clinical significance, review strength, and submission breakdown.
- **Genomic coordinates (1 compact string or 4 split columns)**: Annotates variants from exact 1-based VCF coordinates on the selected reference assembly (`GRCh37/hg19` or `GRCh38/hg38`). Accepts flexible 1-column strings with or without `chr` (e.g. `chr17-41215948-G-A`, `17:41215948 G>A`, `13-32914437-GT-G`) or 4 split columns (`Chromosome`, `Position`, `Ref`, `Alt`). Resolves gene, `NM_` transcript, and `HGVS.c` via Ensembl VEP and verifies exact `Ref`/`Alt` match in ClinVar (or queries Franklin when absent from ClinVar).
- **3 columns with Protein (`Gene`, `HGVS.c`, `HGVS.p`)**: Recommended alternative whenever the reference transcript is unavailable. Uses mathematical codon checks, transcript consequence matching, and intronic exon-boundary verification to pinpoint the right isoform (see detailed methodology below).

### Ambiguous formats and edge cases

- **2 columns (`Gene`, `HGVS.c` only) — Last resort**: Use only when neither the transcript nor `HGVS.p` is known. The engine evaluates gene transcripts in hierarchical order (**1st MANE Select → 2nd MANE Plus Clinical → 3rd Canonical Ensembl/RefSeq → 4th Non-canonical / previous versions**) and verifies **solely** that the reference nucleotide matches at the specified `c.` position (plus exon boundary + reference base for intronic `+/-` variants). Because distinct isoforms of the same gene can share the same reference nucleotide at an identical `c.` coordinate, isoform ambiguity cannot be completely ruled out. If no transcript matches the reference base, the variant is strictly rejected as a mapping error rather than guessed.
- **Genomic coordinates with mismatched genome assembly**: Selecting `GRCh37/hg19` for `GRCh38/hg38` coordinates (or vice versa) causes reference-base mismatches or mapping to an unintended locus. Always verify the top assembly selector before running genomic batches.
- **Non-coding / no-protein-effect variants in `HGVS.p` mode**: Intronic `+/-` variants and `3' UTR` (`c.*`) variants do not encode a deterministic amino acid change and therefore cannot be disambiguated by `HGVS.p`; they rely on structural exon-boundary and reference-nucleotide validation across the transcript hierarchy.

### Detailed methodology: 3-column `HGVS.p` mode (Coding vs. Intronic & UTR)

When the transcript is omitted and `Gene + HGVS.c + HGVS.p` is supplied, SNV Re-Class resolves candidate transcripts strictly in clinical priority order:

1. **MANE Select** (latest version first, then prior versions)
2. **MANE Plus Clinical**
3. **Canonical (Ensembl / RefSeq)**
4. **Non-canonical RefSeq isoforms**

> **Strict anti-false-mapping rule:** If **no** candidate transcript passes consistency verification, no transcript is selected and no ClinVar or Franklin classification is emitted; the variant is flagged as a mapping error along with the list of discarded transcripts.

#### 1. Coding variants (exonic CDS)

- **Pre-flight mathematical codon-position check (coding SNVs / substitutions)**: Before issuing external Ensembl/ClinVar requests, the engine verifies that the `c.` nucleotide coordinate belongs to the exact triplet for codon $n$ indicated in `HGVS.p`:
  $$\text{pos}_{c.} \in \{3n - 2,\; 3n - 1,\; 3n\}$$
  If `HGVS.c` and `HGVS.p` are mathematically inconsistent (e.g., `c.5095C>T` paired with `p.Ala100Val`), execution fails fast without emitting an erroneous annotation.
- **Indels, duplications, insertions, delins & frameshifts**: Variants involving `del`, `dup`, `ins`, `delins`, or frameshifts (`fs`) automatically **bypass** the strict $3n-2 / 3n-1 / 3n$ arithmetic filter (since shifting reading frames and 3' normalization can decouple nucleotide and codon indices) and proceed directly to transcript-level consequence verification.
- **Protein consequence matching**: Accepts 3-letter (`p.Arg1699Trp`), 1-letter (`p.R1699W`), nonsense (`Ter`, `*`, `X`, `Stop`), synonymous (`p.=`, `p.Thr854=`), frameshift (`p.Ser1982fs`, `p.Ser1982ArgfsTer22`), and splice/unknown (`p.0`, `p.?`) notations. The highest-priority transcript whose predicted or ClinVar protein consequence matches `HGVS.p` is selected and reported with its exact version.

#### 2. Intronic variants with `+/-` offset (`c.XXXX+P` / `c.XXXX-P`)

- **`HGVS.p` verification is skipped**: Because intronic variants lack a deterministic coding amino acid substitution (and are typically annotated as `p.?`, `p.0`, or left blank), `HGVS.p` is **never** evaluated for intronic `+/-` notations.
- **Exon-boundary geometry verification**: Across the gene's coding transcript structures (in strict hierarchical priority order), the engine verifies that anchor position `XXXX` lies on an exact **exon end** for donor-side offsets (`c.XXXX+P`) or an exact **exon start** for acceptor-side offsets (`c.XXXX-P`). Any isoform where `XXXX` falls inside an exon interior rather than on the matching splice boundary is discarded.
- **Genomic reference nucleotide verification**: For every exon-boundary-compatible transcript, the engine batch-fetches the exact genomic reference sequence at offset `XXXX ± P` (accounting for gene strand orientation) and confirms that the observed genomic reference base matches the expected reference allele `N` in `HGVS.c`. Only a transcript passing both exon-boundary geometry and reference-base consistency is selected.

#### 3. 3' UTR variants (`c.*`)

- Automatically detected as `3' UTR` (`c.*`); `HGVS.p` checking is bypassed and transcripts are verified directly by reference-nucleotide consistency across the same hierarchical priority order.

### General limitations & import rules

- **Recommended batch size**: `≤ 300` variants/batch for Transcript, ClinVar ID, and Genomic modes; `≤ 250` for 2-column mode; `≤ 150` for 3-column `HGVS.p` mode. Larger batches can still be run, but multi-exon genes with numerous isoforms (e.g. `TTN`, `SYNE1`, `NEB`) increase query latency in `HGVS.p` mode.
- **NCBI E-utilities rate limits**: Without an NCBI API key, traffic is capped at **3 requests/second per IP** (minimum `350 ms` delay). Supplying a free NCBI API key increases throughput to **10 requests/second** (`120 ms` fixed delay).
- **Spreadsheet import & extra columns**: Supports `.xlsx` (Excel), `.csv` (UTF-8), and direct clipboard paste (tab, comma, or semicolon). Legacy `.xls` files must be re-saved as `.xlsx` or `.csv`. Any additional columns to the right of the evaluated columns (by default `Previous_Verdict`) are never sent to external APIs and are preserved intact in the exported Excel workbook.

## Local cache

Completed queries are automatically cached in `./snvreclass_local_cache` next to `app.R` (and in an isolated per-session/IP server cache in the web application) to speed up repeat runs and stay within NCBI rate limits (maximum 3 requests/second per IP without an API key).

### Advanced options: Export & re-import cache (`.json`)

From the **Cache → Advanced options** panel in the web application, you can back up and reuse your full local cache across sessions:

- **Export full cache (`.json`)**: Click **Export cache (`.json`)** to download a complete, valid JSON snapshot of all currently cached variant records together with export metadata (`format`, `schemaVersion`, `exportedAt`, and `totalEntries`). The downloaded file automatically includes the download date in its filename (e.g. `snv_reclass_cache_YYYY-MM-DD.json`).
- **Re-import cache (`.json`)**: Click **Import cache (`.json`)** and select a previously exported cache file. The application validates the JSON structure, merges all valid records into the active cache (refreshing their session availability), and displays a confirmation summary showing how many entries were added or updated so subsequent lookups resolve directly from cache without re-querying external APIs.

## Github open project

[Access the web application](https://snvreclass.com/)