export const R_INSTALL_PACKAGES_SCRIPT = `# install_packages.R — Dependencias para ClinVar Germline Re-Mapper (R Shiny)
paquetes <- c(
  "shiny",
  "bslib",
  "httr2",
  "xml2",
  "jsonlite",
  "cachem",
  "DT",
  "openxlsx",
  "readr",
  "dplyr",
  "stringr",
  "tibble"
)

faltantes <- paquetes[!(paquetes %in% installed.packages()[, "Package"])]
if (length(faltantes) > 0) {
  install.packages(faltantes, dependencies = TRUE)
}
message("Dependencias listas. Ejecuta la app con: shiny::runApp('app.R')")
`;

export const R_SHINY_APP_SCRIPT = `# ==============================================================================
# app.R — ClinVar Germline Re-Mapper (Aplicación R Shiny)
# Remapeo clínico de variantes germinales en ClinVar y Franklin (ACMG)
# Incluye:
#  1. Modo óptimo: 3 columnas (HGNC + HGVS.c + Transcrito)
#  2. Modo alternativo: 3 columnas (HGNC + HGVS.c + HGVS.p) con verificación proteica
#     y priorización racional (1º MANE más reciente -> anterior, 2º Canónicos, 3º No canónicos)
#  3. Modo último recurso: 2 columnas (HGNC + HGVS.c) usando último MANE Select
#  4. Columnas extra no evaluadas (ej. Veredicto_Previo) + Transcrito y versión usados en output/Excel
#  5. Caché local en disco (cachem) + control de latencia NCBI + historial en tiempo real
#  6. Exportación a Excel (.xlsx) con código de colores por veredicto
# ==============================================================================

library(shiny)
library(bslib)
library(httr2)
library(xml2)
library(jsonlite)
library(cachem)
library(DT)
library(openxlsx)
library(readr)
library(dplyr)
library(stringr)
library(tibble)

# ------------------------------------------------------------------------------
# 1. CACHÉ LOCAL PERSISTENTE EN DISCO (mitiga límites de tasa de NCBI)
# ------------------------------------------------------------------------------
dir.create("clinvar_cache_local", showWarnings = FALSE, recursive = TRUE)
local_cache <- cache_disk(
  dir = "clinvar_cache_local",
  max_size = 200 * 1024^2,
  max_age = 30 * 24 * 3600 # 30 días
)

# Normalización segura de HGVS (incluye posiciones exónicas +/- intrónicas cercanas)
normalizar_hgvs <- function(hgvs) {
  h <- str_trim(as.character(hgvs))
  h <- str_replace_all(h, "[\\u2212\\u2013\\u2014]", "-")
  h <- str_replace_all(h, "\\\\s*([+\\\\->_*])\\\\s*", "\\\\1")
  h <- str_replace_all(h, "\\\\s+", "")
  if (str_detect(h, regex("^(NM_|NR_|ENST|LRG_|NC_).*:", ignore_case = TRUE))) {
    h <- sub("^.*:", "", h)
  }
  h <- str_replace(h, "\\\\(p\\\\.[^)]+\\\\)$", "")
  if (!str_detect(h, "^[cgnprm]\\\\.")) {
    h <- paste0("c.", h)
  }
  h
}

# Coincidencia estricta HGVS para evitar falsos positivos en +/- (ej. c.123+1G>A != c.123+10G>A)
coincide_hgvs_estricto <- function(texto_candidato, hgvs_objetivo) {
  if (is.na(texto_candidato) || !nzchar(texto_candidato)) return(FALSE)
  cand <- str_replace_all(texto_candidato, "[\\u2212\\u2013\\u2014]", "-")
  sin_bases <- str_replace(hgvs_objetivo, "(del|dup)[ACGTNacgtn]+$", "\\\\1")
  objetivos <- unique(c(hgvs_objetivo, sin_bases))
  for (obj in objetivos) {
    esc <- str_escape(obj)
    patron <- paste0("(^|:|\\\\s)", esc, "($|\\\\s|\\\\(|,|;)")
    if (str_detect(cand, regex(patron, ignore_case = TRUE))) return(TRUE)
    cand_sin <- str_replace_all(cand, "(del|dup)[ACGTNacgtn]+(?=$|\\\\s|\\\\(|,|;)", "\\\\1")
    if (str_detect(cand_sin, regex(patron, ignore_case = TRUE))) return(TRUE)
  }
  FALSE
}

# ------------------------------------------------------------------------------
# 2. RESOLUCIÓN DE ÚLTIMO MANE SELECT (TOLERANTE A FALLOS: nunca detiene el lote)
# ------------------------------------------------------------------------------
resolver_mane_select <- function(gen) {
  tryCatch({
    if (is.na(gen) || !nzchar(gen)) return(list(transcript = "", warning = "Gen vacío."))
    req_gene <- request(paste0(
      "https://rest.ensembl.org/lookup/symbol/homo_sapiens/",
      URLencode(gen, reserved = TRUE),
      "?expand=1;content-type=application/json"
    )) |> req_timeout(8) |> req_error(is_error = function(resp) FALSE)

    resp_gene_raw <- req_perform(req_gene)
    if (resp_status(resp_gene_raw) != 200) {
      return(list(
        transcript = "",
        warning = sprintf("Ensembl no encontró MANE Select para %s (HTTP %d); continúa por gen y HGVS.", gen, resp_status(resp_gene_raw))
      ))
    }
    resp_gene <- resp_body_json(resp_gene_raw)
    ensg_id <- resp_gene$id
    if (is.null(ensg_id) || !nzchar(ensg_id)) {
      return(list(transcript = "", warning = sprintf("Sin identificador Ensembl para %s; continúa por gen y HGVS.", gen)))
    }

    req_mane <- request(paste0(
      "https://rest.ensembl.org/overlap/id/",
      URLencode(ensg_id, reserved = TRUE),
      "?feature=mane;content-type=application/json"
    )) |> req_timeout(8) |> req_error(is_error = function(resp) FALSE)

    resp_mane_raw <- req_perform(req_mane)
    if (resp_status(resp_mane_raw) == 200) {
      mane_list <- resp_body_json(resp_mane_raw)
      for (item in mane_list) {
        if (identical(item$type, "MANE_Select") && !is.null(item$refseq_match) && startsWith(item$refseq_match, "NM_")) {
          return(list(transcript = item$refseq_match, warning = ""))
        }
      }
    }
    list(transcript = "", warning = sprintf("Sin MANE Select disponible para %s; continúa por gen y HGVS.", gen))
  }, error = function(e) {
    list(
      transcript = "",
      warning = sprintf("Fallo al consultar MANE Select para %s (%s); la ejecución continuó sin detenerse.", gen, conditionMessage(e))
    )
  })
}

# Normalización flexible de HGVS.p y priorización racional de transcritos (MANE -> Canónico -> No canónico)
normalizar_proteina <- function(p_raw) {
  p <- str_trim(as.character(p_raw %||% ""))
  if (!nzchar(p)) return("")
  p <- str_replace_all(p, "\\\\s+", "")
  p <- str_replace(p, "^\\\\((.+)\\\\)$", "\\\\1")
  if (str_detect(p, regex("^(NP_|ENSP).*:", ignore_case = TRUE))) p <- sub("^.*:", "", p)
  p <- str_replace(p, "^p\\\\.\\\\((.+)\\\\)$", "p.\\\\1")
  if (!str_detect(p, regex("^p\\\\.", ignore_case = TRUE))) p <- paste0("p.", p)
  p
}

coincide_proteina <- function(p_cand, p_obj) {
  if (!nzchar(p_cand) || !nzchar(p_obj)) return(FALSE)
  norm_key <- function(s) {
    k <- tolower(sub("^p\\\\.", "", normalizar_proteina(s)))
    k <- str_replace_all(k, "\\\\*", "ter")
    k
  }
  k1 <- norm_key(p_cand)
  k2 <- norm_key(p_obj)
  identical(k1, k2) || identical(str_replace(k1, "fs.*$", "fs"), str_replace(k2, "fs.*$", "fs"))
}

resolver_transcrito_por_proteina <- function(gen, hgvs_c, hgvs_p, delay_sec) {
  mane <- resolver_mane_select(gen)
  mane_acc <- mane$transcript %||% ""
  mane_base <- sub("\\\\..*$", "", mane_acc)
  p_obj <- normalizar_proteina(hgvs_p)

  # 1. Buscar coincidencias exactas HGVS.c + HGVS.p en ClinVar y puntuar por prioridad racional
  tryCatch({
    Sys.sleep(max(0.38, delay_sec))
    termino <- sprintf('("%s"[gene] AND "%s")', gen, hgvs_c)
    s_url <- paste0("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=clinvar&retmode=json&retmax=25&term=", URLencode(termino, reserved = TRUE))
    s_res <- req_perform(request(s_url) |> req_timeout(12)) |> resp_body_json()
    ids <- unlist(s_res$esearchresult$idlist)
    if (length(ids) > 0) {
      Sys.sleep(max(0.38, delay_sec))
      sum_url <- paste0("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=clinvar&retmode=json&id=", paste(ids, collapse = ","))
      sum_res <- req_perform(request(sum_url) |> req_timeout(12)) |> resp_body_json()
      best <- NULL
      best_score <- -1
      for (id in ids) {
        rec <- sum_res$result[[as.character(id)]]
        if (is.null(rec) || is.null(rec$title)) next
        titulo <- as.character(rec$title)
        if (!coincide_hgvs_estricto(titulo, hgvs_c)) next
        m_p <- str_match(titulo, "\\\\((p\\\\.[^)]+)\\\\)")
        if (is.na(m_p[1, 2]) || !coincide_proteina(m_p[1, 2], p_obj)) next
        m_tx <- str_match(titulo, "(N[MR]_[0-9]+\\\\.[0-9]+)")
        tx <- if (!is.na(m_tx[1, 2])) m_tx[1, 2] else mane_acc
        tx_base <- sub("\\\\..*$", "", tx)
        tx_ver <- suppressWarnings(as.integer(sub("^.*\\\\.", "", tx)))
        if (is.na(tx_ver)) tx_ver <- 0L
        if (nzchar(mane_base) && identical(tx_base, mane_base)) {
          sc <- if (identical(tx, mane_acc)) 4000L + tx_ver else 3500L + tx_ver
          src <- if (identical(tx, mane_acc)) "MANE Select (Ensembl)" else "MANE Select (versión previa)"
        } else {
          sc <- 1000L + tx_ver
          src <- "No canónico / RefSeq ClinVar"
        }
        if (sc > best_score) {
          best_score <- sc
          best <- list(transcript = tx, source = paste0(src, " · Coincidencia exacta (", m_p[1, 2], ")"), matched = TRUE)
        }
      }
      if (!is.null(best)) return(best)
    }
  }, error = function(e) NULL)

  # 2. Respaldo si no hay coincidencia exacta con HGVS.p
  list(
    transcript = mane_acc,
    source = paste0(if (nzchar(mane_acc)) "MANE Select (Ensembl)" else "No resuelto", " · SIN COINCIDENCIA con ", p_obj),
    matched = FALSE
  )
}

# ------------------------------------------------------------------------------
# 3. TRADUCCIÓN DE VEREDICTOS Y FUERZA DE REVISIÓN CLINVAR
# ------------------------------------------------------------------------------
traducir_veredicto <- function(veredicto_en) {
  v <- tolower(str_trim(as.character(veredicto_en)))
  if (str_detect(v, "conflicting")) return(list(cat = "conflicting", es = "Interpretación conflictiva"))
  if (str_detect(v, "uncertain significance|^vus$")) return(list(cat = "vus", es = "Significado incierto (VUS)"))
  if (str_detect(v, "pathogenic/likely pathogenic")) return(list(cat = "pathogenic", es = "Patogénica / Prob. patogénica"))
  if (str_detect(v, "likely pathogenic")) return(list(cat = "likely_pathogenic", es = "Probablemente patogénica"))
  if (str_detect(v, "pathogenic") && !str_detect(v, "benign")) return(list(cat = "pathogenic", es = "Patogénica"))
  if (str_detect(v, "benign/likely benign")) return(list(cat = "benign", es = "Benigna / Prob. benigna"))
  if (str_detect(v, "likely benign")) return(list(cat = "likely_benign", es = "Probablemente benigna"))
  if (str_detect(v, "benign")) return(list(cat = "benign", es = "Benigna"))
  list(cat = "vus", es = ifelse(nzchar(veredicto_en), veredicto_en, "No clasificada"))
}

traducir_fuerza_clinvar <- function(review_status) {
  s <- tolower(str_trim(as.character(review_status)))
  if (str_detect(s, "practice guideline")) return("★★★★ Guía práctica clínica (4/4)")
  if (str_detect(s, "reviewed by expert panel")) return("★★★ Revisado por panel de expertos (3/4)")
  if (str_detect(s, "multiple submitters, no conflicts")) return("★★ Múltiples remitentes, sin conflicto (2/4)")
  if (str_detect(s, "conflicting")) return("★ Criterios proporcionados, conflicto entre remitentes (1/4)")
  if (str_detect(s, "single submitter")) return("★ Criterios proporcionados, un remitente (1/4)")
  if (str_detect(s, "no assertion criteria")) return("☆ Sin criterios de aserción (0/4)")
  ifelse(nzchar(review_status), review_status, "Sin especificar")
}

# ------------------------------------------------------------------------------
# 4. CONSULTA NCBI CLINVAR CON LATENCIA Y PARSEO XML VCV (SCV SUBMISSIONS)
# ------------------------------------------------------------------------------
ncbi_get <- function(url, delay_sec = 0.45) {
  Sys.sleep(max(0.35, delay_sec))
  api_key <- Sys.getenv("NCBI_API_KEY", unset = "")
  full_url <- if (nzchar(api_key)) paste0(url, "&api_key=", URLencode(api_key, reserved = TRUE)) else url
  request(full_url) |>
    req_user_agent("ClinVarMapperR/1.1") |>
    req_retry(max_tries = 3, backoff = ~ 1.5) |>
    req_timeout(15) |>
    req_perform()
}

consultar_clinvar_vcv <- function(gen, hgvs_norm, transcrito, delay_sec = 0.45) {
  sin_bases <- str_replace(hgvs_norm, "(del|dup)[ACGTNacgtn]+$", "\\\\1")
  # Comillas dobles obligatorias en Entrez para que +/- en intrónicas sean literales
  clausulas <- c()
  if (nzchar(transcrito)) {
    clausulas <- c(
      clausulas,
      sprintf('"%s(%s):%s"', transcrito, gen, hgvs_norm),
      sprintf('"%s:%s"', transcrito, hgvs_norm)
    )
  }
  clausulas <- c(clausulas, sprintf('("%s"[gene] AND "%s")', gen, hgvs_norm))
  if (sin_bases != hgvs_norm) {
    clausulas <- c(clausulas, sprintf('("%s"[gene] AND "%s")', gen, sin_bases))
  }
  terminos <- c(paste(unique(clausulas), collapse = " OR "))

  matched_id <- NULL
  matched_summary <- NULL

  for (term in terminos) {
    esearch_url <- paste0(
      "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=clinvar&retmode=json&retmax=15&term=",
      URLencode(term, reserved = TRUE)
    )
    res_search <- tryCatch(ncbi_get(esearch_url, delay_sec) |> resp_body_json(), error = function(e) NULL)
    ids <- unlist(res_search$esearchresult$idlist)
    if (length(ids) == 0) next

    esum_url <- paste0(
      "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=clinvar&retmode=json&id=",
      paste(ids, collapse = ",")
    )
    res_sum <- tryCatch(ncbi_get(esum_url, delay_sec) |> resp_body_json(), error = function(e) NULL)
    if (is.null(res_sum$result)) next

    for (vid in ids) {
      rec <- res_sum$result[[as.character(vid)]]
      if (is.null(rec)) next
      cands <- c(rec$title %||% "")
      if (!is.null(rec$variation_set)) {
        for (vs in rec$variation_set) {
          cands <- c(cands, vs$variation_name %||% "", vs$cdna_change %||% "", unlist(vs$aliases))
        }
      }
      if (any(vapply(cands, coincide_hgvs_estricto, logical(1), hgvs_objetivo = hgvs_norm))) {
        matched_id <- as.character(vid)
        matched_summary <- rec
        break
      }
    }
    if (!is.null(matched_id)) break
  }

  if (is.null(matched_id)) return(NULL)

  # Descargar VCV XML completo para extraer todas las submissions SCV (conflictos y comentarios VUS)
  efetch_url <- paste0(
    "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=clinvar&rettype=vcv&is_variationid&id=",
    matched_id
  )
  xml_doc <- tryCatch(read_xml(resp_body_string(ncbi_get(efetch_url, delay_sec))), error = function(e) NULL)

  verdict_en <- matched_summary$germline_classification$description %||%
    matched_summary$clinical_significance$description %||% "Not provided"
  verdict_date <- matched_summary$germline_classification$last_evaluated %||%
    matched_summary$clinical_significance$last_evaluated %||% "No disponible"
  review_status <- matched_summary$germline_classification$review_status %||%
    matched_summary$clinical_significance$review_status %||% ""
  accession <- matched_summary$accession %||% paste0("VCV", str_pad(matched_id, 9, pad = "0"))

  submissions <- list()
  if (!is.null(xml_doc)) {
    acc_attr <- xml_attr(xml_find_first(xml_doc, ".//VariationArchive"), "Accession")
    if (!is.na(acc_attr) && nzchar(acc_attr)) accession <- acc_attr

    gc_node <- xml_find_first(xml_doc, ".//ClassifiedRecord/Classifications/GermlineClassification")
    if (!inherits(gc_node, "xml_missing")) {
      d <- xml_text(xml_find_first(gc_node, "./Description"))
      r <- xml_text(xml_find_first(gc_node, "./ReviewStatus"))
      dt <- xml_attr(gc_node, "DateLastEvaluated")
      if (!is.na(d) && nzchar(d)) verdict_en <- d
      if (!is.na(r) && nzchar(r)) review_status <- r
      if (!is.na(dt) && nzchar(dt)) verdict_date <- dt
    }

    assertions <- xml_find_all(xml_doc, ".//ClinicalAssertionList/ClinicalAssertion")
    for (a in assertions) {
      sub_acc <- xml_find_first(a, "./ClinVarAccession")
      submitter <- xml_attr(sub_acc, "SubmitterName")
      if (is.na(submitter) || !nzchar(submitter)) {
        submitter <- xml_attr(xml_find_first(a, "./ClinVarSubmissionID"), "submitter")
      }
      if (is.na(submitter) || !nzchar(submitter)) submitter <- "Remitente no especificado"

      cls_node <- xml_find_first(a, "./Classification")
      sub_verdict <- xml_text(xml_find_first(cls_node, "./GermlineClassification"))
      if (is.na(sub_verdict) || !nzchar(sub_verdict)) {
        sub_verdict <- xml_text(xml_find_first(a, ".//ClinicalSignificance/Description"))
      }
      sub_date <- xml_attr(cls_node, "DateLastEvaluated")
      if (is.na(sub_date) || !nzchar(sub_date)) sub_date <- xml_attr(sub_acc, "DateUpdated")
      if (is.na(sub_date) || !nzchar(sub_date)) sub_date <- "Sin fecha"
      sub_comment <- xml_text(xml_find_first(cls_node, "./Comment"))

      submissions[[length(submissions) + 1]] <- list(
        submitter = submitter,
        verdict_en = sub_verdict %||% "No especificado",
        verdict_es = traducir_veredicto(sub_verdict %||% "")$es,
        date = sub_date,
        comment = ifelse(is.na(sub_comment), "", sub_comment)
      )
    }
  }

  tr <- traducir_veredicto(verdict_en)
  detalle <- ""
  if (tr$cat == "conflicting" && length(submissions) > 0) {
    n_b <- 0L; n_lb <- 0L; n_vus <- 0L; n_lp <- 0L; n_p <- 0L
    for (s in submissions) {
      sv <- tolower(as.character(s$verdict_en %||% s$verdict_es %||% ""))
      if (str_detect(sv, "likely benign|probablemente benign")) {
        n_lb <- n_lb + 1L
      } else if (str_detect(sv, "benign")) {
        n_b <- n_b + 1L
      } else if (str_detect(sv, "uncertain|vus|incierto")) {
        n_vus <- n_vus + 1L
      } else if (str_detect(sv, "likely pathogenic|probablemente patog")) {
        n_lp <- n_lp + 1L
      } else if (str_detect(sv, "pathogenic|patog")) {
        n_p <- n_p + 1L
      }
    }
    detalle <- sprintf(
      "Benignas: %d | Probablemente benignas: %d | VUS: %d | Probablemente patogénicas: %d | Patogénicas: %d",
      n_b, n_lb, n_vus, n_lp, n_p
    )
  } else if (tr$cat == "vus") {
    comentarios <- vapply(submissions, function(s) s$comment, character(1))
    comentarios <- comentarios[nzchar(comentarios)]
    if (length(comentarios) > 0) {
      detalle <- str_trunc(comentarios[1], 320)
    } else {
      remitentes <- unique(vapply(submissions, function(s) s$submitter, character(1)))
      detalle <- sprintf(
        "Clasificada como VUS (%d remitente/s: %s) por evidencia clínica o funcional insuficiente.",
        length(submissions), paste(head(remitentes, 3), collapse = ", ")
      )
    }
  }

  list(
    found = TRUE,
    category = tr$cat,
    verdict_es = tr$es,
    verdict_date = verdict_date,
    review_strength = traducir_fuerza_clinvar(review_status),
    source = sprintf("ClinVar (%s)", accession),
    url = paste0("https://www.ncbi.nlm.nih.gov/clinvar/variation/", matched_id, "/"),
    detalle_adicional = detalle,
    submissions = submissions
  )
}

# ------------------------------------------------------------------------------
# 5. FALLBACK FRANKLIN + MOTOR ACMG (Ensembl VEP + gnomAD)
# ------------------------------------------------------------------------------
mapear_franklin_acmg <- function(gen, hgvs_norm, transcrito) {
  hgvs_q <- if (nzchar(transcrito)) paste0(transcrito, ":", hgvs_norm) else paste0(gen, ":", hgvs_norm)
  vep_url <- paste0(
    "https://rest.ensembl.org/vep/human/hgvs/",
    URLencode(hgvs_q, reserved = TRUE),
    "?content-type=application/json&canonical=1&mane=1"
  )
  vep <- tryCatch(request(vep_url) |> req_timeout(8) |> req_perform() |> resp_body_json(), error = function(e) NULL)
  if (is.null(vep) || length(vep) == 0) {
    return(list(
      found = FALSE,
      category = "franklin",
      verdict_es = "No en ClinVar — Sin resolución genómica",
      verdict_date = format(Sys.Date(), "%Y-%m-%d"),
      review_strength = "Sin criterios ACMG automáticos",
      source = "Franklin / Ensembl VEP",
      url = "https://franklin.genoox.com/clinical-db/home",
      detalle_adicional = sprintf("No localizada en ClinVar ni resuelta en VEP para %s.", hgvs_q),
      submissions = list()
    ))
  }

  hit <- vep[[1]]
  chr <- sub("^chr", "", as.character(hit$seq_region_name %||% ""))
  pos <- hit$start %||% NA
  alelos <- strsplit(hit$allele_string %||% "-/-", "/")[[1]]
  ref <- alelos[1]; alt <- alelos[2]
  gkey <- sprintf("chr%s-%s-%s-%s-hg38", chr, pos, ref, alt)
  franklin_url <- paste0("https://franklin.genoox.com/clinical-db/variant/snp/", gkey)

  consequence <- hit$most_severe_consequence %||% "unknown"
  criterios <- c()
  puntos <- 0

  es_splice_canonico <- str_detect(hgvs_norm, "[+-][12]([^0-9]|$)")
  if (str_detect(consequence, "stop_gained|frameshift|splice_donor|splice_acceptor|start_lost") || es_splice_canonico) {
    criterios <- c(criterios, "PVS1")
    puntos <- puntos + 8
  }

  mv_q <- if (nchar(ref) == 1 && nchar(alt) == 1) sprintf("chr%s:g.%s%s>%s", chr, pos, ref, alt) else paste(gen, hgvs_norm)
  mv_url <- paste0(
    "https://myvariant.info/v1/query?q=", URLencode(mv_q, reserved = TRUE),
    "&assembly=hg38&size=1&fields=gnomad_exome.af.af,gnomad_genome.af.af,dbnsfp.revel.score,cadd.phred"
  )
  mv <- tryCatch(request(mv_url) |> req_timeout(8) |> req_perform() |> resp_body_json(), error = function(e) NULL)
  gnomad_af <- NA_real_
  if (!is.null(mv$hits) && length(mv$hits) > 0) {
    h0 <- mv$hits[[1]]
    afs <- na.omit(c(h0$gnomad_exome$af$af %||% NA_real_, h0$gnomad_genome$af$af %||% NA_real_))
    if (length(afs) > 0) gnomad_af <- max(afs)
  }

  if (!is.na(gnomad_af) && gnomad_af > 0.05) {
    criterios <- c(criterios, "BA1"); puntos <- puntos - 8
  } else if (!is.na(gnomad_af) && gnomad_af > 0.01) {
    criterios <- c(criterios, "BS1"); puntos <- puntos - 4
  } else if (is.na(gnomad_af) || gnomad_af < 0.0001) {
    criterios <- c(criterios, "PM2_Supporting"); puntos <- puntos + 1
  }

  cls_acmg <- if ("BA1" %in% criterios || puntos <= -7) {
    "Benigna (ACMG)"
  } else if (puntos >= 10) {
    "Patogénica (ACMG)"
  } else if (puntos >= 6) {
    "Probablemente patogénica (ACMG)"
  } else if (puntos <= -2) {
    "Probablemente benigna (ACMG)"
  } else {
    "Significado incierto (VUS)"
  }

  crit_txt <- if (length(criterios) > 0) paste(criterios, collapse = ", ") else "Sin criterios disparados"
  resumen <- sprintf(
    "Franklin / ACMG: %s (%s) [%s]. Consecuencia: %s. Enlace: %s",
    cls_acmg, crit_txt, gkey, consequence, franklin_url
  )

  list(
    found = FALSE,
    category = "franklin",
    verdict_es = paste0("No en ClinVar — ", cls_acmg),
    verdict_date = format(Sys.Date(), "%Y-%m-%d"),
    review_strength = paste0("ACMG: ", crit_txt),
    source = "Franklin / Motor ACMG (VEP + gnomAD)",
    url = franklin_url,
    detalle_adicional = resumen,
    submissions = list()
  )
}

# Datos de ejemplo en formato tabular (incluye columna extra no evaluada: Veredicto_Previo)
ejemplo_inicial <- tibble(
  Gen_HGNC = c("BRCA1", "BRCA2", "CFTR", "CHEK2", "TTN", "TTN"),
  Cambio_HGVS = c("c.5277+1G>A", "c.5946del", "c.2562T>G", "c.470T>C", "c.1000A>T", "c.1000A>C"),
  Transcrito = c("NM_007294.4", "NM_000059.4", "NM_000492.4", "NM_007194.4", "NM_001267550.2", "NM_001267550.2"),
  Veredicto_Previo = c("Patogénica", "Patogénica", "VUS", "Probablemente patogénica", "VUS", "Sin clasificar")
)

# ------------------------------------------------------------------------------
# 6. INTERFAZ SHINY (bslib) — INPUT TABULAR EDITABLE + COLUMNAS EXTRA
# ------------------------------------------------------------------------------
ui <- page_fluid(
  theme = bs_theme(version = 5, bootswatch = "flatly", primary = "#007A33"),
  title = "ClinVar Germline Re-Mapper (R Shiny)",
  tags$head(tags$style(HTML("
    .tooltip-inner {
      background-color: #FEF9C3 !important;
      color: #1E293B !important;
      border: 1px solid #F59E0B !important;
      text-align: left;
      max-width: 340px;
      box-shadow: 0 6px 18px rgba(15, 23, 42, 0.14);
    }
    .bs-tooltip-auto .tooltip-arrow::before,
    .bs-tooltip-top .tooltip-arrow::before,
    .bs-tooltip-bottom .tooltip-arrow::before {
      border-top-color: #FEF9C3 !important;
      border-bottom-color: #FEF9C3 !important;
    }
    .selectize-input, select.form-select {
      background-color: #FEF9C3 !important;
      border-color: #FCD34D !important;
      color: #0F172A !important;
    }
  "))),
  div(
    class = "py-3 border-bottom mb-3 d-flex justify-content-between align-items-center flex-wrap gap-2",
    h4(
      class = "m-0 fw-bold",
      span("ClinVar Germline ", style = "color: #007A33;"),
      span("Re-Mapper", style = "color: #5B9A3C;"),
      span(" (R Shiny)", style = "color: #64748B; font-size: 0.85rem; font-weight: 500;")
    ),
    div(
      class = "d-flex gap-2",
      actionButton("btn_ejecutar", "Ejecutar mapeo", class = "btn-primary"),
      downloadButton("btn_excel", "Exportar Excel (.xlsx)", class = "btn-outline-secondary")
    )
  ),
  card(
    card_header(
      span(
        "1. Tabla editable de variantes (doble clic en cualquier celda para modificar) ",
        bslib::tooltip(
          icon("circle-info"),
          "1º Óptimo: 3 col. (Gen HGNC + HGVS.c + Transcrito). 2º Si falta transcrito: 3 col. con HGVS.p (prioriza MANE más reciente -> anterior -> canónicos -> no canónicos). 3º Último recurso: 2 col. (Gen + HGVS.c con último MANE Select). Columnas extra a la derecha (ej. Veredicto_Previo) se conservan sin evaluar en el Excel."
        )
      )
    ),
    card_body(
      layout_columns(
        col_widths = c(4, 3, 3, 2),
        selectInput(
          "modo_columnas",
          "Columnas evaluadas",
          choices = c(
            "3 col: Gen + HGVS.c + Transcrito (Óptimo · Recomendado)" = "3col",
            "3 col: Gen + HGVS.c + HGVS.p (Si falta transcrito · Verifica proteína)" = "3col_protein",
            "2 col: Gen + HGVS.c (Solo sin transcrito ni HGVS.p · MANE Select)" = "2col"
          ),
          selected = "3col"
        ),
        fileInput("archivo_csv", "Importar CSV / TSV", accept = c(".csv", ".tsv", ".txt")),
        div(
          textInput("nueva_col_extra", "Añadir columna extra (no evaluada)", value = "Veredicto_Previo"),
          div(
            class = "d-flex flex-wrap gap-1",
            actionButton("btn_add_col", "+ Añadir columna extra", class = "btn-sm btn-outline-secondary"),
            actionButton("btn_del_extra_cols", "Eliminar columnas extra", class = "btn-sm btn-outline-danger")
          )
        ),
        div(
          class = "pt-4 d-flex flex-column gap-2",
          actionButton("btn_add_row", "+ Añadir fila", class = "btn-sm btn-outline-primary"),
          actionButton("btn_aclarar_tabla", "Aclarar tabla", class = "btn-sm btn-outline-danger"),
          sliderInput(
            "latencia_ms",
            span(
              "Latencia NCBI (ms) ",
              bslib::tooltip(
                icon("circle-info"),
                "Cada variante se consulta individualmente con NCBI, que limita a 3 consultas por segundo por IP (mínimo 350 ms entre peticiones para evitar bloqueos)."
              )
            ),
            min = 350, max = 2000, value = 450, step = 50
          ),
          checkboxInput(
            "ignorar_cache",
            span(
              "Omitir caché local ",
              bslib::tooltip(
                icon("circle-info"),
                "Déjalo desmarcado para recuperar al instante variantes ya guardadas en disco sin esperar a NCBI. Márcalo solo si deseas forzar una consulta nueva en vivo."
              )
            ),
            FALSE
          )
        )
      ),
      conditionalPanel(
        condition = "input.modo_columnas == '3col_protein'",
        div(
          class = "alert alert-success p-2 small",
          strong("Verificación por cambio proteico (HGVS.p): "),
          "Alternativa cuando falta el transcrito (el modo óptimo es 3 col. con transcrito). Prioriza 1º MANE (más nuevo a anterior), 2º canónicos y 3º no canónicos, reportando el transcrito y versión exactos en la salida. ",
          strong("Aviso: "),
          "este modo puede ser el más lento, ya que evaluar múltiples transcritos multiplica el número de consultas y la latencia total."
        )
      ),
      conditionalPanel(
        condition = "input.modo_columnas == '2col'",
        div(
          class = "alert alert-warning p-2 small",
          strong("Advertencia MANE Select (último recurso): "),
          "Úsalo solo si no dispones ni de transcrito ni de HGVS.p. Se aplicará el último MANE Select de Ensembl; si falla en algún gen, continuará buscando por gen y HGVS.c."
        )
      ),
      DTOutput("tabla_input_editable")
    )
  ),
  navset_card_tab(
    nav_panel("2. Resultados (con columnas extra conservadas)", DTOutput("tabla_resultados")),
    nav_panel("3. Historial en tiempo real", DTOutput("tabla_historial")),
    nav_panel(
      "4. Caché local",
      p("Los resultados consultados se almacenan localmente en ./clinvar_cache_local para evitar bloqueos de IP en NCBI."),
      actionButton("btn_limpiar_cache", "Vaciar caché local", class = "btn-outline-danger btn-sm")
    )
  )
)

# ------------------------------------------------------------------------------
# 7. SERVIDOR SHINY
# ------------------------------------------------------------------------------
server <- function(input, output, session) {
  rv <- reactiveValues(
    tabla_entrada = ejemplo_inicial,
    resultados = NULL,
    historial = tibble(
      Hora = character(),
      Gen = character(),
      HGVS = character(),
      Transcrito = character(),
      Origen = character(),
      Latencia_ms = numeric(),
      Veredicto = character()
    )
  )

  # Importar CSV directamente a la tabla editable (conservando todas las columnas extra)
  observeEvent(input$archivo_csv, {
    req(input$archivo_csv)
    df <- tryCatch(
      readr::read_delim(input$archivo_csv$datapath, delim = NULL, show_col_types = FALSE),
      error = function(e) NULL
    )
    if (!is.null(df) && nrow(df) > 0) {
      rv$tabla_entrada <- as_tibble(mutate(df, across(everything(), ~ ifelse(is.na(.x), "", as.character(.x)))))
    }
  })

  # Editar celdas directamente en la tabla de entrada
  observeEvent(input$tabla_input_editable_cell_edit, {
    info <- input$tabla_input_editable_cell_edit
    df <- rv$tabla_entrada
    r <- info$row
    c <- info$col + 1 # rownames = FALSE -> col es 0-based
    if (r >= 1 && r <= nrow(df) && c >= 1 && c <= ncol(df)) {
      df[[c]][r] <- as.character(info$value)
      rv$tabla_entrada <- df
    }
  })

  # Añadir nueva fila editable
  observeEvent(input$btn_add_row, {
    df <- rv$tabla_entrada
    nueva_fila <- as_tibble(setNames(as.list(rep("", ncol(df))), names(df)))
    rv$tabla_entrada <- bind_rows(df, nueva_fila)
  })

  # Añadir columna extra no evaluada (ej. Veredicto_Previo)
  observeEvent(input$btn_add_col, {
    col_name <- str_trim(input$nueva_col_extra %||% "")
    req(nzchar(col_name))
    df <- rv$tabla_entrada
    if (!(col_name %in% names(df))) {
      df[[col_name]] <- ""
      rv$tabla_entrada <- df
    }
  })

  # Eliminar todas las columnas extra no evaluadas (conservando las columnas evaluadas)
  observeEvent(input$btn_del_extra_cols, {
    df <- rv$tabla_entrada
    n_col_eval <- if (input$modo_columnas == "2col") 2 else 3
    if (ncol(df) > n_col_eval) {
      rv$tabla_entrada <- df[, seq_len(n_col_eval), drop = FALSE]
      showNotification("Columnas extra eliminadas correctamente.", type = "message")
    }
  })

  # Aclarar tabla importada (reinicia filas, columnas extra y resultados)
  observeEvent(input$btn_aclarar_tabla, {
    rv$tabla_entrada <- if (input$modo_columnas == "3col") {
      tibble(Gen_HGNC = "", HGVS_c = "", Transcrito = "")
    } else if (input$modo_columnas == "3col_protein") {
      tibble(Gen_HGNC = "", HGVS_c = "", HGVS_p = "")
    } else {
      tibble(Gen_HGNC = "", HGVS_c = "")
    }
    rv$resultados <- NULL
    showNotification("Tabla aclarada correctamente.", type = "message")
  })

  output$tabla_input_editable <- renderDT({
    datatable(
      rv$tabla_entrada,
      editable = list(target = "cell"),
      rownames = FALSE,
      options = list(pageLength = 10, scrollX = TRUE, dom = "tip")
    )
  })

  observeEvent(input$btn_ejecutar, {
    df <- rv$tabla_entrada
    req(df, nrow(df) > 0)
    n_col_eval <- if (input$modo_columnas == "2col") 2 else 3
    if (ncol(df) < n_col_eval) {
      showNotification(sprintf("Se requieren al menos %d columnas.", n_col_eval), type = "error")
      return()
    }

    delay_sec <- input$latencia_ms / 1000
    n <- nrow(df)
    out_rows <- vector("list", n)
    t_inicio_lote <- Sys.time()

    fmt_seg <- function(seg) {
      s <- max(0L, as.integer(round(seg)))
      sprintf("%02d:%02d", s %/% 60L, s %% 60L)
    }

    withProgress(message = "Mapeando variantes en ClinVar / Franklin...", value = 0, {
      for (i in seq_len(n)) {
        t0 <- Sys.time()
        gen <- toupper(str_trim(as.character(df[[1]][i])))
        hgvs_raw <- str_trim(as.character(df[[2]][i]))
        if (!nzchar(gen) || !nzchar(hgvs_raw)) next

        hgvs_norm <- normalizar_hgvs(hgvs_raw)
        trans_in <- if (input$modo_columnas == "3col") str_trim(as.character(df[[3]][i])) else ""
        prot_in <- if (input$modo_columnas == "3col_protein") normalizar_proteina(df[[3]][i]) else ""

        # Bloque tolerante a fallos por variante: un colapso en MANE Select nunca detiene el lote
        res <- tryCatch({
          key_3 <- if (input$modo_columnas == "3col") trans_in else if (input$modo_columnas == "3col_protein") prot_in else "MANE"
          cache_key <- tolower(gsub("[^a-zA-Z0-9]", "_", paste(input$modo_columnas, gen, hgvs_norm, key_3, sep = "_")))
          cached <- if (!input$ignorar_cache) local_cache$get(cache_key) else key_missing()

          if (!is.key_missing(cached)) {
            cached$from_cache <- TRUE
            cached
          } else {
            trans_usado <- trans_in
            origen_tx <- if (nzchar(trans_in)) "Usuario" else "No resuelto"
            if (input$modo_columnas == "3col_protein" && nzchar(prot_in)) {
              prot_res <- resolver_transcrito_por_proteina(gen, hgvs_norm, prot_in, delay_sec)
              trans_usado <- prot_res$transcript
              origen_tx <- prot_res$source
            } else if (!nzchar(trans_usado)) {
              mane_res <- resolver_mane_select(gen)
              trans_usado <- mane_res$transcript
              origen_tx <- if (nzchar(trans_usado)) "MANE Select (Ensembl)" else "No resuelto"
            }
            ans <- consultar_clinvar_vcv(gen, hgvs_norm, trans_usado, delay_sec)
            if (is.null(ans)) {
              ans <- mapear_franklin_acmg(gen, hgvs_norm, trans_usado)
            }
            ans$transcrito_usado <- trans_usado
            ans$origen_transcrito <- origen_tx
            ans$from_cache <- FALSE
            local_cache$set(cache_key, ans)
            ans
          }
        }, error = function(e) {
          list(
            found = FALSE,
            category = "error",
            verdict_es = paste0("Error (continuó lote): ", conditionMessage(e)),
            verdict_date = "No disponible",
            review_strength = "—",
            source = "Error",
            detalle_adicional = "",
            transcrito_usado = trans_in,
            origen_transcrito = "Error",
            from_cache = FALSE
          )
        })

        lat_ms <- round(as.numeric(difftime(Sys.time(), t0, units = "secs")) * 1000)

        rv$historial <- bind_rows(
          tibble(
            Hora = format(Sys.time(), "%H:%M:%S"),
            Gen = gen,
            HGVS = hgvs_norm,
            Transcrito = res$transcrito_usado %||% trans_in,
            Origen = ifelse(isTRUE(res$from_cache), "Caché local", res$source),
            Latencia_ms = lat_ms,
            Veredicto = res$verdict_es
          ),
          rv$historial
        )

        # Conservar TODAS las columnas originales (2/3 evaluadas + cualquier columna extra como Veredicto_Previo)
        base_cols <- as.list(df[i, , drop = FALSE])
        base_cols[["Veredicto ClinVar actual"]] <- res$verdict_es
        base_cols[["Fecha veredicto ClinVar actual"]] <- res$verdict_date
        base_cols[["Fuerza veredicto ClinVar actual"]] <- res$review_strength
        base_cols[["Transcrito y versión usados"]] <- ifelse(nzchar(res$transcrito_usado %||% ""), res$transcrito_usado, "No resuelto")
        base_cols[["Origen / Verificación transcrito"]] <- res$origen_transcrito %||% "No resuelto"
        base_cols[["Fuente de la información"]] <- res$source
        base_cols[["Detalle_Condicional"]] <- res$detalle_adicional %||% ""
        out_rows[[i]] <- as_tibble(base_cols)

        transcurrido <- as.numeric(difftime(Sys.time(), t_inicio_lote, units = "secs"))
        ratio_progreso <- i / n
        estimado_total <- transcurrido / ratio_progreso
        restante <- max(0, estimado_total - transcurrido)
        incProgress(
          1 / n,
          detail = sprintf(
            "%d/%d (%.0f%%) · %s %s · Transcurrido: %s · Estimado: %s (restante ~%s)",
            i, n, ratio_progreso * 100, gen, hgvs_norm,
            fmt_seg(transcurrido), fmt_seg(estimado_total), fmt_seg(restante)
          )
        )
      }
    })

    final_df <- bind_rows(Filter(Negate(is.null), out_rows))
    if (nrow(final_df) > 0) {
      if (all(!nzchar(final_df$Detalle_Condicional))) {
        final_df$Detalle_Condicional <- NULL
      } else {
        names(final_df)[names(final_df) == "Detalle_Condicional"] <-
          "Resumen conflicto / Resumen Franklin o VUS"
      }
    }
    rv$resultados <- final_df
  })

  output$tabla_resultados <- renderDT({
    req(rv$resultados)
    datatable(rv$resultados, options = list(pageLength = 25, scrollX = TRUE), rownames = FALSE)
  })

  output$tabla_historial <- renderDT({
    datatable(rv$historial, options = list(pageLength = 25, scrollX = TRUE), rownames = FALSE)
  })

  observeEvent(input$btn_limpiar_cache, {
    local_cache$reset()
    showNotification("Caché local vaciada correctamente.", type = "message")
  })

  output$btn_excel <- downloadHandler(
    filename = function() {
      paste0("ClinVar_Germline_ReMapper_", format(Sys.Date(), "%Y%m%d"), ".xlsx")
    },
    content = function(file) {
      req(rv$resultados)
      df_out <- rv$resultados
      wb <- createWorkbook()
      addWorksheet(wb, "Resultados_ClinVar")
      writeDataTable(wb, "Resultados_ClinVar", df_out, tableStyle = "TableStyleLight9")

      # Código de colores para la columna de nuevos veredictos:
      # B = verde, LB = verde claro, VUS = gris, LP = rojo claro, P = rojo, Conflictiva = morado
      verdict_col <- which(names(df_out) == "Veredicto ClinVar actual")
      if (length(verdict_col) == 1 && nrow(df_out) > 0) {
        st_b    <- createStyle(fgFill = "#2E7D32", fontColour = "#FFFFFF", textDecoration = "bold")
        st_lb   <- createStyle(fgFill = "#C8E6C9", fontColour = "#1B5E20", textDecoration = "bold")
        st_vus  <- createStyle(fgFill = "#D1D5DB", fontColour = "#1F2937", textDecoration = "bold")
        st_lp   <- createStyle(fgFill = "#FECACA", fontColour = "#991B1B", textDecoration = "bold")
        st_p    <- createStyle(fgFill = "#DC2626", fontColour = "#FFFFFF", textDecoration = "bold")
        st_conf <- createStyle(fgFill = "#7E22CE", fontColour = "#FFFFFF", textDecoration = "bold")

        for (r in seq_len(nrow(df_out))) {
          v <- tolower(as.character(df_out[[verdict_col]][r]))
          excel_row <- r + 1
          if (str_detect(v, "conflictiv")) {
            addStyle(wb, "Resultados_ClinVar", st_conf, rows = excel_row, cols = verdict_col, gridExpand = TRUE)
          } else if (str_detect(v, "probablemente patog")) {
            addStyle(wb, "Resultados_ClinVar", st_lp, rows = excel_row, cols = verdict_col, gridExpand = TRUE)
          } else if (str_detect(v, "patog")) {
            addStyle(wb, "Resultados_ClinVar", st_p, rows = excel_row, cols = verdict_col, gridExpand = TRUE)
          } else if (str_detect(v, "probablemente benign")) {
            addStyle(wb, "Resultados_ClinVar", st_lb, rows = excel_row, cols = verdict_col, gridExpand = TRUE)
          } else if (str_detect(v, "benign")) {
            addStyle(wb, "Resultados_ClinVar", st_b, rows = excel_row, cols = verdict_col, gridExpand = TRUE)
          } else if (str_detect(v, "vus|incierto")) {
            addStyle(wb, "Resultados_ClinVar", st_vus, rows = excel_row, cols = verdict_col, gridExpand = TRUE)
          }
        }
      }

      setColWidths(wb, "Resultados_ClinVar", cols = seq_len(ncol(df_out)), widths = "auto")
      saveWorkbook(wb, file, overwrite = TRUE)
    }
  )
}

shinyApp(ui, server)
`;
