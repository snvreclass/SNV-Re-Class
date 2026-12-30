# ==============================================================================
# app.R — SNV Re-Class (R Shiny Application)
# Clinical re-mapping of germline variants in ClinVar and Franklin (ACMG)
# Features:
#  1. Optimal mode: 3 columns (HGNC + HGVS.c + Transcript)
#  2. Alternative mode: 3 columns (HGNC + HGVS.c + HGVS.p) with protein verification
#     and rational prioritization (1st latest MANE -> prior MANE, 2nd Canonical, 3rd Non-canonical)
#  3. Last-resort mode: 2 columns (HGNC + HGVS.c) with MANE Select resolution
#  4. Direct queries & preserved extra columns
#  5. Local cache + NCBI query rate control + real-time history
#  6. Excel export with clinical color coding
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
# 1. LOCAL CACHE
# ------------------------------------------------------------------------------
dir.create("snvreclass_local_cache", showWarnings = FALSE, recursive = TRUE)
local_cache <- cache_disk(
  dir = "snvreclass_local_cache",
  max_size = 200 * 1024^2,
  max_age = 30 * 24 * 3600 # 30 days
)

# Safe HGVS normalization (supports CDS and near-intronic variants)
normalize_hgvs <- function(hgvs) {
  h <- str_trim(as.character(hgvs))
  h <- str_replace_all(h, "[\u2212\u2013\u2014]", "-")
  h <- str_replace_all(h, "\\s*([+\\->_*])\\s*", "\\1")
  h <- str_replace_all(h, "\\s+", "")
  if (str_detect(h, regex("^(NM_|NR_|ENST|LRG_|NC_).*:", ignore_case = TRUE))) {
    h <- sub("^.*:", "", h)
  }
  h <- str_replace(h, "\\(p\\.[^)]+\\)$", "")
  if (!str_detect(h, "^[cgnprm]\\.")) {
    h <- paste0("c.", h)
  }
  h
}

# Strict HGVS matching to avoid false positives on +/- offsets (e.g., c.123+1G>A != c.123+10G>A)
hgvs_match <- function(candidate_txt, target_hgvs) {
  if (is.na(candidate_txt) || !nzchar(candidate_txt)) return(FALSE)
  cand <- str_replace_all(candidate_txt, "[\u2212\u2013\u2014]", "-")
  no_bases <- str_replace(target_hgvs, "(del|dup)[ACGTNacgtn]+$", "\\1")
  targets <- unique(c(target_hgvs, no_bases))
  for (target in targets) {
    esc <- str_escape(target)
    pattern <- paste0("(^|:|\\s)", esc, "($|\\s|\\(|,|;)")
    if (str_detect(cand, regex(pattern, ignore_case = TRUE))) return(TRUE)
    cand_no_bases <- str_replace_all(cand, "(del|dup)[ACGTNacgtn]+(?=$|\\s|\\(|,|;)", "\\1")
    if (str_detect(cand_no_bases, regex(pattern, ignore_case = TRUE))) return(TRUE)
  }
  FALSE
}

# ------------------------------------------------------------------------------
# 2. LATEST MANE SELECT RESOLUTION & PROTEIN MATCHING
# ------------------------------------------------------------------------------
resolve_mane_select <- function(gene) {
  tryCatch({
    if (is.na(gene) || !nzchar(gene)) return(list(transcript = "", warning = "Empty gene symbol."))
    req_gene <- request(paste0(
      "https://rest.ensembl.org/lookup/symbol/homo_sapiens/",
      URLencode(gene, reserved = TRUE),
      "?expand=1;content-type=application/json"
    )) |> req_timeout(8) |> req_error(is_error = function(resp) FALSE)

    resp_gene_raw <- req_perform(req_gene)
    if (resp_status(resp_gene_raw) != 200) {
      return(list(
        transcript = "",
        warning = sprintf("Ensembl did not find MANE Select for %s (HTTP %d); continuing by gene and HGVS.", gene, resp_status(resp_gene_raw))
      ))
    }
    resp_gene <- resp_body_json(resp_gene_raw)
    ensg_id <- resp_gene$id
    if (is.null(ensg_id) || !nzchar(ensg_id)) {
      return(list(transcript = "", warning = sprintf("No Ensembl ID found for %s; continuing by gene and HGVS.", gene)))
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
    list(transcript = "", warning = sprintf("No MANE Select available for %s; continuing by gene and HGVS.", gene))
  }, error = function(e) {
    list(
      transcript = "",
      warning = sprintf("Failed to query MANE Select for %s (%s); execution continued without stopping.", gene, conditionMessage(e))
    )
  })
}

# Flexible HGVS.p normalization and rational transcript prioritization (MANE -> Canonical -> Non-canonical)
normalize_protein <- function(p_raw) {
  p <- str_trim(as.character(p_raw %||% ""))
  if (!nzchar(p)) return("")
  p <- str_replace_all(p, "\\s+", "")
  p <- str_replace(p, "^\\((.+)\\)$", "\\1")
  if (str_detect(p, regex("^(NP_|ENSP).*:", ignore_case = TRUE))) p <- sub("^.*:", "", p)
  p <- str_replace(p, "^p\\.\\((.+)\\)$", "p.\\1")
  if (!str_detect(p, regex("^p\\.", ignore_case = TRUE))) p <- paste0("p.", p)
  p
}

protein_match <- function(p_cand, p_target) {
  if (!nzchar(p_cand) || !nzchar(p_target)) return(FALSE)
  aa1_to_aa3 <- c(
    A = "ala", B = "asx", R = "arg", N = "asn", D = "asp", C = "cys", Q = "gln",
    E = "glu", G = "gly", H = "his", I = "ile", J = "xle", L = "leu", K = "lys",
    M = "met", F = "phe", P = "pro", S = "ser", T = "thr", W = "trp", Y = "tyr",
    V = "val", U = "sec", O = "pyl", Z = "glx", "*" = "ter", X = "ter"
  )
  norm_aa <- function(tok) {
    tok <- str_trim(tok %||% "")
    if (!nzchar(tok)) return("")
    if (tok %in% c("=", "?")) return(tok)
    if (nchar(tok) == 1L) {
      u <- toupper(tok)
      if (u %in% names(aa1_to_aa3)) return(unname(aa1_to_aa3[[u]]))
      return("")
    }
    low <- tolower(tok)
    if (low %in% c("stop", "ter*", "*ter", "stop*", "*stop", "x*", "*x")) return("ter")
    if (low %in% unname(aa1_to_aa3)) return(low)
    ""
  }
  is_no_prot <- function(s) {
    b <- tolower(sub("^p\\.", "", normalize_protein(s)))
    str_detect(b, "^(==?0\\??|0\\??|=|\\?|-|~|\\.|none|n/?a|null|splic(e|ing).*|intron.*|no[_-]?(protein|change))$")
  }
  if (is_no_prot(p_cand) && is_no_prot(p_target)) return(TRUE)
  parse_fs <- function(body) {
    m <- str_match(body, regex("^([A-Za-z*]{1,4})(\\d+)(?:_([A-Za-z*]{1,4})(\\d+))?(?:delins|del)?([A-Za-z*]{1,4})?_?fs(?:(?:\\*|ter|stop|x)+(\\d+|\\?)?|(\\d+|\\?))?$", ignore_case = TRUE))
    if (is.na(m[1, 1])) return(NULL)
    ref_aa <- norm_aa(m[1, 2])
    if (!nzchar(ref_aa)) return(NULL)
    alt_aa <- if (!is.na(m[1, 6]) && nzchar(m[1, 6])) norm_aa(m[1, 6]) else ""
    if (!is.na(m[1, 6]) && nzchar(m[1, 6]) && !nzchar(alt_aa)) return(NULL)
    dist <- if (!is.na(m[1, 7])) m[1, 7] else if (!is.na(m[1, 8])) m[1, 8] else ""
    list(ref = ref_aa, pos = m[1, 3], alt = alt_aa, dist = dist)
  }
  parse_sub <- function(body) {
    m <- str_match(body, regex("^([A-Za-z*]{1,4})(\\d+)>?([A-Za-z*=?]{1,5})$", ignore_case = TRUE))
    if (is.na(m[1, 1])) return(NULL)
    ref_aa <- norm_aa(m[1, 2])
    alt_aa <- norm_aa(m[1, 4])
    if (!nzchar(ref_aa) || !nzchar(alt_aa)) return(NULL)
    list(ref = ref_aa, pos = m[1, 3], alt = alt_aa)
  }
  b1 <- sub("^p\\.", "", normalize_protein(p_cand))
  b2 <- sub("^p\\.", "", normalize_protein(p_target))
  fs1 <- parse_fs(b1); fs2 <- parse_fs(b2)
  if (!is.null(fs1) && !is.null(fs2)) {
    if (!identical(fs1$ref, fs2$ref) || !identical(fs1$pos, fs2$pos)) return(FALSE)
    if (nzchar(fs1$alt) && nzchar(fs2$alt) && !identical(fs1$alt, fs2$alt)) return(FALSE)
    if (str_detect(fs1$dist, "^\\d+$") && str_detect(fs2$dist, "^\\d+$") && !identical(fs1$dist, fs2$dist)) return(FALSE)
    return(TRUE)
  }
  sub1 <- parse_sub(b1); sub2 <- parse_sub(b2)
  if (!is.null(sub1) && !is.null(sub2)) {
    if (identical(sub1$ref, sub2$ref) && identical(sub1$pos, sub2$pos)) {
      if (identical(sub1$alt, sub2$alt)) return(TRUE)
      if ((sub1$alt == "=" || sub1$alt == sub1$ref) && (sub2$alt == "=" || sub2$alt == sub2$ref)) return(TRUE)
    }
  }
  if (!is.null(fs1) && !is.null(sub2) && identical(sub2$alt, "ter") && identical(fs1$ref, sub2$ref) && identical(fs1$pos, sub2$pos)) {
    if ((identical(fs1$alt, "ter") && (!nzchar(fs1$dist) || fs1$dist == "1")) || (!nzchar(fs1$alt) && fs1$dist == "1")) return(TRUE)
  }
  if (!is.null(fs2) && !is.null(sub1) && identical(sub1$alt, "ter") && identical(fs2$ref, sub1$ref) && identical(fs2$pos, sub1$pos)) {
    if ((identical(fs2$alt, "ter") && (!nzchar(fs2$dist) || fs2$dist == "1")) || (!nzchar(fs2$alt) && fs2$dist == "1")) return(TRUE)
  }
  k1 <- str_replace_all(tolower(b1), "\\*", "ter")
  k2 <- str_replace_all(tolower(b2), "\\*", "ter")
  identical(k1, k2)
}

resolve_transcript_by_protein <- function(gene, hgvs_c, hgvs_p, delay_sec) {
  mane <- resolve_mane_select(gene)
  mane_acc <- mane$transcript %||% ""
  mane_base <- sub("\\..*$", "", mane_acc)
  p_target <- normalize_protein(hgvs_p)

  # 1. Search exact HGVS.c + HGVS.p matches in ClinVar and score by rational priority
  tryCatch({
    Sys.sleep(max(0.38, delay_sec))
    query_term <- sprintf('("%s"[gene] AND "%s")', gene, hgvs_c)
    search_url <- paste0(
      "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=clinvar&retmode=json&retmax=25&term=",
      URLencode(query_term, reserved = TRUE)
    )
    search_res <- req_perform(request(search_url) |> req_timeout(12)) |> resp_body_json()
    ids <- unlist(search_res$esearchresult$idlist)
    if (length(ids) > 0) {
      Sys.sleep(max(0.38, delay_sec))
      summary_url <- paste0(
        "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=clinvar&retmode=json&id=",
        paste(ids, collapse = ",")
      )
      summary_res <- req_perform(request(summary_url) |> req_timeout(12)) |> resp_body_json()
      best <- NULL
      best_score <- -1
      for (id in ids) {
        rec <- summary_res$result[[as.character(id)]]
        if (is.null(rec) || is.null(rec$title)) next
        title <- as.character(rec$title)
        if (!hgvs_match(title, hgvs_c)) next
        m_p <- str_match(title, "\\((p\\.[^)]+)\\)")
        if (is.na(m_p[1, 2]) || !protein_match(m_p[1, 2], p_target)) next
        m_tx <- str_match(title, "(N[MR]_[0-9]+\\.[0-9]+)")
        tx <- if (!is.na(m_tx[1, 2])) m_tx[1, 2] else mane_acc
        tx_base <- sub("\\..*$", "", tx)
        tx_ver <- suppressWarnings(as.integer(sub("^.*\\.", "", tx)))
        if (is.na(tx_ver)) tx_ver <- 0L
        if (nzchar(mane_base) && identical(tx_base, mane_base)) {
          score <- if (identical(tx, mane_acc)) 4000L + tx_ver else 3500L + tx_ver
          src <- if (identical(tx, mane_acc)) "MANE Select (Ensembl)" else "MANE Select (previous version)"
        } else {
          score <- 1000L + tx_ver
          src <- "Non-canonical / ClinVar RefSeq"
        }
        if (score > best_score) {
          best_score <- score
          best <- list(transcript = tx, source = paste0(src, " · Exact match (", m_p[1, 2], ")"), matched = TRUE)
        }
      }
      if (!is.null(best)) return(best)
    }
  }, error = function(e) NULL)

  # 2. Fallback when no exact HGVS.p match is found
  list(
    transcript = mane_acc,
    source = paste0(if (nzchar(mane_acc)) "MANE Select (Ensembl)" else "Unresolved", " · NO MATCH with ", p_target),
    matched = FALSE
  )
}

# ------------------------------------------------------------------------------
# 3. CLINVAR VERDICT CLASSIFICATION & REVIEW STRENGTH FORMATTING
# ------------------------------------------------------------------------------
classify_verdict <- function(verdict_en) {
  v <- tolower(str_trim(as.character(verdict_en)))
  if (str_detect(v, "conflicting")) return(list(cat = "conflicting", label = "Conflicting interpretations"))
  if (str_detect(v, "uncertain significance|^vus$")) return(list(cat = "vus", label = "Uncertain significance (VUS)"))
  if (str_detect(v, "pathogenic/likely pathogenic")) return(list(cat = "pathogenic", label = "Pathogenic / Likely pathogenic"))
  if (str_detect(v, "likely pathogenic")) return(list(cat = "likely_pathogenic", label = "Likely pathogenic"))
  if (str_detect(v, "pathogenic") && !str_detect(v, "benign")) return(list(cat = "pathogenic", label = "Pathogenic"))
  if (str_detect(v, "benign/likely benign")) return(list(cat = "benign", label = "Benign / Likely benign"))
  if (str_detect(v, "likely benign")) return(list(cat = "likely_benign", label = "Likely benign"))
  if (str_detect(v, "benign")) return(list(cat = "benign", label = "Benign"))
  list(cat = "other", label = ifelse(nzchar(verdict_en), verdict_en, "Other"))
}

format_clinvar_review_strength <- function(review_status) {
  s <- tolower(str_trim(as.character(review_status)))
  if (str_detect(s, "practice guideline")) return("★★★★ Practice guideline (4/4)")
  if (str_detect(s, "reviewed by expert panel")) return("★★★ Reviewed by expert panel (3/4)")
  if (str_detect(s, "multiple submitters, no conflicts")) return("★★ Multiple submitters, no conflicts (2/4)")
  if (str_detect(s, "conflicting")) return("★ Criteria provided, conflicting interpretations (1/4)")
  if (str_detect(s, "single submitter")) return("★ Criteria provided, single submitter (1/4)")
  if (str_detect(s, "no assertion criteria")) return("☆ No assertion criteria provided (0/4)")
  ifelse(nzchar(review_status), review_status, "Not specified")
}

# ------------------------------------------------------------------------------
# 4. NCBI CLINVAR QUERY WITH RATE LIMITING & VCV XML PARSING (SCV SUBMISSIONS)
# ------------------------------------------------------------------------------
ncbi_get <- function(url, delay_sec = 0.45) {
  Sys.sleep(max(0.35, delay_sec))
  api_key <- Sys.getenv("NCBI_API_KEY", unset = "")
  full_url <- if (nzchar(api_key)) paste0(url, "&api_key=", URLencode(api_key, reserved = TRUE)) else url
  request(full_url) |>
    req_user_agent("SNVReClassR/1.1") |>
    req_retry(max_tries = 3, backoff = ~ 1.5) |>
    req_timeout(15) |>
    req_perform()
}

query_clinvar_vcv <- function(gene, hgvs_norm, transcript, delay_sec = 0.45) {
  no_bases <- str_replace(hgvs_norm, "(del|dup)[ACGTNacgtn]+$", "\\1")
  # Double quotes are required in Entrez so +/- in intronic HGVS are treated literally
  clauses <- c()
  if (nzchar(transcript)) {
    clauses <- c(
      clauses,
      sprintf('"%s(%s):%s"', transcript, gene, hgvs_norm),
      sprintf('"%s:%s"', transcript, hgvs_norm)
    )
  }
  clauses <- c(clauses, sprintf('("%s"[gene] AND "%s")', gene, hgvs_norm))
  if (no_bases != hgvs_norm) {
    clauses <- c(clauses, sprintf('("%s"[gene] AND "%s")', gene, no_bases))
  }
  terms <- c(paste(unique(clauses), collapse = " OR "))

  matched_id <- NULL
  matched_summary <- NULL

  for (term in terms) {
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
      candidates <- c(rec$title %||% "")
      if (!is.null(rec$variation_set)) {
        for (vs in rec$variation_set) {
          candidates <- c(candidates, vs$variation_name %||% "", vs$cdna_change %||% "", unlist(vs$aliases))
        }
      }
      if (any(vapply(candidates, hgvs_match, logical(1), target_hgvs = hgvs_norm))) {
        matched_id <- as.character(vid)
        matched_summary <- rec
        break
      }
    }
    if (!is.null(matched_id)) break
  }

  if (is.null(matched_id)) return(NULL)

  # Download full VCV XML to extract all SCV submissions (conflicts and VUS comments)
  efetch_url <- paste0(
    "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=clinvar&rettype=vcv&is_variationid&id=",
    matched_id
  )
  xml_doc <- tryCatch(read_xml(resp_body_string(ncbi_get(efetch_url, delay_sec))), error = function(e) NULL)

  verdict_en <- matched_summary$germline_classification$description %||%
    matched_summary$clinical_significance$description %||% "Not provided"
  verdict_date <- matched_summary$germline_classification$last_evaluated %||%
    matched_summary$clinical_significance$last_evaluated %||% "Not available"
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
      if (is.na(submitter) || !nzchar(submitter)) submitter <- "Unspecified submitter"

      cls_node <- xml_find_first(a, "./Classification")
      sub_verdict <- xml_text(xml_find_first(cls_node, "./GermlineClassification"))
      if (is.na(sub_verdict) || !nzchar(sub_verdict)) {
        sub_verdict <- xml_text(xml_find_first(a, ".//ClinicalSignificance/Description"))
      }
      sub_date <- xml_attr(cls_node, "DateLastEvaluated")
      if (is.na(sub_date) || !nzchar(sub_date)) sub_date <- xml_attr(sub_acc, "DateUpdated")
      if (is.na(sub_date) || !nzchar(sub_date)) sub_date <- "No date"
      sub_comment <- xml_text(xml_find_first(cls_node, "./Comment"))

      submissions[[length(submissions) + 1]] <- list(
        submitter = submitter,
        verdict_en = sub_verdict %||% "Not specified",
        verdict_label = classify_verdict(sub_verdict %||% "")$label,
        date = sub_date,
        comment = ifelse(is.na(sub_comment), "", sub_comment)
      )
    }
  }

  classified <- classify_verdict(verdict_en)
  extra_detail <- ""
  if (classified$cat == "conflicting" && length(submissions) > 0) {
    n_b <- 0L; n_lb <- 0L; n_vus <- 0L; n_lp <- 0L; n_p <- 0L
    for (s in submissions) {
      sv <- tolower(as.character(s$verdict_en %||% s$verdict_label %||% ""))
      if (str_detect(sv, "likely benign")) {
        n_lb <- n_lb + 1L
      } else if (str_detect(sv, "benign")) {
        n_b <- n_b + 1L
      } else if (str_detect(sv, "uncertain|vus")) {
        n_vus <- n_vus + 1L
      } else if (str_detect(sv, "likely pathogenic")) {
        n_lp <- n_lp + 1L
      } else if (str_detect(sv, "pathogenic")) {
        n_p <- n_p + 1L
      }
    }
    extra_detail <- sprintf(
      "Benign: %d | Likely benign: %d | VUS: %d | Likely pathogenic: %d | Pathogenic: %d",
      n_b, n_lb, n_vus, n_lp, n_p
    )
  } else if (classified$cat == "vus") {
    comments <- vapply(submissions, function(s) s$comment, character(1))
    comments <- comments[nzchar(comments)]
    if (length(comments) > 0) {
      extra_detail <- str_trunc(comments[1], 320)
    } else {
      submitters <- unique(vapply(submissions, function(s) s$submitter, character(1)))
      extra_detail <- sprintf(
        "Classified as VUS (%d submitter(s): %s) due to insufficient clinical or functional evidence.",
        length(submissions), paste(head(submitters, 3), collapse = ", ")
      )
    }
  }

  list(
    found = TRUE,
    category = classified$cat,
    verdict = classified$label,
    verdict_date = verdict_date,
    review_strength = format_clinvar_review_strength(review_status),
    source = sprintf("ClinVar (%s)", accession),
    url = paste0("https://www.ncbi.nlm.nih.gov/clinvar/variation/", matched_id, "/"),
    extra_detail = extra_detail,
    submissions = submissions
  )
}

# ------------------------------------------------------------------------------
# 5. FRANKLIN API LOOKUP (NO LOCAL ACMG WEIGHTING)
# ------------------------------------------------------------------------------
map_franklin_label <- function(raw_cls) {
  key <- gsub("[[:space:]_-]+", "", tolower(as.character(raw_cls %||% "")))
  switch(
    key,
    "pathogenic" = "Pathogenic (Franklin)",
    "likelypathogenic" = "Likely pathogenic (Franklin)",
    "suspectedpathogenic" = "Likely pathogenic (Franklin)",
    "moderatepathogenicsupport" = "Uncertain significance (VUS — Leaning Pathogenic)",
    "lowpathogenicsupport" = "Uncertain significance (VUS — Leaning Pathogenic)",
    "uncertain" = "Uncertain significance (VUS)",
    "uncertainsignificance" = "Uncertain significance (VUS)",
    "vus" = "Uncertain significance (VUS)",
    "lowbenignsupport" = "Uncertain significance (VUS — Leaning Benign)",
    "moderatebenignsupport" = "Uncertain significance (VUS — Leaning Benign)",
    "likelybenign" = "Likely benign (Franklin)",
    "suspectedbenign" = "Likely benign (Franklin)",
    "benign" = "Benign (Franklin)",
    if (nzchar(as.character(raw_cls %||% ""))) paste0(raw_cls, " (Franklin)") else "Franklin classification unavailable"
  )
}

format_franklin_rule <- function(rule_name, influence) {
  nm <- trimws(as.character(rule_name %||% ""))
  inf <- trimws(as.character(influence %||% ""))
  if (!nzchar(nm) || inf %in% c("MetNoInfluence", "NoInfluence")) return(NA_character_)
  default_suffix <- if (startsWith(toupper(nm), "PVS")) "VeryStrong"
    else if (startsWith(toupper(nm), "PS")) "Strong"
    else if (startsWith(toupper(nm), "PM")) "Moderate"
    else if (startsWith(toupper(nm), "PP")) "Supporting"
    else if (startsWith(toupper(nm), "BA")) "StandAlone"
    else if (startsWith(toupper(nm), "BS")) "Strong"
    else if (startsWith(toupper(nm), "BP")) "Supporting"
    else ""
  actual_suffix <- if (grepl("StandAlone", inf, ignore.case = TRUE)) "StandAlone"
    else if (grepl("VeryStrong", inf, ignore.case = TRUE)) "VeryStrong"
    else if (grepl("Strong", inf, ignore.case = TRUE)) "Strong"
    else if (grepl("Moderate", inf, ignore.case = TRUE)) "Moderate"
    else if (grepl("Supporting", inf, ignore.case = TRUE)) "Supporting"
    else ""
  if (!nzchar(actual_suffix) || !nzchar(default_suffix) || identical(actual_suffix, default_suffix)) nm else paste0(nm, "_", actual_suffix)
}

map_franklin_acmg <- function(gene, hgvs_norm, transcript) {
  hgvs_query <- if (nzchar(transcript)) paste0(transcript, ":", hgvs_norm) else paste0(gene, ":", hgvs_norm)
  vep_url <- paste0(
    "https://rest.ensembl.org/vep/human/hgvs/",
    URLencode(hgvs_query, reserved = TRUE),
    "?content-type=application/json&canonical=1&mane=1&vcf_string=1"
  )
  vep <- tryCatch(request(vep_url) |> req_timeout(8) |> req_perform() |> resp_body_json(), error = function(e) NULL)
  if (is.null(vep) || length(vep) == 0) {
    return(list(
      found = FALSE,
      category = "franklin",
      verdict = "Not in ClinVar — Unresolved genomically",
      verdict_date = format(Sys.Date(), "%Y-%m-%d"),
      review_strength = "",
      franklin_criteria = "",
      source = "Franklin",
      url = "https://franklin.genoox.com/clinical-db/home",
      extra_detail = sprintf("Not found in ClinVar or resolved in VEP for %s.", hgvs_query),
      submissions = list()
    ))
  }

  hit <- vep[[1]]
  vcf_str <- as.character(hit$vcf_string %||% "")
  vcf_parts <- strsplit(vcf_str, "-")[[1]]
  if (length(vcf_parts) == 4) {
    chr <- sub("^chr", "", vcf_parts[1])
    pos <- suppressWarnings(as.integer(vcf_parts[2]))
    ref <- toupper(vcf_parts[3])
    alt <- toupper(vcf_parts[4])
  } else {
    chr <- sub("^chr", "", as.character(hit$seq_region_name %||% ""))
    pos <- suppressWarnings(as.integer(hit$start %||% NA))
    alleles <- strsplit(hit$allele_string %||% "-/-", "/")[[1]]
    ref <- toupper(alleles[1]); alt <- toupper(alleles[2])
  }
  gkey <- sprintf("chr%s-%s-%s-%s-hg38", chr, pos, ref, alt)
  franklin_url <- paste0("https://franklin.genoox.com/clinical-db/variant/snp/", gkey)

  call_franklin <- function(include_tx = TRUE) {
    body <- list(variant = list(chrom = chr, pos = pos, ref = ref, alt = alt, reference_version = "hg38"))
    if (include_tx && nzchar(transcript)) body$transcript <- transcript
    tryCatch({
      resp <- request("https://franklin.genoox.com/api/classify") |>
        req_headers(
          "Content-Type" = "application/json",
          "Accept" = "application/json",
          "Origin" = "https://franklin.genoox.com"
        ) |>
        req_user_agent("SNVReClassR/1.1") |>
        req_body_json(body) |>
        req_timeout(15) |>
        req_error(is_error = function(r) FALSE) |>
        req_perform()
      if (resp_status(resp) != 200) return(NULL)
      resp_body_json(resp)
    }, error = function(e) NULL)
  }

  frk <- if (!is.na(pos) && grepl("^[ACGTN]+$", ref) && grepl("^[ACGTN]+$", alt)) {
    res1 <- if (nzchar(transcript)) call_franklin(TRUE) else NULL
    if (!is.null(res1) && !is.null(res1$classification)) res1 else call_franklin(FALSE)
  } else NULL

  if (is.null(frk) || is.null(frk$classification) || !nzchar(as.character(frk$classification))) {
    return(list(
      found = FALSE,
      category = "franklin",
      verdict = "Not in ClinVar — Franklin classification unavailable",
      verdict_date = format(Sys.Date(), "%Y-%m-%d"),
      review_strength = "",
      franklin_criteria = "",
      source = "Franklin",
      url = franklin_url,
      extra_detail = sprintf("Not found in ClinVar. Franklin API did not return a classification for %s. Link: %s", gkey, franklin_url),
      submissions = list()
    ))
  }

  frk_label <- map_franklin_label(frk$classification)
  met_codes <- c()
  for (rule in frk$rules %||% list()) {
    if (identical(toupper(as.character(rule$assessment %||% "")), "MET")) {
      code <- format_franklin_rule(rule$name, rule$acmg_influence)
      if (!is.na(code)) met_codes <- c(met_codes, code)
    }
  }
  criteria_txt <- paste(met_codes, collapse = ", ")
  score_txt <- if (!is.null(frk$score) && is.numeric(frk$score)) sprintf("Franklin score: %s", frk$score) else "Franklin"
  summary_txt <- sprintf(
    "Franklin: %s [%s] (%s) [%s]. Link: %s",
    frk_label, score_txt, if (nzchar(criteria_txt)) criteria_txt else "No criteria triggered", gkey, franklin_url
  )

  list(
    found = FALSE,
    category = "franklin",
    verdict = paste0("Not in ClinVar — ", frk_label),
    verdict_date = format(Sys.Date(), "%Y-%m-%d"),
    review_strength = score_txt,
    franklin_criteria = criteria_txt,
    source = "Franklin",
    url = franklin_url,
    extra_detail = summary_txt,
    submissions = list()
  )
}

# Initial sample data in tabular format (includes unevaluated extra column: Previous_Verdict)
initial_example <- tibble(
  HGNC_Gene = c("BRCA1", "BRCA2", "CFTR", "CHEK2", "TTN", "TTN"),
  HGVS_Change = c("c.5277+1G>A", "c.5946del", "c.2562T>G", "c.470T>C", "c.1000A>T", "c.1000A>C"),
  Transcript = c("NM_007294.4", "NM_000059.4", "NM_000492.4", "NM_007194.4", "NM_001267550.2", "NM_001267550.2"),
  Previous_Verdict = c("Pathogenic", "Pathogenic", "VUS", "Likely pathogenic", "VUS", "Unclassified")
)

# ------------------------------------------------------------------------------
# 6. SHINY UI (bslib) — EDITABLE TABULAR INPUT + EXTRA COLUMNS
# ------------------------------------------------------------------------------
ui <- page_fluid(
  theme = bs_theme(version = 5, bootswatch = "flatly", primary = "#007A33"),
  title = "SNV Re-Class (R Shiny)",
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
      span("SNV ", style = "color: #007A33;"),
      span("Re-Class", style = "color: #5B9A3C;"),
      span(" (R Shiny)", style = "color: #64748B; font-size: 0.85rem; font-weight: 500;")
    ),
    div(
      class = "d-flex gap-2",
      actionButton("btn_run", "Run mapping", class = "btn-primary"),
      downloadButton("btn_excel", "Export Excel (.xlsx)", class = "btn-outline-secondary")
    )
  ),
  card(
    card_header(
      span(
        "1. Editable variant table (double-click any cell to edit) ",
        bslib::tooltip(
          icon("circle-info"),
          "1st Optimal: 3 cols (HGNC Gene + HGVS.c + Transcript). 2nd If transcript is missing: 3 cols with HGVS.p (prioritizes latest MANE -> previous MANE -> canonical -> non-canonical). 3rd Last resort: 2 cols (Gene + HGVS.c using latest MANE Select). Extra columns on the right (e.g., Previous_Verdict) are preserved unevaluated in the Excel export."
        )
      )
    ),
    card_body(
      layout_columns(
        col_widths = c(4, 3, 3, 2),
        selectInput(
          "column_mode",
          "Evaluated columns",
          choices = c(
            "3 col: Gene + HGVS.c + Transcript (Optimal · Recommended)" = "3col",
            "3 col: Gene + HGVS.c + HGVS.p (Missing transcript · Verifies protein)" = "3col_protein",
            "2 col: Gene + HGVS.c (Only if no transcript or HGVS.p · MANE Select)" = "2col"
          ),
          selected = "3col"
        ),
        fileInput("csv_file", "Import CSV / TSV", accept = c(".csv", ".tsv", ".txt")),
        div(
          textInput("new_extra_col", "Add extra column (unevaluated)", value = "Previous_Verdict"),
          div(
            class = "d-flex flex-wrap gap-1",
            actionButton("btn_add_col", "+ Add extra column", class = "btn-sm btn-outline-secondary"),
            actionButton("btn_del_extra_cols", "Remove extra columns", class = "btn-sm btn-outline-danger")
          )
        ),
        div(
          class = "pt-4 d-flex flex-column gap-2",
          actionButton("btn_add_row", "+ Add row", class = "btn-sm btn-outline-primary"),
          actionButton("btn_clear_table", "Clear table", class = "btn-sm btn-outline-danger"),
          sliderInput(
            "latency_ms",
            span(
              "NCBI latency (ms) ",
              bslib::tooltip(
                icon("circle-info"),
                "Each variant is queried individually against NCBI, which enforces a 3 requests/second rate limit per IP (minimum 350 ms between requests to prevent blocking)."
              )
            ),
            min = 350, max = 2000, value = 450, step = 50
          ),
          checkboxInput(
            "bypass_cache",
            span(
              "Bypass local cache ",
              bslib::tooltip(
                icon("circle-info"),
                "Leave unchecked to immediately retrieve previously cached variants from disk without waiting on NCBI. Check only if you want to force a fresh live query."
              )
            ),
            FALSE
          )
        )
      ),
      conditionalPanel(
        condition = "input.column_mode == '3col_protein'",
        div(
          class = "alert alert-success p-2 small",
          strong("Protein change verification (HGVS.p): "),
          "Alternative when transcript is unavailable (optimal mode is 3 cols with transcript). Prioritizes 1st MANE (latest to previous), 2nd canonical, and 3rd non-canonical, reporting the exact transcript and version in the output. ",
          strong("Note: "),
          "this mode may be the slowest, as evaluating multiple transcripts multiplies the number of queries and total latency."
        )
      ),
      conditionalPanel(
        condition = "input.column_mode == '2col'",
        div(
          class = "alert alert-warning p-2 small",
          strong("MANE Select warning (last resort): "),
          "Use only if neither transcript nor HGVS.p is available. The latest Ensembl MANE Select transcript will be applied; if lookup fails for a gene, it will continue searching by gene and HGVS.c."
        )
      ),
      DTOutput("editable_input_table")
    )
  ),
  navset_card_tab(
    nav_panel("2. Results (with extra columns preserved)", DTOutput("results_table")),
    nav_panel("3. Real-time history", DTOutput("history_table")),
    nav_panel(
      "4. Local cache",
      p("Queried results are stored locally in ./snvreclass_local_cache to avoid NCBI IP rate-limit blocks."),
      actionButton("btn_clear_cache", "Clear local cache", class = "btn-outline-danger btn-sm")
    )
  )
)

# ------------------------------------------------------------------------------
# 7. SHINY SERVER
# ------------------------------------------------------------------------------
server <- function(input, output, session) {
  rv <- reactiveValues(
    input_table = initial_example,
    results = NULL,
    history = tibble(
      Time = character(),
      Gene = character(),
      HGVS = character(),
      Transcript = character(),
      Source = character(),
      Latency_ms = numeric(),
      Verdict = character()
    )
  )

  # Import CSV directly into the editable table (preserving all extra columns)
  observeEvent(input$csv_file, {
    req(input$csv_file)
    df <- tryCatch(
      readr::read_delim(input$csv_file$datapath, delim = NULL, show_col_types = FALSE),
      error = function(e) NULL
    )
    if (!is.null(df) && nrow(df) > 0) {
      rv$input_table <- as_tibble(mutate(df, across(everything(), ~ ifelse(is.na(.x), "", as.character(.x)))))
    }
  })

  # Edit cells directly in the input table
  observeEvent(input$editable_input_table_cell_edit, {
    info <- input$editable_input_table_cell_edit
    df <- rv$input_table
    r <- info$row
    c <- info$col + 1 # rownames = FALSE -> col is 0-based
    if (r >= 1 && r <= nrow(df) && c >= 1 && c <= ncol(df)) {
      df[[c]][r] <- as.character(info$value)
      rv$input_table <- df
    }
  })

  # Add a new editable row
  observeEvent(input$btn_add_row, {
    df <- rv$input_table
    new_row <- as_tibble(setNames(as.list(rep("", ncol(df))), names(df)))
    rv$input_table <- bind_rows(df, new_row)
  })

  # Add an unevaluated extra column (e.g., Previous_Verdict)
  observeEvent(input$btn_add_col, {
    col_name <- str_trim(input$new_extra_col %||% "")
    req(nzchar(col_name))
    df <- rv$input_table
    if (!(col_name %in% names(df))) {
      df[[col_name]] <- ""
      rv$input_table <- df
    }
  })

  # Remove all unevaluated extra columns (keeping the evaluated columns)
  observeEvent(input$btn_del_extra_cols, {
    df <- rv$input_table
    n_eval_cols <- if (input$column_mode == "2col") 2 else 3
    if (ncol(df) > n_eval_cols) {
      rv$input_table <- df[, seq_len(n_eval_cols), drop = FALSE]
      showNotification("Extra columns removed successfully.", type = "message")
    }
  })

  # Clear table (resets rows, extra columns, and results)
  observeEvent(input$btn_clear_table, {
    rv$input_table <- if (input$column_mode == "3col") {
      tibble(HGNC_Gene = "", HGVS_c = "", Transcript = "")
    } else if (input$column_mode == "3col_protein") {
      tibble(HGNC_Gene = "", HGVS_c = "", HGVS_p = "")
    } else {
      tibble(HGNC_Gene = "", HGVS_c = "")
    }
    rv$results <- NULL
    showNotification("Table cleared successfully.", type = "message")
  })

  output$editable_input_table <- renderDT({
    datatable(
      rv$input_table,
      editable = list(target = "cell"),
      rownames = FALSE,
      options = list(pageLength = 10, scrollX = TRUE, dom = "tip")
    )
  })

  observeEvent(input$btn_run, {
    df <- rv$input_table
    req(df, nrow(df) > 0)
    n_eval_cols <- if (input$column_mode == "2col") 2 else 3
    if (ncol(df) < n_eval_cols) {
      showNotification(sprintf("At least %d columns are required.", n_eval_cols), type = "error")
      return()
    }

    delay_sec <- input$latency_ms / 1000
    n <- nrow(df)
    out_rows <- vector("list", n)
    batch_start_time <- Sys.time()

    format_seconds <- function(sec) {
      s <- max(0L, as.integer(round(sec)))
      sprintf("%02d:%02d", s %/% 60L, s %% 60L)
    }

    withProgress(message = "Mapping variants in ClinVar / Franklin...", value = 0, {
      for (i in seq_len(n)) {
        t0 <- Sys.time()
        gene <- toupper(str_trim(as.character(df[[1]][i])))
        hgvs_raw <- str_trim(as.character(df[[2]][i]))
        if (!nzchar(gene) || !nzchar(hgvs_raw)) next

        hgvs_norm <- normalize_hgvs(hgvs_raw)
        tx_in <- if (input$column_mode == "3col") str_trim(as.character(df[[3]][i])) else ""
        prot_in <- if (input$column_mode == "3col_protein") normalize_protein(df[[3]][i]) else ""

        # Fault-tolerant per-variant block: a MANE Select failure never halts the batch
        res <- tryCatch({
          key_3 <- if (input$column_mode == "3col") tx_in else if (input$column_mode == "3col_protein") prot_in else "MANE"
          cache_key <- tolower(gsub("[^a-zA-Z0-9]", "_", paste(input$column_mode, gene, hgvs_norm, key_3, sep = "_")))
          cached <- if (!input$bypass_cache) local_cache$get(cache_key) else key_missing()

          if (!is.key_missing(cached)) {
            cached$from_cache <- TRUE
            cached
          } else {
            used_transcript <- tx_in
            transcript_origin <- if (nzchar(tx_in)) "User" else "Unresolved"
            if (input$column_mode == "3col_protein" && nzchar(prot_in)) {
              prot_res <- resolve_transcript_by_protein(gene, hgvs_norm, prot_in, delay_sec)
              used_transcript <- prot_res$transcript
              transcript_origin <- prot_res$source
            } else if (!nzchar(used_transcript)) {
              mane_res <- resolve_mane_select(gene)
              used_transcript <- mane_res$transcript
              transcript_origin <- if (nzchar(used_transcript)) "MANE Select (Ensembl)" else "Unresolved"
            }
            ans <- query_clinvar_vcv(gene, hgvs_norm, used_transcript, delay_sec)
            if (is.null(ans)) {
              ans <- map_franklin_acmg(gene, hgvs_norm, used_transcript)
            }
            ans$used_transcript <- used_transcript
            ans$transcript_origin <- transcript_origin
            ans$from_cache <- FALSE
            local_cache$set(cache_key, ans)
            ans
          }
        }, error = function(e) {
          list(
            found = FALSE,
            category = "error",
            verdict = paste0("Error (batch continued): ", conditionMessage(e)),
            verdict_date = "Not available",
            review_strength = "—",
            source = "Error",
            extra_detail = "",
            used_transcript = tx_in,
            transcript_origin = "Error",
            from_cache = FALSE
          )
        })

        lat_ms <- round(as.numeric(difftime(Sys.time(), t0, units = "secs")) * 1000)

        rv$history <- bind_rows(
          tibble(
            Time = format(Sys.time(), "%H:%M:%S"),
            Gene = gene,
            HGVS = hgvs_norm,
            Transcript = res$used_transcript %||% tx_in,
            Source = ifelse(isTRUE(res$from_cache), "Local cache", res$source),
            Latency_ms = lat_ms,
            Verdict = res$verdict
          ),
          rv$history
        )

        # Preserve ALL original columns (2/3 evaluated + any extra columns such as Previous_Verdict)
        base_cols <- as.list(df[i, , drop = FALSE])
        base_cols[["Current ClinVar Verdict"]] <- res$verdict
        base_cols[["Franklin Criteria"]] <- res$franklin_criteria %||% ""
        base_cols[["Current ClinVar Verdict Date"]] <- res$verdict_date
        base_cols[["Current ClinVar Review Strength"]] <- res$review_strength
        base_cols[["Transcript & Version Used"]] <- ifelse(nzchar(res$used_transcript %||% ""), res$used_transcript, "Unresolved")
        base_cols[["Transcript Source / Verification"]] <- res$transcript_origin %||% "Unresolved"
        base_cols[["Information Source"]] <- res$source
        base_cols[["Conditional_Detail"]] <- res$extra_detail %||% ""
        out_rows[[i]] <- as_tibble(base_cols)

        elapsed <- as.numeric(difftime(Sys.time(), batch_start_time, units = "secs"))
        progress_ratio <- i / n
        estimated_total <- elapsed / progress_ratio
        remaining <- max(0, estimated_total - elapsed)
        incProgress(
          1 / n,
          detail = sprintf(
            "%d/%d (%.0f%%) · %s %s · Elapsed: %s · Estimated: %s (remaining ~%s)",
            i, n, progress_ratio * 100, gene, hgvs_norm,
            format_seconds(elapsed), format_seconds(estimated_total), format_seconds(remaining)
          )
        )
      }
    })

    final_df <- bind_rows(Filter(Negate(is.null), out_rows))
    if (nrow(final_df) > 0) {
      if ("Franklin Criteria" %in% names(final_df) && all(!nzchar(final_df[["Franklin Criteria"]]))) {
        final_df[["Franklin Criteria"]] <- NULL
      }
      if (all(!nzchar(final_df$Conditional_Detail))) {
        final_df$Conditional_Detail <- NULL
      } else {
        names(final_df)[names(final_df) == "Conditional_Detail"] <-
          "Conflict Summary / Franklin or VUS Summary"
      }
    }
    rv$results <- final_df
  })

  output$results_table <- renderDT({
    req(rv$results)
    datatable(rv$results, options = list(pageLength = 25, scrollX = TRUE), rownames = FALSE)
  })

  output$history_table <- renderDT({
    datatable(rv$history, options = list(pageLength = 25, scrollX = TRUE), rownames = FALSE)
  })

  observeEvent(input$btn_clear_cache, {
    local_cache$reset()
    showNotification("Local cache cleared successfully.", type = "message")
  })

  output$btn_excel <- downloadHandler(
    filename = function() {
      paste0("SNV_ReClass_", format(Sys.Date(), "%Y%m%d"), ".xlsx")
    },
    content = function(file) {
      req(rv$results)
      df_out <- rv$results
      wb <- createWorkbook()
      addWorksheet(wb, "ClinVar_Results")
      writeDataTable(wb, "ClinVar_Results", df_out, tableStyle = "TableStyleLight9")

      # Color coding for the current verdicts column:
      # B = green, LB = light green, VUS = gray, LP = light red, P = red, Conflicting = purple
      verdict_col <- which(names(df_out) == "Current ClinVar Verdict")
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
          if (str_detect(v, "conflicting")) {
            addStyle(wb, "ClinVar_Results", st_conf, rows = excel_row, cols = verdict_col, gridExpand = TRUE)
          } else if (str_detect(v, "pathogenic\\s*/\\s*likely pathogenic")) {
            addStyle(wb, "ClinVar_Results", st_p, rows = excel_row, cols = verdict_col, gridExpand = TRUE)
          } else if (str_detect(v, "likely pathogenic")) {
            addStyle(wb, "ClinVar_Results", st_lp, rows = excel_row, cols = verdict_col, gridExpand = TRUE)
          } else if (str_detect(v, "pathogenic")) {
            addStyle(wb, "ClinVar_Results", st_p, rows = excel_row, cols = verdict_col, gridExpand = TRUE)
          } else if (str_detect(v, "benign\\s*/\\s*likely benign")) {
            addStyle(wb, "ClinVar_Results", st_b, rows = excel_row, cols = verdict_col, gridExpand = TRUE)
          } else if (str_detect(v, "likely benign")) {
            addStyle(wb, "ClinVar_Results", st_lb, rows = excel_row, cols = verdict_col, gridExpand = TRUE)
          } else if (str_detect(v, "benign")) {
            addStyle(wb, "ClinVar_Results", st_b, rows = excel_row, cols = verdict_col, gridExpand = TRUE)
          } else if (str_detect(v, "vus|uncertain")) {
            addStyle(wb, "ClinVar_Results", st_vus, rows = excel_row, cols = verdict_col, gridExpand = TRUE)
          }
        }
      }

      setColWidths(wb, "ClinVar_Results", cols = seq_len(ncol(df_out)), widths = "auto")
      saveWorkbook(wb, file, overwrite = TRUE)
    }
  )
}

shinyApp(ui, server)
