# SNV Re-Class (R Shiny)

**Web Application:** [https://snvreclass.com/](https://snvreclass.com/)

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

| # | Format | Required columns | Assembly dependent? | Ambiguity level | Status |
|---|---|---|---|---|---|
| 1 | **3 col. — Gene + Transcript + HGVS.c** | `Gene`, `Transcript` (`NM_...` / `ENST...`), `HGVSc_Change` | No | None | **Optimal · Recommended** |
| 2 | **1 col. — ClinVar ID** | `ClinVar_ID` (Variation ID, `VCV...`, or ClinVar URL) | No | None | **Optimal · Recommended** |
| 3 | **VCF format: Chr. + Pos. + Ref. + Alt. (1 or 4 col.)** | `Coordinate` (`chr17-41215948-G-A`) or `Chromosome`, `Position`, `Ref`, `Alt` | **Yes** (`GRCh37` / `GRCh38`) | Low *(if build matches)* | **Recommended** |
| 4 | **3 col. — Gene + HGVS.c + HGVS.p** | `Gene_HGNC`, `HGVS_c`, `HGVS_p` | No | Low *(protein/splice verified)* | **Recommended fallback** |
| 5 | **2 col. — Gene + HGVS.c** | `Gene_HGNC`, `HGVS_c` | No | **High (isoform ambiguity)** | **Ambiguous · Last resort** |

### Recommended formats (unambiguous)

- **3 columns with Transcript (`Gene`, `Transcript`, `HGVS.c`)**: Fastest and most accurate HGVS mode. Queries ClinVar directly using the exact RefSeq transcript and version (e.g. `BRCA1`, `NM_007294.4`, `c.5277+1G>A`), eliminating isoform ambiguity. Ensembl `ENST` IDs are automatically mapped to RefSeq `NM_` when available. If an explicit historical RefSeq version (e.g. `NM_019026.4`) has been superseded in Ensembl/ClinVar with a shifted CDS start, SNV Re-Class fetches its CDS sequence from NCBI `nuccore`, verifies the reference bases (or intronic exon-edge sequence + genomic reference base for `c.XXXX±P`), and lifts the coordinate uniquely onto the current RefSeq transcript via flanking-sequence alignment—including full spliced mRNA liftover (`c.-N` / `c.*N`) if the historical coding segment moved into 5' UTR or 3' UTR.
- **1 column with ClinVar ID (`ClinVar_ID`)**: Direct NCBI lookup using a numeric Variation ID (`55480`), `VCV` accession (`VCV000009325` / `VCV000009325.10`), or ClinVar URL. Completely assembly-independent; automatically populates gene, RefSeq transcript, `HGVS.c`, clinical significance, review strength, and submission breakdown.
- **VCF format — Genomic coordinates (1 compact string or 4 split columns)**: Annotates variants from exact 1-based VCF coordinates on the selected reference assembly (`GRCh37/hg19` or `GRCh38/hg38`). Accepts flexible 1-column strings with or without `chr` (e.g. `chr17-41215948-G-A`, `17:41215948 G>A`, `13-32914437-GT-G`) or 4 split columns (`Chromosome`, `Position`, `Ref`, `Alt`). Resolves gene, `NM_` transcript, and `HGVS.c` via Ensembl VEP and verifies exact `Ref`/`Alt` or repeat-normalized SPDI motif equivalence in ClinVar (including 5'-vs-3' shifted homopolymer/tandem-repeat indels), or queries Franklin when absent from ClinVar.
- **3 columns with Protein (`Gene`, `HGVS.c`, `HGVS.p`)**: Recommended alternative whenever the reference transcript is unavailable. Uses mathematical codon checks, transcript consequence matching, historical RefSeq CDS sweeping with unique flanking-sequence liftover, and intronic exon-boundary verification to pinpoint the right isoform (see detailed methodology below).

### Ambiguous formats, warnings & known input limitations

- **2 columns (`Gene`, `HGVS.c` only) — Not recommended (last resort)**: Use only when neither the transcript nor `HGVS.p` is known. The engine evaluates gene transcripts in hierarchical order (**1st MANE Select → 2nd MANE Plus Clinical → 3rd Canonical Ensembl/RefSeq → 4th Non-canonical / previous versions**) and verifies **solely** that the reference nucleotide matches at the specified `c.` position (plus exon boundary + reference base for intronic `+/-` variants). Because distinct isoforms of the same gene can share the same reference nucleotide at an identical `c.` coordinate, **isoform mismatches are an inherent risk of this mode** and it is not recommended for clinical workflows. If no transcript matches the reference base, the variant is rejected rather than guessed.
- **Multi-transcript ties in 3-column `Gene + HGVS.c + HGVS.p` mode**: Although pairing `HGVS.c` with `HGVS.p` eliminates the vast majority of isoform errors, in genes with multiple isoforms that share the same exon numbering and translation frame up to the variant locus, **more than one transcript may simultaneously satisfy both `HGVS.c` and `HGVS.p`**. In those cases, SNV Re-Class deterministically selects the highest-priority clinical transcript (**MANE Select → MANE Plus Clinical → Canonical → Non-canonical**). Whenever absolute isoform certainty is required, provide the explicit RefSeq transcript (`3-column Transcript`), `ClinVar ID`, or exact `VCF` coordinates.
- **Deletions and duplications (`del` / `dup`) entered without explicit nucleotides**: Standard HGVS allows shorthand such as `c.100del` or `c.506dup`, while explicit forms specify the deleted/duplicated bases (`c.100delA`, `c.506dupT`). **Whenever explicit nucleotides are provided, SNV Re-Class strictly verifies them** against ClinVar (rejecting conflicting bases such as `delA` vs. `delG`). However, when nucleotides are omitted by the user, the input information is inherently incomplete and cannot distinguish between different single-base deletions/duplications reported at the same coordinate if an input coordinate typo occurred; prefer supplying explicit bases or VCF/Transcript/ClinVar ID input whenever available.
- **Genomic coordinates (`VCF`) with mismatched genome assembly or `REF` allele**: Before querying ClinVar or Franklin in `VCF` mode, SNV Re-Class verifies the supplied `REF` allele directly against the Ensembl genomic reference sequence for the selected assembly (`GRCh37/hg19` or `GRCh38/hg38`) and rejects confirmed `REF` mismatches immediately. Even so, always verify the top assembly selector before running genomic batches (since a single-base SNV can coincidentally share the same `REF` nucleotide at a shifted position).
- **Non-coding / empty `HGVS.p` variants in `3-column HGVS.p` mode**: Intronic `+/-` variants, `3' UTR` (`c.*`) variants, and non-intronic rows with an empty `HGVS.p` cell do not provide a deterministic amino acid change; intronic variants are disambiguated by exon-boundary geometry + genomic reference base, while `3' UTR` and empty-`HGVS.p` rows fall back to reference-nucleotide verification across the transcript hierarchy (with an explicit ambiguity warning).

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
- **Protein consequence matching**: Accepts both **1-letter** and **3-letter** amino acid formats (with or without the `p.` prefix or parentheses `p.(...)`) across **missense** (`p.Arg1699Trp`, `R1699W`), **nonsense** (`p.Gln163Ter`, `Q163*`, `Q163X`, `Gln163Stop`, stop-loss `ext`), **frameshift** (long, short, range/delins, immediate-stop forms such as `p.Ser1982ArgfsTer22`, `S1982Rfs*22`, `p.Ser1982fs`, `S1982fs`, `p.S1982_L1983delinsRfs*22`, `p.E1829*fs*1`, and ClinVar immediate-stop `p.Xxx_YyyinsTer` notations), synonymous (`p.=`, `p.Thr854=`, `T854=`), start-loss (`p.Met1?`, `M1?`), in-frame indels (`F508del`, `Phe508del`), and **intronic / splicing** notations (`p.?`, `p.0`, `.`, `-`, `splice`, or predicted 1-/3-letter consequences). The highest-priority transcript whose predicted or ClinVar protein consequence matches `HGVS.p` is selected and reported with its exact version.
- **Historical RefSeq sweep & unique flanking-sequence liftover**: When no *current* RefSeq transcript matches `HGVS.c + HGVS.p` (e.g. a clinical report used an older RefSeq version whose CDS start/ATG later shifted, or a curated NCBI RefSeq isoform absent from Ensembl's GRCh38 VEP cache), SNV Re-Class runs two strict retrospective stages before rejecting the variant as `AMBIGUOUS_TRANSCRIPT`:
  1. **ClinVar VCV historical inspection (Stage 1B)**: Scans up to 8 candidate gene VCV XML records across both `<SimpleAllele><HGVSlist>` and submitter `<ClinicalAssertion>` historical `NM_` expressions (rejecting haplotypes), requiring strict sibling protein or frame-preserving codon-offset verification.
  2. **NCBI `nuccore` historical CDS/mRNA batch sweep & liftover (Stage 2C)**: Runs a fast 2-pass sweep (Pass 1: MANE Select, MANE Plus Clinical, and Canonical across all prior versions down to `.1`, up to 12 prior versions; Pass 2: secondary NCBI/non-canonical isoforms up to 6 prior versions) fetching coding sequences (`rettype=fasta_cds_na`), mutating and translating each CDS in memory (verifying exact reference nucleotides and exact translated `HGVS.p`), and lifting confirmed matches onto the current RefSeq CDS via a **unique exact flanking-sequence anchor** (`>= 24 bp`). If a historical N-/C-terminal coding segment moved into 5' UTR (`c.-N`) or 3' UTR (`c.*N`) in the current transcript, SNV Re-Class falls back to the full spliced mRNA (`rettype=fasta`, supporting one-sided anchors near transcript ends) and verifies the lifted UTR notation strictly in Ensembl VEP (`GRCh38`) so ClinVar and Franklin resolve accurately without ever guessing or accepting true `c.`/`p.` contradictions.

#### 2. Intronic variants with `+/-` offset (`c.XXXX+P` / `c.XXXX-P`)

- **`HGVS.p` verification is skipped**: Because intronic variants lack a deterministic coding amino acid substitution (and are typically annotated as `p.?`, `p.0`, or left blank), `HGVS.p` is **never** evaluated for intronic `+/-` notations.
- **Exon-boundary geometry verification**: Across the gene's coding transcript structures (in strict hierarchical priority order), the engine verifies that anchor position `XXXX` lies on an exact **exon end** for donor-side offsets (`c.XXXX+P`) or an exact **exon start** for acceptor-side offsets (`c.XXXX-P`). Any isoform where `XXXX` falls inside an exon interior rather than on the matching splice boundary is discarded, and VEP responses are strictly checked so an invalid intronic offset is never silently collapsed by VEP into a mid-exon coding position (e.g. `c.223+1G>A` → `c.224G>A`).
- **Genomic reference nucleotide verification**: For every exon-boundary-compatible transcript, the engine batch-fetches the exact genomic reference sequence at offset `XXXX ± P` (accounting for gene strand orientation) and confirms that the observed genomic reference base matches the expected reference allele `N` in `HGVS.c`. Only a transcript passing both exon-boundary geometry, reference-base consistency, and concordant RefSeq VEP mapping is selected.
- **Historical intronic exon-boundary liftover (shifted ATG/CDS)**: If an intronic `c.XXXX±P` variant (single site, intronic range, or exon-intron spanning range) fails all current RefSeq transcripts because an earlier RefSeq version had a shifted CDS start (e.g. `NM_019026.4:c.223+1G>A` → `NM_019026.6:c.70+1G>A`), SNV Re-Class sweeps historical RefSeq CDS versions down to `.1`, verifies a unique exon-edge CDS sequence match against each current splice boundary, strictly confirms the genomic reference base at the lifted boundary, and validates the lifted coordinate via Ensembl VEP (`GRCh38`) across `3-col HGVS.p`, `2-col MANE`, and `3-col Transcript` modes.

#### 3. 3' UTR variants (`c.*`)

- Automatically detected as `3' UTR` (`c.*`); `HGVS.p` checking is bypassed and transcripts are verified directly by reference-nucleotide consistency via Ensembl VEP across the same hierarchical priority order. For `3' UTR` indels (e.g. `c.*1_*5del`), the resolved genomic coordinates also drive repeat-tolerant ClinVar lookup so records with trailing-base or 5'-vs-3' alignment differences are retrieved reliably.

### General limitations & import rules

- **Batch size & pause/resume**: There is no maximum batch size limit or recommended cap; batches of any size can be run and paused/resumed at any time (with partial Excel export while paused). Multi-exon genes with numerous isoforms (e.g. `TTN`, `SYNE1`, `NEB`) naturally take longer in `HGVS.p` mode due to external Ensembl/ClinVar lookups.
- **Invalid-row review & export**: When non-blank input rows fail syntax validation for the selected mode, the input panel displays an interactive warning bar with: (1) a **Next/Previous invalid row** navigator (also driven by pressing `Enter`) that scrolls to each invalid row and highlights it in yellow, (2) **Export invalid rows (`.xlsx`)** preserving original row numbers and extra columns, and (3) a green checkmark to dismiss the banner into a collapsible warning icon on the left of the footer bar so it can be restored anytime.
- **Dual-assembly genomic coordinate output (`hg19` & `hg38`)**: Both the on-screen results table and exported `.xlsx` workbooks include dedicated genomic coordinate columns for **GRCh37 (`hg19`)** and **GRCh38 (`hg38`)**, extracted directly from ClinVar VCV records (or completed via reference-verified Ensembl liftover when only one assembly is present).
- **NCBI E-utilities rate limits**: Without an NCBI API key, traffic is capped at **3 requests/second per IP** (minimum `350 ms` delay). Supplying a free NCBI API key increases throughput to **10 requests/second** (`120 ms` fixed delay).
- **Spreadsheet import & extra columns**: Supports `.xlsx` (Excel), `.csv` (UTF-8), and direct clipboard paste (tab, comma, or semicolon). Legacy `.xls` files must be re-saved as `.xlsx` or `.csv`. Any additional columns to the right of the evaluated columns (by default `Previous_Verdict`) are never sent to external APIs and are preserved intact in the exported Excel workbook.

## External API architecture, query types & rate-limit safeguards

Before sending any external network request, SNV Re-Class always checks the active **24-hour isolated cache** (including entries restored from an imported `.json` cache file). Only uncached variants trigger external queries.

To maximize speed without saturating public bioinformatics servers, the web application runs a **controlled parallel batch worker pool** (**4 concurrent variants** when an NCBI API key is enabled; **2 concurrent variants** without an API key) backed by **independent per-provider rate limiters, bounded concurrency semaphores, and global HTTP `429` (`Retry-After`) cooldowns** on the server.

### 1. Queries sent to each repository

#### NCBI E-utilities / ClinVar (`https://eutils.ncbi.nlm.nih.gov/entrez/eutils`)

| Endpoint & method | When it is called | What it retrieves & how it is used |
|---|---|---|
| `GET /esearch.fcgi` (`db=clinvar`) | All uncached HGVS and genomic modes (skipped in `1-col ClinVar ID`) | In all HGVS modes, **always queries first by mapped `Transcript:HGVS.c` and `Gene + HGVS.c`** (assembly-independent), using genomic coordinates (`[chrpos]` for GRCh38 / `[chrpos37]` for GRCh37) as a secondary fallback (or primary query in `4col_genomic`). For indels, issues a bounded local repeat-shift range query (`±20–60 bp`, `retmax=100`) so 5'-vs-3' shifted homopolymer/tandem-repeat variants are always retrieved. |
| `GET /esummary.fcgi` (`db=clinvar`) | Directly in `1-col ClinVar ID`, and on `esearch` hits in all other modes | Fetches structured ClinVar record summaries (titles, RefSeq `NM_`, `canonical_spdi`, genomic allele coordinates, germline classification, review status) to enforce strict allele/transcript and SPDI repeat-tract verification. |
| `GET /efetch.fcgi` (`db=clinvar&rettype=vcv`) | When a verified ClinVar match is found (or Stage 1B historical VCV check) | Downloads the official ClinVar VCV XML record to extract the authoritative germline classification, sanitized evaluation date, review stars, per-submitter breakdown for Conflicting/VUS variants, and historical RefSeq `<ClinicalAssertion>` expressions. |
| `GET /esearch.fcgi` + `esummary.fcgi` + `efetch.fcgi` (`db=nuccore`, `rettype=fasta_cds_na` / `fasta`) | Fallback in `3-col HGVS.p`, `2-col MANE`, and historical `3-col Transcript` modes | Retrieves curated RefSeq `NM_` accessions and batch-fetches CDS (and full spliced mRNA when a historical coding segment shifted into 5'/3' UTR) sequences (cached in memory) across historical RefSeq versions down to `.1`, enabling in-memory translation verification, unique flanking-sequence liftover, and historical intronic exon-boundary liftover. |

#### Ensembl REST API — GRCh38 (`https://rest.ensembl.org`) & Legacy GRCh37 (`https://grch37.rest.ensembl.org`)

| Endpoint & method | Execution mode | When it is called & optimization strategy |
|---|---|---|
| `GET /lookup/symbol/homo_sapiens/{gene}?expand=1` *(GRCh38)* | Single + **in-flight deduplicated** + 6 h cache | Called in `3-col HGVS.p` and `2-col MANE` (or transcript-less rows) to obtain strand and all protein-coding exon/CDS geometries in one call. Concurrent workers querying the same gene share a single in-flight request. |
| `GET /overlap/id/{ensemblGeneId}?feature=mane` *(GRCh38)* | Single + 6 h cache | Fetches `MANE Select` and `MANE Plus Clinical` RefSeq mappings for the gene (cached together with the gene catalog). |
| `GET /xrefs/id/{enstId}?external_db=RefSeq_mRNA` *(GRCh38)* | Lazy single + memory cache | Maps `ENST` transcripts to RefSeq `NM_` accessions only when not already resolved by MANE overlap. |
| `POST /sequence/region/human` *(GRCh38 or GRCh37; single `GET` if 1 locus)* | **Batched (up to 50 loci/POST)** + memory cache | Fetches exact genomic reference nucleotides for intronic `+/-` splice-boundary checks, coding reference verification, and pre-flight `REF`-allele validation in `VCF` (`4col_genomic`) mode on the selected genome assembly. |
| `POST /vep/human/region` *(GRCh38 or GRCh37)* | **Batch-prefetched** (`30` variants/POST on GRCh38; `20`/POST on GRCh37) + 30 min memory cache | Used in `Genomic coordinates` mode (`4col_genomic`) after pre-flight `REF`-allele verification. Before annotating a multi-row genomic batch, the app pre-resolves uncached coordinates in chunks via `/api/vep-prefetch` (safely below Ensembl's 200-variant POST cap) so individual rows read VEP mappings from memory in `0 ms`. Heavy VEP predictor plugins (`CADD`/`AlphaMissense`/`SpliceAI`) are omitted because Franklin calculates ACMG criteria directly. |
| `GET /vep/human/hgvs/{notation}` *(GRCh38 or GRCh37)* | Single (or bounded concurrency of 3 for fallback candidates) + 30 min memory cache | Used only when HGVS-to-VCF coordinate mapping is required (e.g. variant not found in ClinVar and forwarded to Franklin, or transcript consequence disambiguation in `HGVS.p`/`2-col` fallback). Never falls back to unverified versionless `NM_XXXXXX` queries on GRCh37; newer RefSeq versions absent from legacy GRCh37 VEP are mapped strictly on GRCh38 and lifted over with reference verification. |
| `GET /map/human/GRCh38/{chr}:{start}..{end}:1/GRCh37` *(GRCh38)* | Single fallback (when `GRCh37` is selected and a newer RefSeq transcript is absent in GRCh37 VEP) | Official Ensembl coordinate liftover from verified GRCh38 coordinates to GRCh37 (`hg19`), followed by an exact reference-base check against `grch37.rest.ensembl.org/sequence/region/human` before accepting the lifted-over coordinates. |

#### Franklin by Genoox (`https://franklin.genoox.com/api/classify`)

| Endpoint & method | Execution mode | When it is called & optimization strategy |
|---|---|---|
| `POST /api/classify` | Single JSON payload (`chrom`, `pos`, `ref`, `alt`, `hg19`/`hg38`, optional `NM_` transcript) | Called **exclusively when a variant is not found in ClinVar** and has valid mapped VCF genomic coordinates. Imports Franklin's official ACMG classification, score, and triggered criteria. Always binds `reference_version` strictly to the actual assembly of the mapped coordinates (`vep.genomeBuild`) and verifies gene, transcript, and `c_dot` concordance on the response before accepting any verdict. Uses **smart fail-fast**: only retries without the `NM_` transcript when Franklin cleanly rejects the specific transcript version. |

### 2. Clinical mapping integrity, ClinVar filtering & Franklin concordance safeguards

Because **ClinVar** queries in HGVS modes always prioritize the mapped **Gene + Transcript + `HGVS.c`**, ClinVar classifications are inherently immune to genome assembly shifts (`GRCh37/hg19` vs. `GRCh38/hg38`). In addition, ClinVar matching enforces strict allele and clinical-assertion integrity:

- **Transcript, exact-allele & repeat-tract enforcement**: When a specific RefSeq transcript is provided or resolved, ClinVar matches must belong to that transcript base (or match exact genomic SPDI alleles / full SPDI repeat-tract span + cyclic repeat-motif equivalence for shifted homopolymer/tandem-repeat indels). Compound-heterozygote, cis-haplotype, and diplotype ClinVar records (`c.[varA;varB]`) are strictly excluded so a multi-variant haplotype classification is never assigned to an individual variant.
- **Germline-only ClinVar assertions & date sanitization**: Conflicting-interpretation breakdowns parse only germline clinical assertions (`GermlineClassification`), excluding somatic oncogenicity (`OncogenicityClassification`) and somatic clinical impact (`SomaticClinicalImpact`) submissions as well as `"not provided"` entries. NCBI sentinel evaluation dates (e.g. `"1/01/01 00:00"` or `"0001-01-01"` when `DateLastEvaluated` is absent) are automatically sanitized to `"No disponible"` / `"Sin fecha"` and valid dates normalized to `YYYY-MM-DD`.
- **Strict `REF`-allele validation in VCF mode**: Genomic coordinate inputs (`4col_genomic`) are validated against the reference sequence of the selected assembly (`GRCh37/hg19` or `GRCh38/hg38`) before querying ClinVar or Franklin.

**Franklin's API**, meanwhile, requires explicit genomic coordinates (`chrom`, `pos`, `ref`, `alt`, `hg19`/`hg38`). If coordinates from `GRCh38` were ever sent with the `hg19` label (for example, when a newer RefSeq transcript does not exist in legacy GRCh37), ~75% of SNVs would fail with a reference-base mismatch error (`HTTP 500`), while **~25% of SNVs could by pure chance share the same reference nucleotide at the shifted `hg19` position**—causing Franklin to classify an unintended intergenic, wrong-gene, or intra-gene shifted locus.

To eliminate this failure mode completely, SNV Re-Class enforces a **5-layer assembly, locus & criteria integrity safeguard**:

1. **Strict assembly binding**: Franklin always receives the exact assembly tag (`hg19` or `hg38`) belonging to the genomic coordinates actually extracted (`vep.genomeBuild`); `GRCh38` coordinates are never labeled or submitted as `hg19` (or vice versa).
2. **Exact-version GRCh38 mapping + reference-verified GRCh38→GRCh37 liftover**: When `GRCh37 (hg19)` is selected and a newer RefSeq transcript version cannot be mapped directly in legacy GRCh37 VEP, the server **never** guesses with a versionless `NM_XXXXXX` query on GRCh37 (which could silently shift ATG/exons); instead, it maps the exact RefSeq version on GRCh38 and performs an official Ensembl `GRCh38 → GRCh37` liftover (`/map/human/GRCh38/.../GRCh37`) verified against the exact `hg19` genomic reference sequence. Only if liftover cannot be verified does it query Franklin explicitly as `hg38` (never mislabeled as `hg19`).
3. **Post-response Franklin gene, transcript & version-aware `c_dot` concordance lock**: Before accepting any classification returned by Franklin for a known HGNC gene, the server verifies that Franklin's returned `gene` (including HGNC approved symbol aliases), base RefSeq `transcript`, and—when on the exact same transcript version—`c_dot` notation match the queried variant (allowing legitimate CDS-start offsets across different RefSeq versions of the same accession base when genomic coordinates are verified). Any classification coming from an intergenic, unrelated-gene, or intra-gene shifted coordinate (e.g. in large genes such as `DMD`, `TTN`, or `USH2A`) is automatically rejected.
4. **Franklin `GRCh38` criteria-recovery retry & transparent scoring**: If Franklin on `GRCh37 (hg19)` returns a non-neutral classification or non-zero weighted score with **0** formal `MET` ACMG criteria (a known Franklin `hg19` API inconsistency where criteria such as `PM2` can remain `UNMET` on `hg19` despite all sub-rules met while evaluating as `MET` on `hg38`), the server retries once using verified `GRCh38 (hg38)` coordinates and adopts the `hg38` classification when it recovers formal `MET` criteria. Formal `MET` criteria are never fabricated locally; if both assemblies truly return 0 `MET` rules with a non-zero internal weighted score, the summary explicitly states that the score stems from internal partial sub-rules rather than formal `MET` criteria.
5. **No caching of failed/rejected Franklin calls**: Only verified Franklin classifications are persisted in cache; unavailable or rejected responses are never cached.

### 3. Per-server rate-limit & timeout safeguards

All outbound calls pass through server-side slot pacers (decoupled from network round-trip latency so in-flight responses can overlap safely) and bounded semaphores so concurrent workers never exceed provider quotas:

| External API | Official limit | Server dispatch spacing | Max concurrent in-flight | Request timeout | Retry & `429` protection |
|---|---|---|---|---|---|
| **NCBI E-utilities** *(with API key)* | 10 req/s | `120 ms` (≤ 8.3 req/s) | `5` | `24 s` | Up to 3 attempts on `429`/`5xx` or timeout; global `Retry-After` cooldown (≤ 6 s) |
| **NCBI E-utilities** *(no API key)* | 3 req/s | `350 ms` (≤ 2.85 req/s) | `2` | `24 s` | Same global `Retry-After` cooldown; keeps traffic strictly below 3 req/s |
| **Ensembl REST (GRCh38)** | 15 req/s | `90 ms` (≤ 11.1 req/s) | `4` | `20–26 s` GET / `24–36 s` POST | Up to 3 attempts per query + automatic server/client repeat on `UNRESOLVED_TIMEOUT`; global `429` cooldown (≤ 6 s) |
| **Ensembl REST (GRCh37 legacy)** | 15 req/s *(slower archive)* | `120 ms` (≤ 8.3 req/s) | `2` | `20–26 s` GET / `24–36 s` POST | Separate host limiter so slow GRCh37 archive traffic never stalls GRCh38 requests |
| **Franklin API** | Undocumented *(anti-abuse)* | `250 ms` (≤ 4 req/s) | `2` | `22 s` | Up to 3 attempts on `429`/`5xx` or timeout; global cooldown (≤ 6 s) |

## Local cache

Completed queries are automatically cached in `./snvreclass_local_cache` next to `app.R` (and in an isolated per-session/IP server cache in the web application) to speed up repeat runs and stay within NCBI rate limits (maximum 3 requests/second per IP without an API key).

### Advanced options: Export & re-import cache (`.json`)

From the **Cache → Advanced options** panel in the web application, you can back up and reuse your full local cache across sessions:

- **Export full cache (`.json`)**: Click **Export cache (`.json`)** to download a complete, valid JSON snapshot of all currently cached variant records together with export metadata (`format`, `schemaVersion`, `exportedAt`, and `totalEntries`). The downloaded file automatically includes the download date in its filename (e.g. `snv_reclass_cache_YYYY-MM-DD.json`).
- **Re-import cache (`.json`)**: Click **Merge cache (`.json`)** to combine one or more previously exported cache files into your active cache without overwriting existing entries (automatically deduplicating variants), or **Replace cache (`.json`)** to start fresh from a single snapshot.