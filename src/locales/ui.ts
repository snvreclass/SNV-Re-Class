import type { Language } from '../i18n';
import type { QueryStage } from '../types';

export interface UiDictionary {
  app: {
    subtitleLine1: string;
    subtitleLine2: string;
    languageSwitcherAria: string;
    mainNavAria: string;
    navAnnotate: string;
    navHistory: string;
    navCache: string;
    exportTooltipLabel: string;
    exportTooltipTitle: string;
    exportTooltipP1: string;
    exportTooltipP2: string;
    exportTooltipP3: string;
    exportExcelBtn: string;
    exportFilteredExcelBtn: string;
    exportFilteredSuffix: string;
    assemblyLabel: string;
    assemblyTooltipLabel: string;
    assemblyTooltipTitle: string;
    assemblyTooltipP1: string;
    assemblyTooltipP2: string;
    assemblyTooltipP3: string;
    assemblyToggleAria: string;
    recentActivityTitle: string;
    recentActivitySeeAll: string;
    unexpectedError: string;
    serverConnectionError: string;
    disclaimerPrefix: string;
    disclaimerBody: string;
    githubLinkAria: string;
    githubFooterText: string;
  };
  results: {
    emptyTitle: string;
    emptyBody: string;
    kpiBatch: string;
    kpiPathogenic: string;
    kpiConflictingFranklin: string;
    kpiCache: string;
    filterBy: string;
    logicOpAria: (idx: number) => string;
    selectFilterAria: (idx: number) => string;
    filterNoneAll: (total: number) => string;
    filterSelectCondition: string;
    filterMapped: (n: number) => string;
    filterInProgress: (n: number) => string;
    filterClinvar: (n: number) => string;
    filterFranklin: (n: number) => string;
    filterReclassified: (n: number) => string;
    filterNotReclassified: (n: number) => string;
    filterPrevClass: string;
    filterCurrentClass: string;
    filterGene: string;
    filterTranscript: string;
    filterChromosome: string;
    filterMappingErrors: (n: number) => string;
    selectPrevClassAria: string;
    selectPrevClassPlaceholder: string;
    assignPrevClassesRequired: (colName: string) => string;
    selectCurrentClassAria: string;
    selectCurrentClassPlaceholder: string;
    filterGeneAria: string;
    filterGenePlaceholder: string;
    filterTranscriptAria: string;
    filterTranscriptPlaceholder: string;
    selectChromosomeAria: string;
    selectChromosomePlaceholder: string;
    removeConditionAria: (idx: number) => string;
    removeConditionTitle: string;
    addFilterBtn: string;
    editPrevClassesBtn: (colName: string) => string;
    clearFiltersBtn: string;
    searchPlaceholder: string;
    downloadXlsx: string;
    filteredXlsx: string;
    colVariant: string;
    colTranscript: string;
    colCurrentVerdict: string;
    colFranklinCriteria: string;
    colDate: string;
    colStrength: string;
    colCoordsHg19: string;
    colCoordsHg38: string;
    colSource: string;
    collapseDetails: string;
    expandDetails: string;
    rowNum: (n: number) => string;
    intronicPos: string;
    localCache: string;
    noIntronicMatch: (hgvs: string) => string;
    noProteinMatchShort: (p: string) => string;
    noRefMatch: (hgvs: string) => string;
    nonMatchingTranscripts: string;
    matchesProtein: (p: string) => string;
    refVerified: string;
    queued: string;
    queryingNcbi: string;
    queryStages: Record<QueryStage, string>;
    queryError: string;
    excessiveTimeoutError: string;
    retry: string;
    weightingShort: (label: string, b: number, lb: number, vus: number, lp: number, p: number) => string;
    criteriaPrefix: string;
    clickFranklinDetails: string;
    deleteRowTitle: (n: number) => string;
    proteinVerificationLabel: string;
    noProteinMatchLabel: (p: string) => string;
    noTranscriptMatchLabel: string;
    noTranscriptSelectedMsg: string;
    maneNoteLabel: string;
    vusSummaryTitle: string;
    conflictingTitle: (n: number) => string;
    weightingLabel: string;
    meanLabel: string;
    subColDate: string;
    subColVerdict: string;
    subColSubmitter: string;
    subColCriteria: string;
    franklinTitle: string;
    openInFranklin: string;
    acmgColCriterion: string;
    acmgColDirection: string;
    acmgColStrength: string;
    acmgColEvidence: string;
    noMatchingVariant: string;
    modalTitle: (colName: string) => string;
    modalSubtitle: (colName: string) => string;
    modalCloseAria: string;
    modalInstructions: (colName: string) => string;
    modalNoticePrefix: string;
    modalNoticeBody: (colName: string) => string;
    modalCancel: string;
    modalApply: string;
    prevFields: {
      pathogenic: { label: string; placeholder: string };
      likely_pathogenic: { label: string; placeholder: string };
      vus: { label: string; placeholder: string };
      likely_benign: { label: string; placeholder: string };
      benign: { label: string; placeholder: string };
      other: { label: string; placeholder: string };
    };
    prevFilterLabels: {
      pathogenic: string;
      likely_pathogenic: string;
      vus: string;
      likely_benign: string;
      benign: string;
      other: string;
      unclassified: string;
    };
    currentClassLabels: {
      benign: string;
      likely_benign: string;
      vus: string;
      likely_pathogenic: string;
      pathogenic: string;
      conflicting: string;
      other: string;
    };
  };
  history: {
    title: string;
    subtitle: string;
    searchPlaceholder: string;
    clearHistory: string;
    empty: string;
    emptyFiltered: string;
    colTime: string;
    colVariant: string;
    colTranscript: string;
    colSource: string;
    colLatency: string;
    colVerdict: string;
    colLink: string;
    viewSource: string;
  };
  confirm: {
    cancel: string;
    clearTableTitle: string;
    clearTableDesc: string;
    clearTableConfirm: string;
    clearCacheTitle: string;
    clearCacheDesc: string;
    clearCacheConfirm: string;
    stopMappingTitle: string;
    stopMappingDesc: string;
    stopMappingConfirm: string;
  };
  cache: {
    title: string;
    subtitle: (ttlHours: number) => string;
    filterPlaceholder: string;
    refresh: string;
    clearCache: string;
    loading: string;
    statEntries: string;
    statHits: string;
    statSavings: string;
    statDisk: string;
    empty: string;
    colVariant: string;
    colTranscript: string;
    colVerdict: string;
    colSavedAt: string;
    colAction: string;
    deleteBtn: string;
    advancedTitle: string;
    advancedSubtitle: string;
    exportJsonBtn: string;
    exportingJson: string;
    importJsonBtn: string;
    replaceJsonBtn: string;
    importingJson: string;
    exportSuccess: (count: number, filename: string) => string;
    exportError: string;
    importSuccess: (added: number, duplicates: number, skipped: number, totalEntries: number) => string;
    replaceSuccess: (added: number, skipped: number) => string;
    replaceConfirmTitle: string;
    replaceConfirmDesc: string;
    replaceConfirmBtn: string;
    importInvalidJson: string;
    importError: string;
  };
  excel: {
    sheetName: string;
    colRow: string;
    colGene: string;
    colHgvsInput: string;
    colTranscriptResolved: string;
    colTranscriptOrigin: string;
    colCurrentVerdict: string;
    colFranklinCriteria: string;
    colVerdictDate: string;
    colReviewStrength: string;
    colCoordsHg19: string;
    colCoordsHg38: string;
    colOfficialSource: string;
    invalidSheetName: string;
    invalidFilenamePrefix: string;
    colDetailSummary: string;
    colDirectLink: string;
    colQueryOrigin: string;
    originCache: string;
    originLive: string;
    noMatchPrefix: string;
    nonMatchingTranscriptsPrefix: string;
    proteinCheckPrefix: string;
    maneNotePrefix: string;
    conflictWeightPrefix: string;
    meanLabel: string;
    errorFallback: string;
    notAvailable: string;
    noDetail: string;
    noLink: string;
    noMatchForProtein: (p: string) => string;
  };
  csv: {
    emptyFileWarning: string;
    emptyExcelWarning: string;
    missingRequiredCols: (rowIndex: number, detail: string) => string;
    invalidRowsSummary: (count: number) => string;
    detailClinvar: string;
    detailCoord: string;
    detailGenomic4: string;
    detailTranscript3: string;
    detailGeneHgvs: string;
    defaultExtraPrefix: string;
    defaultPrevVerdictCol: string;
    samplePathogenic: string;
    sampleLikelyBenign: string;
    sampleVus: string;
  };
}

export const UI_TRANSLATIONS: Record<Language, UiDictionary> = {
  en: {
    app: {
      subtitleLine1:
        'Automated tool for the reclassification of single nucleotide variants (SNVs) via API to official repositories and ACMG criteria calculation',
      subtitleLine2: 'EUROMEDLAB 2027',
      languageSwitcherAria: 'Interface language',
      mainNavAria: 'Main navigation',
      navAnnotate: 'Annotate batch',
      navHistory: 'History',
      navCache: 'Cache',
      exportTooltipLabel: 'Information about Excel file export',
      exportTooltipTitle: 'What does the exported Excel (.xlsx) include?',
      exportTooltipP1: 'Preserves all input columns (including extra columns such as Previous_Verdict) alongside the new clinical annotation.',
      exportTooltipP2: 'Adds resolved RefSeq transcript, current verdict with color coding, evaluation date, review strength, VUS summary, conflicting submissions breakdown, or ACMG criteria.',
      exportTooltipP3: 'Includes direct clickable links to ClinVar or Franklin for each variant. If filters are active, you can also download only the filtered variants.',
      exportExcelBtn: 'Export results (.xlsx)',
      exportFilteredExcelBtn: 'Export filtered results (.xlsx)',
      exportFilteredSuffix: 'Filtered',
      assemblyLabel: 'Assembly:',
      assemblyTooltipLabel: 'Information about GRCh37 vs GRCh38 genome assembly',
      assemblyTooltipTitle: 'Reference genome assembly (GRCh37 vs GRCh38)',
      assemblyTooltipP1: 'Select the reference assembly used by your bioinformatics pipeline and VCF coordinates (hg19/GRCh37 or hg38/GRCh38).',
      assemblyTooltipP2: 'Determines genomic coordinate resolution, direct Ensembl VEP lookups, and links to Franklin by Genoox.',
      assemblyTooltipP3: 'Does not alter ClinVar HGVS lookups by RefSeq transcript (NM_) or ClinVar ID, which are assembly-independent.',
      assemblyToggleAria: 'Select reference genome assembly',
      recentActivityTitle: 'Recent session activity',
      recentActivitySeeAll: 'View full history',
      unexpectedError: 'Unexpected error',
      serverConnectionError: 'Unable to connect to the server',
      disclaimerPrefix: 'Technical use disclaimer:',
      disclaimerBody:
        'This application is a bioinformatics tool for technical and research support; it is not a certified medical device / in vitro diagnostic (IVDR / CE marking) and does not replace professional clinical judgement or diagnostic validation.',
      githubLinkAria: 'View SNV Re-Class source code on GitHub',
      githubFooterText: 'Source code on GitHub',
    },
    results: {
      emptyTitle: 'Mapping results',
      emptyBody:
        'Edit cells directly in the table above, import a CSV/Excel file, or add extra columns (such as Previous_Verdict) and click Run mapping to compare current ClinVar and Franklin classifications.',
      kpiBatch: 'Variants in batch',
      kpiPathogenic: 'Pathogenic / Likely path.',
      kpiConflictingFranklin: 'Conflicting / Franklin',
      kpiCache: 'Resolved from cache',
      filterBy: 'Filter by:',
      logicOpAria: (i) => `Logical operator for condition ${i}`,
      selectFilterAria: (i) => `Select result filter ${i}`,
      filterNoneAll: (total) => `No filter (All · ${total})`,
      filterSelectCondition: 'Select condition...',
      filterMapped: (n) => `Mapped variants (${n})`,
      filterInProgress: (n) => `Variants being mapped (${n})`,
      filterClinvar: (n) => `ClinVar lookup (${n})`,
      filterFranklin: (n) => `Franklin lookup (${n})`,
      filterReclassified: (n) => `Reclassified variants (${n})`,
      filterNotReclassified: (n) => `Not reclassified (${n})`,
      filterPrevClass: 'Previous classification (==)',
      filterCurrentClass: 'Current classification (==)',
      filterGene: 'Gene (HGNC)',
      filterTranscript: 'Transcript',
      filterChromosome: 'Chromosome',
      filterMappingErrors: (n) => `Mapping errors (${n})`,
      selectPrevClassAria: 'Select assigned previous classification',
      selectPrevClassPlaceholder: 'Select previous class...',
      assignPrevClassesRequired: (col) => `Assign ${col} classes (required)`,
      selectCurrentClassAria: 'Select exact current classification',
      selectCurrentClassPlaceholder: 'Select classification...',
      filterGeneAria: 'Filter by gene (HGNC)',
      filterGenePlaceholder: 'e.g. BRCA1 or BRCA1, TP53',
      filterTranscriptAria: 'Filter by transcript',
      filterTranscriptPlaceholder: 'e.g. NM_007294.4 or NM_007294',
      selectChromosomeAria: 'Select chromosome',
      selectChromosomePlaceholder: 'Select chromosome...',
      removeConditionAria: (i) => `Remove condition ${i}`,
      removeConditionTitle: 'Remove this condition',
      addFilterBtn: 'Add filter (AND / OR)',
      editPrevClassesBtn: (col) => `Edit ${col} classes`,
      clearFiltersBtn: 'Clear filters',
      searchPlaceholder: 'Search gene, HGVS, columns...',
      downloadXlsx: 'Export results (.xlsx)',
      filteredXlsx: 'Export filtered results (.xlsx)',
      colVariant: 'Variant (Gene / HGVS)',
      colTranscript: 'Transcript & version',
      colCurrentVerdict: 'Current verdict',
      colFranklinCriteria: 'Franklin criteria',
      colDate: 'Date',
      colStrength: 'Strength / Criteria',
      colCoordsHg19: 'Coords (hg19)',
      colCoordsHg38: 'Coords (hg38)',
      colSource: 'Source',
      collapseDetails: 'Collapse details',
      expandDetails: 'Expand details',
      rowNum: (n) => `Row ${n}`,
      intronicPos: 'Intronic +/- position',
      localCache: 'Local cache',
      noIntronicMatch: (h) => `No intronic match for ${h}`,
      noProteinMatchShort: (p) => `No match for ${p}`,
      noRefMatch: (h) => `No ref nucleotide match (${h})`,
      nonMatchingTranscripts: 'Non-matching transcripts: ',
      matchesProtein: (p) => `Matches ${p}`,
      refVerified: 'Ref nucleotide verified',
      queued: 'Queued',
      queryingNcbi: 'Querying ClinVar (NCBI)...',
      queryStages: {
        cache: 'Checking cache...',
        ensembl_catalog: 'Querying Ensembl (MANE/transcripts)...',
        ensembl_sequence: 'Querying Ensembl reference sequence...',
        ensembl_vep_grch38: 'Querying Ensembl VEP...',
        ensembl_vep_grch37: 'Querying Ensembl VEP...',
        ensembl_vep_batch_grch38: 'Prefetching batch in Ensembl VEP...',
        ensembl_vep_batch_grch37: 'Prefetching batch in Ensembl VEP...',
        ncbi_clinvar: 'Querying ClinVar (NCBI)...',
        ncbi_vcv: 'Fetching ClinVar VCV details (NCBI)...',
        ncbi_refseq: 'Querying RefSeq (NCBI)...',
        franklin: 'Querying Franklin (ACMG)...',
      },
      queryError: 'Query error',
      excessiveTimeoutError: 'Excessive query time error (> 10 min)',
      retry: 'Retry',
      weightingShort: (lbl, b, lb, vus, lp, p) =>
        `Weighting: ${lbl} · B: ${b} · LB: ${lb} · VUS: ${vus} · LP: ${lp} · P: ${p} (click for details)`,
      criteriaPrefix: 'Criteria',
      clickFranklinDetails: 'Click for Franklin / VEP details',
      deleteRowTitle: (n) => `Delete row ${n} from results`,
      proteinVerificationLabel: 'Protein verification (HGVS.p): ',
      noProteinMatchLabel: (p) => `No protein match (${p}): `,
      noTranscriptMatchLabel: 'No transcript match: ',
      noTranscriptSelectedMsg: 'no transcript or verdict was selected.',
      maneNoteLabel: 'MANE transcript note: ',
      vusSummaryTitle: 'VUS verdict summary',
      conflictingTitle: (n) => `Conflicting submissions breakdown (${n})`,
      weightingLabel: 'Weighting: ',
      meanLabel: 'mean ',
      subColDate: 'Date',
      subColVerdict: 'Verdict',
      subColSubmitter: 'Submitter / Laboratory',
      subColCriteria: 'Criteria / Comment',
      franklinTitle: 'Franklin / ACMG Criteria Evaluation (Variant absent from ClinVar)',
      openInFranklin: 'Open variant in Franklin',
      acmgColCriterion: 'ACMG Criterion',
      acmgColDirection: 'Direction',
      acmgColStrength: 'Strength',
      acmgColEvidence: 'Franklin evidence',
      noMatchingVariant: 'No variant matches the current filter.',
      modalTitle: (col) => `Assign ${col} classification labels`,
      modalSubtitle: (col) =>
        `Define the exact nomenclature your center uses in the ${col} column to filter by previous class or detect reclassified variants.`,
      modalCloseAria: 'Close dialog',
      modalInstructions: (col) =>
        `Enter the exact text used in your table's ${col} column for each category (you may leave lines blank or separate multiple synonyms with commas, e.g. Pathogenic, P, 5).`,
      modalNoticePrefix: 'Notice:',
      modalNoticeBody: (col) =>
        `any value in the ${col} column that does not match (or empty cells) will automatically be categorized as "No previous classification".`,
      modalCancel: 'Cancel',
      modalApply: 'Apply mapping',
      prevFields: {
        pathogenic: { label: 'Pathogenic =', placeholder: 'e.g. Pathogenic, P, Class 5' },
        likely_pathogenic: { label: 'Likely pathogenic =', placeholder: 'e.g. Likely pathogenic, LP, Class 4' },
        vus: { label: 'Uncertain significance =', placeholder: 'e.g. VUS, Uncertain significance, Class 3' },
        likely_benign: { label: 'Likely benign =', placeholder: 'e.g. Likely benign, LB, Class 2' },
        benign: { label: 'Benign =', placeholder: 'e.g. Benign, B, Class 1' },
        other: { label: 'Other =', placeholder: 'e.g. Risk factor, Conflicting, Drug response, Other' },
      },
      prevFilterLabels: {
        pathogenic: 'Pathogenic',
        likely_pathogenic: 'Likely pathogenic',
        vus: 'Uncertain significance',
        likely_benign: 'Likely benign',
        benign: 'Benign',
        other: 'Other',
        unclassified: 'No previous classification',
      },
      currentClassLabels: {
        benign: 'Benign (B)',
        likely_benign: 'Likely benign (LB)',
        vus: 'Uncertain significance (VUS)',
        likely_pathogenic: 'Likely pathogenic (LP)',
        pathogenic: 'Pathogenic (P)',
        conflicting: 'Conflicting classifications',
        other: 'Other (Drug response, Risk factor...)',
      },
    },
    history: {
      title: 'History',
      subtitle: '',
      searchPlaceholder: 'Search history...',
      clearHistory: 'Clear history',
      empty: 'No queries saved in this browser yet. Run a batch in the Annotate tab.',
      emptyFiltered: 'No history entries match your search.',
      colTime: 'Time',
      colVariant: 'Gene / HGVS',
      colTranscript: 'Transcript used',
      colSource: 'Source',
      colLatency: 'Latency',
      colVerdict: 'Verdict',
      colLink: 'Link',
      viewSource: 'View source',
    },
    confirm: {
      cancel: 'Cancel',
      clearTableTitle: 'Are you sure you want to clear the table?',
      clearTableDesc: 'All loaded rows and current results in the table will be removed.',
      clearTableConfirm: 'Clear table',
      clearCacheTitle: 'Are you sure you want to clear the cache?',
      clearCacheDesc: 'All variants stored in your session cache will be deleted and future runs will re-query external repositories.',
      clearCacheConfirm: 'Clear cache',
      stopMappingTitle: 'Are you sure you want to stop mapping?',
      stopMappingDesc: 'Pending variants in the queue will be cancelled. Results already mapped will be kept.',
      stopMappingConfirm: 'Stop mapping',
    },
    cache: {
      title: 'Cache',
      subtitle: () =>
        'For local resolution of variants already evaluated in this session without querying external repositories.',
      filterPlaceholder: 'Filter cache...',
      refresh: 'Refresh',
      clearCache: 'Clear cache',
      loading: 'Loading local cache...',
      statEntries: 'Variants in local cache',
      statHits: 'Cache hits',
      statSavings: 'API savings rate',
      statDisk: 'Disk usage',
      empty: 'No entries stored in local cache yet.',
      colVariant: 'Gene / HGVS',
      colTranscript: 'Transcript',
      colVerdict: 'Stored verdict',
      colSavedAt: 'Saved at',
      colAction: 'Action',
      deleteBtn: 'Delete',
      advancedTitle: 'Advanced options',
      advancedSubtitle: 'Export the full local cache as a date-stamped .json snapshot, merge one or more snapshots into your existing cache (preserving all unique variants and removing duplicates), or replace the current cache.',
      exportJsonBtn: 'Export cache (.json)',
      exportingJson: 'Exporting...',
      importJsonBtn: 'Merge cache (.json)',
      replaceJsonBtn: 'Replace cache (.json)',
      importingJson: 'Importing...',
      exportSuccess: (count, filename) => `Exported ${count} cached ${count === 1 ? 'entry' : 'entries'} to ${filename}.`,
      exportError: 'Could not export the cache snapshot.',
      importSuccess: (added, duplicates, skipped, totalEntries) => {
        const parts = [`Merged into existing cache: +${added} unique ${added === 1 ? 'variant' : 'variants'} added (${totalEntries} total)`];
        if (duplicates > 0) parts.push(`${duplicates} ${duplicates === 1 ? 'duplicate' : 'duplicates'} skipped`);
        if (skipped > 0) parts.push(`${skipped} invalid`);
        return `${parts.join(' · ')}.`;
      },
      replaceSuccess: (added, skipped) => {
        const parts = [`Cache replaced with ${added} unique ${added === 1 ? 'variant' : 'variants'}`];
        if (skipped > 0) parts.push(`${skipped} skipped`);
        return `${parts.join(' · ')}.`;
      },
      replaceConfirmTitle: 'Are you sure you want to replace the current cache?',
      replaceConfirmDesc: 'All existing entries in the current cache will be overwritten by the uploaded .json file. Use "Merge cache (.json)" if you want to keep existing variants.',
      replaceConfirmBtn: 'Replace cache',
      importInvalidJson: 'Invalid file: please upload a valid SNV Re-Class .json cache file.',
      importError: 'Could not import the uploaded cache file.',
    },
    excel: {
      sheetName: 'Reclassification',
      colRow: 'Row',
      colGene: 'Gene',
      colHgvsInput: 'Input_HGVS_c',
      colTranscriptResolved: 'Resolved_Transcript',
      colTranscriptOrigin: 'Transcript_Source',
      colCurrentVerdict: 'Current_Verdict',
      colFranklinCriteria: 'Franklin_Criteria',
      colVerdictDate: 'Verdict_Date',
      colReviewStrength: 'Review_Strength_Criteria',
      colCoordsHg19: 'Genomic_Coords_hg19',
      colCoordsHg38: 'Genomic_Coords_hg38',
      colOfficialSource: 'Official_Source',
      invalidSheetName: 'Invalid_Rows',
      invalidFilenamePrefix: 'ClinVar_Invalid_Rows',
      colDetailSummary: 'Summary_Conflict_ACMG_Details',
      colDirectLink: 'Direct_Link',
      colQueryOrigin: 'Query_Origin',
      originCache: 'Local cache (24h)',
      originLive: 'Live query',
      noMatchPrefix: 'No match',
      nonMatchingTranscriptsPrefix: 'Non-matching transcripts: ',
      proteinCheckPrefix: 'Protein verification: ',
      maneNotePrefix: 'MANE note: ',
      conflictWeightPrefix: 'Conflict weighting: ',
      meanLabel: 'mean ',
      errorFallback: 'Query error',
      notAvailable: 'Not available',
      noDetail: 'No additional details',
      noLink: 'No link',
      noMatchForProtein: (p) => `No match for ${p}`,
    },
    csv: {
      emptyFileWarning: 'No valid rows were found in the file.',
      emptyExcelWarning: 'The Excel file does not contain any worksheets with data.',
      missingRequiredCols: (row, detail) => `Row ${row}: missing required columns (${detail}).`,
      invalidRowsSummary: (count) =>
        count === 1
          ? '1 row without a valid variant in the selected input.'
          : `${count} rows without valid variants in the selected input.`,
      detailClinvar: 'ClinVar_ID',
      detailCoord: 'Coordinate: Chr-Pos-Ref-Alt',
      detailGenomic4: 'Chr, Pos, Ref, Alt',
      detailTranscript3: 'Gene, Transcript, HGVS.c',
      detailGeneHgvs: 'Gene, HGVS.c',
      defaultExtraPrefix: 'Extra_Column',
      defaultPrevVerdictCol: 'Previous_Verdict',
      samplePathogenic: 'Pathogenic',
      sampleLikelyBenign: 'Likely benign',
      sampleVus: 'VUS',
    },
  },

  de: {
    app: {
      subtitleLine1:
        'Automatisiertes Tool zur Reklassifizierung von Einzelnukleotid-Varianten (SNVs) über API an offizielle Datenbanken und Berechnung von ACMG-Kriterien',
      subtitleLine2: 'EUROMEDLAB 2027',
      languageSwitcherAria: 'Sprache der Benutzeroberfläche',
      mainNavAria: 'Hauptnavigation',
      navAnnotate: 'Batch annotieren',
      navHistory: 'Verlauf',
      navCache: 'Cache',
      exportTooltipLabel: 'Informationen zum Excel-Export',
      exportTooltipTitle: 'Was enthält die exportierte Excel-Datei (.xlsx)?',
      exportTooltipP1: 'Behält alle Eingabespalten (inklusive Zusatzspalten wie Vorherige_Bewertung) zusammen mit der neuen klinischen Annotation bei.',
      exportTooltipP2: 'Ergänzt das aufgelöste RefSeq-Transkript, die aktuelle Bewertung mit Farbcodierung, Bewertungsdatum, Prüfstatus, VUS-Zusammenfassung, widersprüchliche Einreichungen oder ACMG-Kriterien.',
      exportTooltipP3: 'Enthält direkte anklickbare Links zu ClinVar oder Franklin für jede Variante. Bei aktiven Filtern können Sie auch nur die gefilterten Varianten exportieren.',
      exportExcelBtn: 'Ergebnisse exportieren (.xlsx)',
      exportFilteredExcelBtn: 'Gefilterte Ergebnisse (.xlsx)',
      exportFilteredSuffix: 'Gefiltert',
      assemblyLabel: 'Assemblierung:',
      assemblyTooltipLabel: 'Informationen zu GRCh37 vs. GRCh38 Referenzgenom',
      assemblyTooltipTitle: 'Referenzgenom-Assemblierung (GRCh37 vs. GRCh38)',
      assemblyTooltipP1: 'Wählen Sie das Referenzgenom Ihrer Bioinformatik-Pipeline und VCF-Koordinaten (hg19/GRCh37 oder hg38/GRCh38).',
      assemblyTooltipP2: 'Bestimmt die Auflösung genomischer Koordinaten, direkte Ensembl-VEP-Abfragen und Links zu Franklin by Genoox.',
      assemblyTooltipP3: 'Beeinflusst nicht ClinVar-HGVS-Abfragen über RefSeq-Transkript (NM_) oder ClinVar-ID, da diese assemblierungsunabhängig sind.',
      assemblyToggleAria: 'Referenzgenom-Assemblierung wählen',
      recentActivityTitle: 'Letzte Sitzungsaktivität',
      recentActivitySeeAll: 'Gesamten Verlauf anzeigen',
      unexpectedError: 'Unerwarteter Fehler',
      serverConnectionError: 'Verbindung zum Server fehlgeschlagen',
      disclaimerPrefix: 'Hinweis zur technischen Nutzung:',
      disclaimerBody:
        'Diese Anwendung ist ein bioinformatisches Werkzeug zur technischen Unterstützung und Forschung; sie ist kein zertifiziertes Medizinprodukt / In-vitro-Diagnostikum (IVDR / CE-Kennzeichnung) und ersetzt weder die klinische Beurteilung noch die diagnostische Validierung.',
      githubLinkAria: 'SNV Re-Class Quellcode auf GitHub ansehen',
      githubFooterText: 'Quellcode auf GitHub',
    },
    results: {
      emptyTitle: 'Mapping-Ergebnisse',
      emptyBody:
        'Bearbeiten Sie Zellen direkt in der oberen Tabelle, importieren Sie eine CSV-/Excel-Datei oder fügen Sie Zusatzspalten (z. B. Vorherige_Bewertung) hinzu und klicken Sie auf Mapping starten, um aktuelle ClinVar- und Franklin-Klassifikationen zu vergleichen.',
      kpiBatch: 'Varianten im Batch',
      kpiPathogenic: 'Pathogen / Wahrsch. path.',
      kpiConflictingFranklin: 'Widersprüchl. / Franklin',
      kpiCache: 'Aus Cache aufgelöst',
      filterBy: 'Filtern nach:',
      logicOpAria: (i) => `Logischer Operator für Bedingung ${i}`,
      selectFilterAria: (i) => `Ergebnisfilter ${i} auswählen`,
      filterNoneAll: (total) => `Kein Filter (Alle · ${total})`,
      filterSelectCondition: 'Bedingung wählen...',
      filterMapped: (n) => `Zugeordnete Varianten (${n})`,
      filterInProgress: (n) => `Varianten im Mapping (${n})`,
      filterClinvar: (n) => `In ClinVar abgefragt (${n})`,
      filterFranklin: (n) => `In Franklin abgefragt (${n})`,
      filterReclassified: (n) => `Reklassifizierte Varianten (${n})`,
      filterNotReclassified: (n) => `Nicht reklassifiziert (${n})`,
      filterPrevClass: 'Vorherige Klassifikation (==)',
      filterCurrentClass: 'Aktuelle Klassifikation (==)',
      filterGene: 'Gen (HGNC)',
      filterTranscript: 'Transkript',
      filterChromosome: 'Chromosom',
      filterMappingErrors: (n) => `Mapping-Fehler (${n})`,
      selectPrevClassAria: 'Zugewiesene vorherige Klassifikation wählen',
      selectPrevClassPlaceholder: 'Vorherige Klasse wählen...',
      assignPrevClassesRequired: (col) => `${col}-Klassen zuweisen (erforderlich)`,
      selectCurrentClassAria: 'Exakte aktuelle Klassifikation wählen',
      selectCurrentClassPlaceholder: 'Klassifikation wählen...',
      filterGeneAria: 'Nach Gen filtern (HGNC)',
      filterGenePlaceholder: 'z. B. BRCA1 oder BRCA1, TP53',
      filterTranscriptAria: 'Nach Transkript filtern',
      filterTranscriptPlaceholder: 'z. B. NM_007294.4 oder NM_007294',
      selectChromosomeAria: 'Chromosom wählen',
      selectChromosomePlaceholder: 'Chromosom wählen...',
      removeConditionAria: (i) => `Bedingung ${i} entfernen`,
      removeConditionTitle: 'Diese Bedingung entfernen',
      addFilterBtn: 'Filter hinzufügen (AND / OR)',
      editPrevClassesBtn: (col) => `${col}-Klassen bearbeiten`,
      clearFiltersBtn: 'Filter zurücksetzen',
      searchPlaceholder: 'Gen, HGVS, Spalten suchen...',
      downloadXlsx: 'Ergebnisse exportieren (.xlsx)',
      filteredXlsx: 'Gefilterte Ergebnisse (.xlsx)',
      colVariant: 'Variante (Gen / HGVS)',
      colTranscript: 'Transkript & Version',
      colCurrentVerdict: 'Aktuelle Bewertung',
      colFranklinCriteria: 'Franklin-Kriterien',
      colDate: 'Datum',
      colStrength: 'Evidenz / Kriterien',
      colCoordsHg19: 'Koord. (hg19)',
      colCoordsHg38: 'Koord. (hg38)',
      colSource: 'Quelle',
      collapseDetails: 'Details ausblenden',
      expandDetails: 'Details einblenden',
      rowNum: (n) => `Zeile ${n}`,
      intronicPos: 'Intronische +/- Position',
      localCache: 'Lokaler Cache',
      noIntronicMatch: (h) => `Keine intronische Übereinstimmung für ${h}`,
      noProteinMatchShort: (p) => `Keine Übereinstimmung mit ${p}`,
      noRefMatch: (h) => `Kein Ref-Nukleotid-Treffer (${h})`,
      nonMatchingTranscripts: 'Nicht übereinstimmende Transkripte: ',
      matchesProtein: (p) => `Stimmt überein mit ${p}`,
      refVerified: 'Ref-Nukleotid verifiziert',
      queued: 'In Warteschlange',
      queryingNcbi: 'Frage ClinVar (NCBI) ab...',
      queryStages: {
        cache: 'Prüfe Cache...',
        ensembl_catalog: 'Frage Ensembl (MANE/Transkripte) ab...',
        ensembl_sequence: 'Frage Ensembl-Referenzsequenz ab...',
        ensembl_vep_grch38: 'Frage Ensembl VEP ab...',
        ensembl_vep_grch37: 'Frage Ensembl VEP ab...',
        ensembl_vep_batch_grch38: 'Batch-Vorabruf in Ensembl VEP...',
        ensembl_vep_batch_grch37: 'Batch-Vorabruf in Ensembl VEP...',
        ncbi_clinvar: 'Frage ClinVar (NCBI) ab...',
        ncbi_vcv: 'Lade ClinVar-VCV-Details (NCBI)...',
        ncbi_refseq: 'Frage RefSeq (NCBI) ab...',
        franklin: 'Frage Franklin (ACMG) ab...',
      },
      queryError: 'Abfragefehler',
      excessiveTimeoutError: 'Fehler wegen zu langer Abfragedauer (> 10 Min.)',
      retry: 'Wiederholen',
      weightingShort: (lbl, b, lb, vus, lp, p) =>
        `Gewichtung: ${lbl} · B: ${b} · LB: ${lb} · VUS: ${vus} · LP: ${lp} · P: ${p} (Klick für Details)`,
      criteriaPrefix: 'Kriterien',
      clickFranklinDetails: 'Klick für Franklin-/VEP-Details',
      deleteRowTitle: (n) => `Zeile ${n} aus Ergebnissen entfernen`,
      proteinVerificationLabel: 'Proteinprüfung (HGVS.p): ',
      noProteinMatchLabel: (p) => `Keine Protein-Übereinstimmung (${p}): `,
      noTranscriptMatchLabel: 'Keine Transkript-Übereinstimmung: ',
      noTranscriptSelectedMsg: 'es wurde kein Transkript oder Urteil ausgewählt.',
      maneNoteLabel: 'MANE-Transkript-Hinweis: ',
      vusSummaryTitle: 'VUS-Zusammenfassung',
      conflictingTitle: (n) => `Aufschlüsselung widersprüchlicher Einreichungen (${n})`,
      weightingLabel: 'Gewichtung: ',
      meanLabel: 'Mittel ',
      subColDate: 'Datum',
      subColVerdict: 'Bewertung',
      subColSubmitter: 'Einreicher / Labor',
      subColCriteria: 'Kriterien / Kommentar',
      franklinTitle: 'Franklin / ACMG-Kriterienbewertung (Variante nicht in ClinVar)',
      openInFranklin: 'Variante in Franklin öffnen',
      acmgColCriterion: 'ACMG-Kriterium',
      acmgColDirection: 'Richtung',
      acmgColStrength: 'Stärke',
      acmgColEvidence: 'Franklin-Evidenz',
      noMatchingVariant: 'Keine Variante entspricht dem aktuellen Filter.',
      modalTitle: (col) => `Klassen für ${col} zuweisen`,
      modalSubtitle: (col) =>
        `Definieren Sie die genaue Nomenklatur Ihres Labors in der Spalte ${col}, um nach vorheriger Klasse zu filtern oder reklassifizierte Varianten zu erkennen.`,
      modalCloseAria: 'Dialog schließen',
      modalInstructions: (col) =>
        `Geben Sie den exakten Text aus der Spalte ${col} Ihrer Tabelle für jede Kategorie ein (Zeilen können leer bleiben; mehrere Synonyme mit Kommas trennen, z. B. Pathogen, P, 5).`,
      modalNoticePrefix: 'Hinweis:',
      modalNoticeBody: (col) =>
        `jeder Wert in der Spalte ${col} ohne Übereinstimmung (oder leere Zellen) wird automatisch als „Keine vorherige Klassifikation“ eingestuft.`,
      modalCancel: 'Abbrechen',
      modalApply: 'Zuordnung anwenden',
      prevFields: {
        pathogenic: { label: 'Pathogen =', placeholder: 'z. B. Pathogen, P, Klasse 5' },
        likely_pathogenic: { label: 'Wahrscheinlich pathogen =', placeholder: 'z. B. Wahrscheinlich pathogen, LP, Klasse 4' },
        vus: { label: 'Unklare Signifikanz =', placeholder: 'z. B. VUS, Unklare Signifikanz, Klasse 3' },
        likely_benign: { label: 'Wahrscheinlich benigne =', placeholder: 'z. B. Wahrscheinlich benigne, LB, Klasse 2' },
        benign: { label: 'Benigne =', placeholder: 'z. B. Benigne, B, Klasse 1' },
        other: { label: 'Sonstige =', placeholder: 'z. B. Risikofaktor, Konflikt, Sonstige' },
      },
      prevFilterLabels: {
        pathogenic: 'Pathogen',
        likely_pathogenic: 'Wahrscheinlich pathogen',
        vus: 'Unklare Signifikanz',
        likely_benign: 'Wahrscheinlich benigne',
        benign: 'Benigne',
        other: 'Sonstige',
        unclassified: 'Keine vorherige Klassifikation',
      },
      currentClassLabels: {
        benign: 'Benigne (B)',
        likely_benign: 'Wahrscheinlich benigne (LB)',
        vus: 'Unklare Signifikanz (VUS)',
        likely_pathogenic: 'Wahrscheinlich pathogen (LP)',
        pathogenic: 'Pathogen (P)',
        conflicting: 'Widersprüchliche Klassifikationen',
        other: 'Sonstige (Drug response, Risk factor...)',
      },
    },
    history: {
      title: 'Verlauf',
      subtitle: '',
      searchPlaceholder: 'Verlauf durchsuchen...',
      clearHistory: 'Verlauf leeren',
      empty: 'In diesem Browser wurden noch keine Abfragen gespeichert. Starten Sie eine Charge im Tab Chargen-Annotation.',
      emptyFiltered: 'Keine Verlaufseinträge entsprechen Ihrer Suche.',
      colTime: 'Uhrzeit',
      colVariant: 'Gen / HGVS',
      colTranscript: 'Verwendetes Transkript',
      colSource: 'Quelle',
      colLatency: 'Latenz',
      colVerdict: 'Bewertung',
      colLink: 'Link',
      viewSource: 'Quelle öffnen',
    },
    confirm: {
      cancel: 'Abbrechen',
      clearTableTitle: 'Möchten Sie die Tabelle wirklich leeren?',
      clearTableDesc: 'Alle geladenen Zeilen und aktuellen Ergebnisse in der Tabelle werden entfernt.',
      clearTableConfirm: 'Tabelle leeren',
      clearCacheTitle: 'Möchten Sie den Cache wirklich leeren?',
      clearCacheDesc: 'Alle im Sitzungs-Cache gespeicherten Varianten werden gelöscht; künftige Läufe fragen die Repositorien erneut ab.',
      clearCacheConfirm: 'Cache leeren',
      stopMappingTitle: 'Möchten Sie die Kartierung wirklich stoppen?',
      stopMappingDesc: 'Ausstehende Varianten in der Warteschlange werden abgebrochen. Bereits kartierte Ergebnisse bleiben erhalten.',
      stopMappingConfirm: 'Kartierung stoppen',
    },
    cache: {
      title: 'Cache',
      subtitle: () =>
        'Zur lokalen Auflösung von Varianten, die bereits in dieser Sitzung bewertet wurden, ohne Abfrage externer Datenbanken.',
      filterPlaceholder: 'Cache filtern...',
      refresh: 'Aktualisieren',
      clearCache: 'Cache leeren',
      loading: 'Lokaler Cache wird geladen...',
      statEntries: 'Varianten im lokalen Cache',
      statHits: 'Cache-Treffer',
      statSavings: 'API-Einsparungsrate',
      statDisk: 'Speicherbelegung',
      empty: 'Noch keine Einträge im lokalen Cache gespeichert.',
      colVariant: 'Gen / HGVS',
      colTranscript: 'Transkript',
      colVerdict: 'Gespeicherte Bewertung',
      colSavedAt: 'Gespeichert',
      colAction: 'Aktion',
      deleteBtn: 'Löschen',
      advancedTitle: 'Erweiterte Optionen',
      advancedSubtitle: 'Vollständigen lokalen Cache als datierte .json-Datei exportieren, Dateien ohne Überschreiben zusammenführen (alle eindeutigen Varianten behalten, Duplikate entfernen) oder den aktuellen Cache ersetzen.',
      exportJsonBtn: 'Cache exportieren (.json)',
      exportingJson: 'Exportiere...',
      importJsonBtn: 'Cache zusammenführen (.json)',
      replaceJsonBtn: 'Cache ersetzen (.json)',
      importingJson: 'Importiere...',
      exportSuccess: (count, filename) => `${count} Cache-${count === 1 ? 'Eintrag' : 'Einträge'} als ${filename} exportiert.`,
      exportError: 'Der Cache konnte nicht exportiert werden.',
      importSuccess: (added, duplicates, skipped, totalEntries) => {
        const parts = [`Mit bestehendem Cache zusammengeführt: +${added} neue eindeutige ${added === 1 ? 'Variante' : 'Varianten'} (${totalEntries} gesamt)`];
        if (duplicates > 0) parts.push(`${duplicates} ${duplicates === 1 ? 'Duplikat' : 'Duplikate'} übersprungen`);
        if (skipped > 0) parts.push(`${skipped} ungültig`);
        return `${parts.join(' · ')}.`;
      },
      replaceSuccess: (added, skipped) => {
        const parts = [`Cache ersetzt durch ${added} eindeutige ${added === 1 ? 'Variante' : 'Varianten'}`];
        if (skipped > 0) parts.push(`${skipped} übersprungen`);
        return `${parts.join(' · ')}.`;
      },
      replaceConfirmTitle: 'Möchten Sie den aktuellen Cache wirklich ersetzen?',
      replaceConfirmDesc: 'Alle vorhandenen Einträge im aktuellen Cache werden durch die hochgeladene .json-Datei ersetzt. Nutzen Sie „Cache zusammenführen (.json)“, um vorhandene Varianten zu behalten.',
      replaceConfirmBtn: 'Cache ersetzen',
      importInvalidJson: 'Ungültige Datei: Bitte laden Sie eine gültige SNV-Re-Class-.json-Cache-Datei hoch.',
      importError: 'Die hochgeladene Cache-Datei konnte nicht importiert werden.',
    },
    excel: {
      sheetName: 'Reklassifikation',
      colRow: 'Zeile',
      colGene: 'Gen',
      colHgvsInput: 'HGVS_c_Eingabe',
      colTranscriptResolved: 'Aufgeloestes_Transkript',
      colTranscriptOrigin: 'Transkript_Quelle',
      colCurrentVerdict: 'Aktuelle_Bewertung',
      colFranklinCriteria: 'Franklin_Kriterien',
      colVerdictDate: 'Bewertungsdatum',
      colReviewStrength: 'Pruefstatus_Kriterien',
      colCoordsHg19: 'Genom_Koord_hg19',
      colCoordsHg38: 'Genom_Koord_hg38',
      colOfficialSource: 'Offizielle_Quelle',
      invalidSheetName: 'Ungueltige_Zeilen',
      invalidFilenamePrefix: 'ClinVar_Ungueltige_Zeilen',
      colDetailSummary: 'Zusammenfassung_Konflikt_ACMG',
      colDirectLink: 'Direktlink',
      colQueryOrigin: 'Abfrage_Herkunft',
      originCache: 'Lokaler Cache (24h)',
      originLive: 'Live-Abfrage',
      noMatchPrefix: 'Keine Übereinstimmung',
      nonMatchingTranscriptsPrefix: 'Nicht übereinstimmende Transkripte: ',
      proteinCheckPrefix: 'Proteinprüfung: ',
      maneNotePrefix: 'MANE-Hinweis: ',
      conflictWeightPrefix: 'Konfliktgewichtung: ',
      meanLabel: 'Mittel ',
      errorFallback: 'Abfragefehler',
      notAvailable: 'Nicht verfügbar',
      noDetail: 'Keine weiteren Details',
      noLink: 'Kein Link',
      noMatchForProtein: (p) => `Keine Übereinstimmung mit ${p}`,
    },
    csv: {
      emptyFileWarning: 'In der Datei wurden keine gültigen Zeilen gefunden.',
      emptyExcelWarning: 'Die Excel-Datei enthält keine Arbeitsblätter mit Daten.',
      missingRequiredCols: (row, detail) => `Zeile ${row}: erforderliche Spalten fehlen (${detail}).`,
      invalidRowsSummary: (count) =>
        count === 1
          ? '1 Zeile ohne gültige Variante in der ausgewählten Eingabe.'
          : `${count} Zeilen ohne gültige Varianten in der ausgewählten Eingabe.`,
      detailClinvar: 'ClinVar_ID',
      detailCoord: 'Koordinate: Chr-Pos-Ref-Alt',
      detailGenomic4: 'Chr, Pos, Ref, Alt',
      detailTranscript3: 'Gen, Transkript, HGVS.c',
      detailGeneHgvs: 'Gen, HGVS.c',
      defaultExtraPrefix: 'Zusatzspalte',
      defaultPrevVerdictCol: 'Vorherige_Bewertung',
      samplePathogenic: 'Pathogen',
      sampleLikelyBenign: 'Wahrscheinlich benigne',
      sampleVus: 'VUS',
    },
  },

  fr: {
    app: {
      subtitleLine1:
        'Outil automatisé pour la reclassification des variants mononucléotidiques (SNVs) via API aux bases officielles et calcul des critères ACMG',
      subtitleLine2: 'EUROMEDLAB 2027',
      languageSwitcherAria: "Langue de l'interface",
      mainNavAria: 'Navigation principale',
      navAnnotate: 'Annoter un lot',
      navHistory: 'Historique',
      navCache: 'Cache',
      exportTooltipLabel: "Informations sur l'export Excel",
      exportTooltipTitle: 'Que contient le fichier Excel (.xlsx) exporté ?',
      exportTooltipP1: "Conserve toutes les colonnes d'entrée (y compris les colonnes supplémentaires comme Verdict_Precedent) ainsi que la nouvelle annotation clinique.",
      exportTooltipP2: 'Ajoute le transcrit RefSeq résolu, le verdict actuel avec code couleur, la date d’évaluation, le niveau de revue, le résumé VUS, le détail des soumissions conflictuelles ou les critères ACMG.',
      exportTooltipP3: 'Inclut des liens cliquables directs vers ClinVar ou Franklin pour chaque variant. Si des filtres sont actifs, vous pouvez aussi exporter uniquement les variants filtrés.',
      exportExcelBtn: 'Exporter les résultats (.xlsx)',
      exportFilteredExcelBtn: 'Exporter résultats filtrés (.xlsx)',
      exportFilteredSuffix: 'Filtre',
      assemblyLabel: 'Assemblage :',
      assemblyTooltipLabel: "Informations sur l'assemblage génomique GRCh37 vs GRCh38",
      assemblyTooltipTitle: 'Assemblage du génome de référence (GRCh37 vs GRCh38)',
      assemblyTooltipP1: 'Sélectionnez le génome de référence utilisé par votre pipeline bioinformatique et vos coordonnées VCF (hg19/GRCh37 ou hg38/GRCh38).',
      assemblyTooltipP2: 'Détermine la résolution des coordonnées génomiques, les requêtes directes Ensembl VEP et les liens vers Franklin by Genoox.',
      assemblyTooltipP3: "N'affecte pas les requêtes ClinVar HGVS par transcrit RefSeq (NM_) ou par ClinVar ID, qui sont indépendantes de l'assemblage.",
      assemblyToggleAria: 'Sélectionner le génome de référence',
      recentActivityTitle: 'Activité récente de la session',
      recentActivitySeeAll: "Voir tout l'historique",
      unexpectedError: 'Erreur inattendue',
      serverConnectionError: 'Impossible de se connecter au serveur',
      disclaimerPrefix: "Avis d'usage technique :",
      disclaimerBody:
        "Cette application est un outil bioinformatique de soutien technique et de recherche ; elle ne constitue pas un dispositif médical de diagnostic in vitro certifié (IVDR / marquage CE) et ne remplace pas le jugement clinique ni la validation diagnostique.",
      githubLinkAria: 'Voir le code source de SNV Re-Class sur GitHub',
      githubFooterText: 'Code source sur GitHub',
    },
    results: {
      emptyTitle: 'Résultats du mapping',
      emptyBody:
        'Modifiez les cellules dans le tableau ci-dessus, importez un fichier CSV/Excel ou ajoutez des colonnes supplémentaires (comme Verdict_Precedent) puis cliquez sur Lancer le mapping pour comparer les verdicts actuels de ClinVar et Franklin.',
      kpiBatch: 'Variants dans le lot',
      kpiPathogenic: 'Pathogène / Prob. path.',
      kpiConflictingFranklin: 'Conflictuels / Franklin',
      kpiCache: 'Résolus depuis le cache',
      filterBy: 'Filtrer par :',
      logicOpAria: (i) => `Opérateur logique pour la condition ${i}`,
      selectFilterAria: (i) => `Sélectionner le filtre de résultats ${i}`,
      filterNoneAll: (total) => `Sans filtre (Tous · ${total})`,
      filterSelectCondition: 'Choisir une condition...',
      filterMapped: (n) => `Variants mappés (${n})`,
      filterInProgress: (n) => `Variants en cours de mapping (${n})`,
      filterClinvar: (n) => `Consultés dans ClinVar (${n})`,
      filterFranklin: (n) => `Consultés dans Franklin (${n})`,
      filterReclassified: (n) => `Variants reclassifiés (${n})`,
      filterNotReclassified: (n) => `Non reclassifiés (${n})`,
      filterPrevClass: 'Classification précédente (==)',
      filterCurrentClass: 'Classification actuelle (==)',
      filterGene: 'Gène (HGNC)',
      filterTranscript: 'Transcrit',
      filterChromosome: 'Chromosome',
      filterMappingErrors: (n) => `Erreurs de mapping (${n})`,
      selectPrevClassAria: 'Sélectionner la classification précédente assignée',
      selectPrevClassPlaceholder: 'Choisir une classe précédente...',
      assignPrevClassesRequired: (col) => `Définir les classes ${col} (requis)`,
      selectCurrentClassAria: 'Sélectionner la classification actuelle exacte',
      selectCurrentClassPlaceholder: 'Choisir une classification...',
      filterGeneAria: 'Filtrer par gène (HGNC)',
      filterGenePlaceholder: 'ex. BRCA1 ou BRCA1, TP53',
      filterTranscriptAria: 'Filtrer par transcrit',
      filterTranscriptPlaceholder: 'ex. NM_007294.4 ou NM_007294',
      selectChromosomeAria: 'Sélectionner le chromosome',
      selectChromosomePlaceholder: 'Choisir un chromosome...',
      removeConditionAria: (i) => `Supprimer la condition ${i}`,
      removeConditionTitle: 'Supprimer cette condition',
      addFilterBtn: 'Ajouter un filtre (AND / OR)',
      editPrevClassesBtn: (col) => `Modifier les classes ${col}`,
      clearFiltersBtn: 'Effacer les filtres',
      searchPlaceholder: 'Rechercher gène, HGVS, colonnes...',
      downloadXlsx: 'Exporter les résultats (.xlsx)',
      filteredXlsx: 'Exporter résultats filtrés (.xlsx)',
      colVariant: 'Variant (Gène / HGVS)',
      colTranscript: 'Transcrit et version',
      colCurrentVerdict: 'Verdict actuel',
      colFranklinCriteria: 'Critères Franklin',
      colDate: 'Date',
      colStrength: 'Force / Critères',
      colCoordsHg19: 'Coord. (hg19)',
      colCoordsHg38: 'Coord. (hg38)',
      colSource: 'Source',
      collapseDetails: 'Masquer les détails',
      expandDetails: 'Afficher les détails',
      rowNum: (n) => `Ligne ${n}`,
      intronicPos: 'Position intronique +/-',
      localCache: 'Cache local',
      noIntronicMatch: (h) => `Aucune correspondance intronique pour ${h}`,
      noProteinMatchShort: (p) => `Aucune correspondance avec ${p}`,
      noRefMatch: (h) => `Aucune correspondance nucléotide réf. (${h})`,
      nonMatchingTranscripts: 'Transcrits non concordants : ',
      matchesProtein: (p) => `Concorde avec ${p}`,
      refVerified: 'Nucléotide réf. vérifié',
      queued: "En file d'attente",
      queryingNcbi: 'Requête ClinVar (NCBI)...',
      queryStages: {
        cache: 'Vérification du cache...',
        ensembl_catalog: 'Requête Ensembl (MANE/transcrits)...',
        ensembl_sequence: 'Requête séquence de référence Ensembl...',
        ensembl_vep_grch38: 'Requête Ensembl VEP...',
        ensembl_vep_grch37: 'Requête Ensembl VEP...',
        ensembl_vep_batch_grch38: 'Préchargement par lot Ensembl VEP...',
        ensembl_vep_batch_grch37: 'Préchargement par lot Ensembl VEP...',
        ncbi_clinvar: 'Requête ClinVar (NCBI)...',
        ncbi_vcv: 'Téléchargement VCV ClinVar (NCBI)...',
        ncbi_refseq: 'Requête RefSeq (NCBI)...',
        franklin: 'Requête Franklin (ACMG)...',
      },
      queryError: 'Erreur de requête',
      excessiveTimeoutError: 'Erreur de temps excessif (> 10 min)',
      retry: 'Réessayer',
      weightingShort: (lbl, b, lb, vus, lp, p) =>
        `Pondération : ${lbl} · B : ${b} · LB : ${lb} · VUS : ${vus} · LP : ${lp} · P : ${p} (cliquer pour détails)`,
      criteriaPrefix: 'Critères',
      clickFranklinDetails: 'Cliquer pour détails Franklin / VEP',
      deleteRowTitle: (n) => `Supprimer la ligne ${n} des résultats`,
      proteinVerificationLabel: 'Vérification protéique (HGVS.p) : ',
      noProteinMatchLabel: (p) => `Aucune concordance protéique (${p}) : `,
      noTranscriptMatchLabel: 'Aucune concordance de transcrit : ',
      noTranscriptSelectedMsg: "aucun transcrit ni verdict n'a été sélectionné.",
      maneNoteLabel: 'Note transcrit MANE : ',
      vusSummaryTitle: 'Résumé du verdict VUS',
      conflictingTitle: (n) => `Détail des soumissions conflictuelles (${n})`,
      weightingLabel: 'Pondération : ',
      meanLabel: 'moyenne ',
      subColDate: 'Date',
      subColVerdict: 'Verdict',
      subColSubmitter: 'Laboratoire / Soumetteur',
      subColCriteria: 'Critères / Commentaire',
      franklinTitle: 'Évaluation Franklin / Critères ACMG (Variant absent de ClinVar)',
      openInFranklin: 'Ouvrir le variant dans Franklin',
      acmgColCriterion: 'Critère ACMG',
      acmgColDirection: 'Direction',
      acmgColStrength: 'Force',
      acmgColEvidence: 'Preuve Franklin',
      noMatchingVariant: 'Aucun variant ne correspond au filtre actuel.',
      modalTitle: (col) => `Définir les classes de ${col}`,
      modalSubtitle: (col) =>
        `Indiquez la nomenclature exacte utilisée par votre centre dans la colonne ${col} pour filtrer par classe précédente ou détecter les variants reclassifiés.`,
      modalCloseAria: 'Fermer la fenêtre',
      modalInstructions: (col) =>
        `Saisissez le texte exact présent dans la colonne ${col} de votre tableau pour chaque catégorie (vous pouvez laisser des champs vides ou séparer plusieurs synonymes par des virgules, ex. Pathogène, P, 5).`,
      modalNoticePrefix: 'Remarque :',
      modalNoticeBody: (col) =>
        `toute valeur de la colonne ${col} sans correspondance (ou cellule vide) sera automatiquement classée comme « Sans classification précédente ».`,
      modalCancel: 'Annuler',
      modalApply: 'Appliquer',
      prevFields: {
        pathogenic: { label: 'Pathogène =', placeholder: 'ex. Pathogène, P, Classe 5' },
        likely_pathogenic: { label: 'Probablement pathogène =', placeholder: 'ex. Probablement pathogène, LP, Classe 4' },
        vus: { label: 'Signification incertaine =', placeholder: 'ex. VUS, Signification incertaine, Classe 3' },
        likely_benign: { label: 'Probablement bénin =', placeholder: 'ex. Probablement bénin, LB, Classe 2' },
        benign: { label: 'Bénin =', placeholder: 'ex. Bénin, B, Classe 1' },
        other: { label: 'Autres =', placeholder: 'ex. Facteur de risque, Conflit, Autre' },
      },
      prevFilterLabels: {
        pathogenic: 'Pathogène',
        likely_pathogenic: 'Probablement pathogène',
        vus: 'Signification incertaine',
        likely_benign: 'Probablement bénin',
        benign: 'Bénin',
        other: 'Autres',
        unclassified: 'Sans classification précédente',
      },
      currentClassLabels: {
        benign: 'Bénin (B)',
        likely_benign: 'Probablement bénin (LB)',
        vus: 'Signification incertaine (VUS)',
        likely_pathogenic: 'Probablement pathogène (LP)',
        pathogenic: 'Pathogène (P)',
        conflicting: 'Classifications conflictuelles',
        other: 'Autres (Drug response, Risk factor...)',
      },
    },
    history: {
      title: 'Historique',
      subtitle: '',
      searchPlaceholder: "Rechercher dans l'historique...",
      clearHistory: "Effacer l'historique",
      empty: 'Aucune requête enregistrée dans ce navigateur. Lancez un lot dans l’onglet Annoter le lot.',
      emptyFiltered: 'Aucune entrée ne correspond à votre recherche.',
      colTime: 'Heure',
      colVariant: 'Gène / HGVS',
      colTranscript: 'Transcrit utilisé',
      colSource: 'Origine',
      colLatency: 'Latence',
      colVerdict: 'Verdict',
      colLink: 'Lien',
      viewSource: 'Voir la source',
    },
    confirm: {
      cancel: 'Annuler',
      clearTableTitle: 'Voulez-vous vraiment vider le tableau ?',
      clearTableDesc: 'Toutes les lignes chargées et les résultats actuels du tableau seront supprimés.',
      clearTableConfirm: 'Vider le tableau',
      clearCacheTitle: 'Voulez-vous vraiment vider le cache ?',
      clearCacheDesc: 'Toutes les variantes enregistrées dans votre session seront supprimées et les prochaines requêtes interrogeront à nouveau les dépôts.',
      clearCacheConfirm: 'Vider le cache',
      stopMappingTitle: 'Voulez-vous vraiment arrêter le mapping ?',
      stopMappingDesc: 'Les variantes en attente seront annulées. Les résultats déjà mappés seront conservés.',
      stopMappingConfirm: 'Arrêter le mapping',
    },
    cache: {
      title: 'Cache',
      subtitle: () =>
        'Pour la résolution locale des variants déjà évalués durant la session sans interroger les bases externes.',
      filterPlaceholder: 'Filtrer le cache...',
      refresh: 'Actualiser',
      clearCache: 'Vider le cache',
      loading: 'Chargement du cache local...',
      statEntries: 'Variants en cache local',
      statHits: 'Succès du cache',
      statSavings: "Taux d'économie API",
      statDisk: 'Espace disque',
      empty: 'Aucune entrée enregistrée dans le cache local pour le moment.',
      colVariant: 'Gène / HGVS',
      colTranscript: 'Transcrit',
      colVerdict: 'Verdict enregistré',
      colSavedAt: 'Enregistré le',
      colAction: 'Action',
      deleteBtn: 'Supprimer',
      advancedTitle: 'Options avancées',
      advancedSubtitle: 'Exportez tout le cache en .json daté, fusionnez un ou plusieurs fichiers avec le cache existant (tous les variants uniques conservés, doublons supprimés) ou remplacez le cache actuel.',
      exportJsonBtn: 'Exporter le cache (.json)',
      exportingJson: 'Exportation...',
      importJsonBtn: 'Fusionner un cache (.json)',
      replaceJsonBtn: 'Remplacer le cache (.json)',
      importingJson: 'Importation...',
      exportSuccess: (count, filename) => `${count} ${count === 1 ? 'entrée exportée' : 'entrées exportées'} vers ${filename}.`,
      exportError: 'Impossible d’exporter le cache local.',
      importSuccess: (added, duplicates, skipped, totalEntries) => {
        const parts = [`Fusionné avec le cache existant : +${added} ${added === 1 ? 'variant unique ajouté' : 'variants uniques ajoutés'} (${totalEntries} au total)`];
        if (duplicates > 0) parts.push(`${duplicates} ${duplicates === 1 ? 'doublon ignoré' : 'doublons ignorés'}`);
        if (skipped > 0) parts.push(`${skipped} invalides`);
        return `${parts.join(' · ')}.`;
      },
      replaceSuccess: (added, skipped) => {
        const parts = [`Cache remplacé par ${added} ${added === 1 ? 'variant unique' : 'variants uniques'}`];
        if (skipped > 0) parts.push(`${skipped} ignorées`);
        return `${parts.join(' · ')}.`;
      },
      replaceConfirmTitle: 'Voulez-vous vraiment remplacer le cache actuel ?',
      replaceConfirmDesc: 'Toutes les entrées existantes seront remplacées par le fichier .json sélectionné. Utilisez « Fusionner un cache (.json) » pour conserver les variants déjà présents.',
      replaceConfirmBtn: 'Remplacer le cache',
      importInvalidJson: 'Fichier invalide : veuillez sélectionner un fichier .json de cache SNV Re-Class valide.',
      importError: 'Impossible d’importer le fichier de cache sélectionné.',
    },
    excel: {
      sheetName: 'Reclassification',
      colRow: 'Ligne',
      colGene: 'Gene',
      colHgvsInput: 'HGVS_c_Entree',
      colTranscriptResolved: 'Transcrit_Resolu',
      colTranscriptOrigin: 'Source_Transcrit',
      colCurrentVerdict: 'Verdict_Actuel',
      colFranklinCriteria: 'Criteres_Franklin',
      colVerdictDate: 'Date_Verdict',
      colReviewStrength: 'Force_Revue_Criteres',
      colCoordsHg19: 'Coord_Genomiques_hg19',
      colCoordsHg38: 'Coord_Genomiques_hg38',
      colOfficialSource: 'Source_Officielle',
      invalidSheetName: 'Lignes_Invalides',
      invalidFilenamePrefix: 'ClinVar_Lignes_Invalides',
      colDetailSummary: 'Resume_Conflit_ACMG',
      colDirectLink: 'Lien_Direct',
      colQueryOrigin: 'Origine_Requete',
      originCache: 'Cache local (24h)',
      originLive: 'Requête directe',
      noMatchPrefix: 'Aucune concordance',
      nonMatchingTranscriptsPrefix: 'Transcrits non concordants : ',
      proteinCheckPrefix: 'Vérification protéique : ',
      maneNotePrefix: 'Note MANE : ',
      conflictWeightPrefix: 'Pondération conflit : ',
      meanLabel: 'moyenne ',
      errorFallback: 'Erreur de requête',
      notAvailable: 'Non disponible',
      noDetail: 'Aucun détail supplémentaire',
      noLink: 'Aucun lien',
      noMatchForProtein: (p) => `Aucune concordance avec ${p}`,
    },
    csv: {
      emptyFileWarning: 'Aucune ligne valide trouvée dans le fichier.',
      emptyExcelWarning: 'Le fichier Excel ne contient aucune feuille avec des données.',
      missingRequiredCols: (row, detail) => `Ligne ${row} : colonnes requises manquantes (${detail}).`,
      invalidRowsSummary: (count) =>
        count === 1
          ? "1 ligne sans variant valide dans l'entrée sélectionnée."
          : `${count} lignes sans variants valides dans l'entrée sélectionnée.`,
      detailClinvar: 'ClinVar_ID',
      detailCoord: 'Coordonnée : Chr-Pos-Ref-Alt',
      detailGenomic4: 'Chr, Pos, Ref, Alt',
      detailTranscript3: 'Gène, Transcrit, HGVS.c',
      detailGeneHgvs: 'Gène, HGVS.c',
      defaultExtraPrefix: 'Colonne_Extra',
      defaultPrevVerdictCol: 'Verdict_Precedent',
      samplePathogenic: 'Pathogène',
      sampleLikelyBenign: 'Probablement bénin',
      sampleVus: 'VUS',
    },
  },

  it: {
    app: {
      subtitleLine1:
        'Strumento automatizzato per la riclassificazione delle varianti a singolo nucleotide (SNVs) tramite API ai repository ufficiali e calcolo dei criteri ACMG',
      subtitleLine2: 'EUROMEDLAB 2027',
      languageSwitcherAria: "Lingua dell'interfaccia",
      mainNavAria: 'Navigazione principale',
      navAnnotate: 'Annota lotto',
      navHistory: 'Cronologia',
      navCache: 'Cache',
      exportTooltipLabel: "Informazioni sull'esportazione Excel",
      exportTooltipTitle: 'Cosa include il file Excel (.xlsx) esportato?',
      exportTooltipP1: 'Mantiene tutte le colonne di input (incluse le colonne extra come Verdetto_Precedente) insieme alla nuova annotazione clinica.',
      exportTooltipP2: 'Aggiunge il trascritto RefSeq risolto, il verdetto attuale con codice colore, data di valutazione, livello di revisione, riepilogo VUS, dettaglio conflitti o criteri ACMG.',
      exportTooltipP3: 'Include link cliccabili diretti a ClinVar o Franklin per ogni variante. Con filtri attivi è possibile esportare solo le varianti filtrate.',
      exportExcelBtn: 'Esporta risultati (.xlsx)',
      exportFilteredExcelBtn: 'Esporta risultati filtrati (.xlsx)',
      exportFilteredSuffix: 'Filtrato',
      assemblyLabel: 'Assemblaggio:',
      assemblyTooltipLabel: 'Informazioni su assemblaggio genomico GRCh37 vs GRCh38',
      assemblyTooltipTitle: 'Assemblaggio del genoma di riferimento (GRCh37 vs GRCh38)',
      assemblyTooltipP1: 'Seleziona il genoma di riferimento utilizzato dalla tua pipeline bioinformatica e dalle coordinate VCF (hg19/GRCh37 o hg38/GRCh38).',
      assemblyTooltipP2: 'Determina la risoluzione delle coordinate genomiche, le query dirette Ensembl VEP e i link a Franklin by Genoox.',
      assemblyTooltipP3: "Non influisce sulle query ClinVar HGVS per trascritto RefSeq (NM_) o ClinVar ID, che sono indipendenti dall'assemblaggio.",
      assemblyToggleAria: 'Seleziona assemblaggio del genoma di riferimento',
      recentActivityTitle: 'Attività recente della sessione',
      recentActivitySeeAll: 'Vedi tutta la cronologia',
      unexpectedError: 'Errore imprevisto',
      serverConnectionError: 'Impossibile connettersi al server',
      disclaimerPrefix: 'Avviso di uso tecnico:',
      disclaimerBody:
        'Questa applicazione è uno strumento bioinformatico di supporto tecnico e di ricerca; non è un dispositivo medico diagnostico in vitro certificato (IVDR / marcatura CE) e non sostituisce il giudizio clinico professionale né la validazione diagnostica.',
      githubLinkAria: 'Visualizza il codice sorgente di SNV Re-Class su GitHub',
      githubFooterText: 'Codice sorgente su GitHub',
    },
    results: {
      emptyTitle: 'Risultati del mapping',
      emptyBody:
        'Modifica le celle direttamente nella tabella sopra, importa un file CSV/Excel o aggiungi colonne extra (come Verdetto_Precedente) e clicca su Esegui mapping per confrontare i verdetti attuali di ClinVar e Franklin.',
      kpiBatch: 'Varianti nel lotto',
      kpiPathogenic: 'Patogenica / Prob. pat.',
      kpiConflictingFranklin: 'Conflittuali / Franklin',
      kpiCache: 'Risolte da cache',
      filterBy: 'Filtra per:',
      logicOpAria: (i) => `Operatore logico per condizione ${i}`,
      selectFilterAria: (i) => `Seleziona filtro risultati ${i}`,
      filterNoneAll: (total) => `Nessun filtro (Tutte · ${total})`,
      filterSelectCondition: 'Seleziona condizione...',
      filterMapped: (n) => `Varianti mappate (${n})`,
      filterInProgress: (n) => `Varianti in mapping (${n})`,
      filterClinvar: (n) => `Consultate in ClinVar (${n})`,
      filterFranklin: (n) => `Consultate in Franklin (${n})`,
      filterReclassified: (n) => `Varianti riclassificate (${n})`,
      filterNotReclassified: (n) => `Non riclassificate (${n})`,
      filterPrevClass: 'Classificazione precedente (==)',
      filterCurrentClass: 'Classificazione attuale (==)',
      filterGene: 'Gene (HGNC)',
      filterTranscript: 'Trascritto',
      filterChromosome: 'Cromosoma',
      filterMappingErrors: (n) => `Errori di mapping (${n})`,
      selectPrevClassAria: 'Seleziona classificazione precedente assegnata',
      selectPrevClassPlaceholder: 'Seleziona classe precedente...',
      assignPrevClassesRequired: (col) => `Assegna classi ${col} (richiesto)`,
      selectCurrentClassAria: 'Seleziona classificazione attuale esatta',
      selectCurrentClassPlaceholder: 'Seleziona classificazione...',
      filterGeneAria: 'Filtra per gene (HGNC)',
      filterGenePlaceholder: 'es. BRCA1 o BRCA1, TP53',
      filterTranscriptAria: 'Filtra per trascritto',
      filterTranscriptPlaceholder: 'es. NM_007294.4 o NM_007294',
      selectChromosomeAria: 'Seleziona cromosoma',
      selectChromosomePlaceholder: 'Seleziona cromosoma...',
      removeConditionAria: (i) => `Rimuovi condizione ${i}`,
      removeConditionTitle: 'Rimuovi questa condizione',
      addFilterBtn: 'Aggiungi filtro (AND / OR)',
      editPrevClassesBtn: (col) => `Modifica classi ${col}`,
      clearFiltersBtn: 'Cancella filtri',
      searchPlaceholder: 'Cerca gene, HGVS, colonne...',
      downloadXlsx: 'Esporta risultati (.xlsx)',
      filteredXlsx: 'Esporta risultati filtrati (.xlsx)',
      colVariant: 'Variante (Gene / HGVS)',
      colTranscript: 'Trascritto e versione',
      colCurrentVerdict: 'Verdetto attuale',
      colFranklinCriteria: 'Criteri Franklin',
      colDate: 'Data',
      colStrength: 'Forza / Criteri',
      colCoordsHg19: 'Coord. (hg19)',
      colCoordsHg38: 'Coord. (hg38)',
      colSource: 'Fonte',
      collapseDetails: 'Comprimi dettagli',
      expandDetails: 'Espandi dettagli',
      rowNum: (n) => `Riga ${n}`,
      intronicPos: 'Posizione intronica +/-',
      localCache: 'Cache locale',
      noIntronicMatch: (h) => `Nessuna corrispondenza intronica per ${h}`,
      noProteinMatchShort: (p) => `Nessuna corrispondenza con ${p}`,
      noRefMatch: (h) => `Nessuna corrispondenza nucleotide ref (${h})`,
      nonMatchingTranscripts: 'Trascritti non corrispondenti: ',
      matchesProtein: (p) => `Corrisponde a ${p}`,
      refVerified: 'Nucleotide ref verificato',
      queued: 'In coda',
      queryingNcbi: 'Interrogazione ClinVar (NCBI)...',
      queryStages: {
        cache: 'Verifica cache...',
        ensembl_catalog: 'Interrogazione Ensembl (MANE/trascritti)...',
        ensembl_sequence: 'Interrogazione sequenza Ensembl...',
        ensembl_vep_grch38: 'Interrogazione Ensembl VEP...',
        ensembl_vep_grch37: 'Interrogazione Ensembl VEP...',
        ensembl_vep_batch_grch38: 'Precaricamento batch Ensembl VEP...',
        ensembl_vep_batch_grch37: 'Precaricamento batch Ensembl VEP...',
        ncbi_clinvar: 'Interrogazione ClinVar (NCBI)...',
        ncbi_vcv: 'Download dettagli VCV ClinVar (NCBI)...',
        ncbi_refseq: 'Interrogazione RefSeq (NCBI)...',
        franklin: 'Interrogazione Franklin (ACMG)...',
      },
      queryError: 'Errore di query',
      excessiveTimeoutError: 'Errore per tempo eccessivo (> 10 min)',
      retry: 'Riprova',
      weightingShort: (lbl, b, lb, vus, lp, p) =>
        `Ponderazione: ${lbl} · B: ${b} · LB: ${lb} · VUS: ${vus} · LP: ${lp} · P: ${p} (clic per dettagli)`,
      criteriaPrefix: 'Criteri',
      clickFranklinDetails: 'Clic per dettagli Franklin / VEP',
      deleteRowTitle: (n) => `Elimina riga ${n} dai risultati`,
      proteinVerificationLabel: 'Verifica proteica (HGVS.p): ',
      noProteinMatchLabel: (p) => `Nessuna corrispondenza proteica (${p}): `,
      noTranscriptMatchLabel: 'Nessuna corrispondenza di trascritto: ',
      noTranscriptSelectedMsg: 'non è stato selezionato alcun trascritto o verdetto.',
      maneNoteLabel: 'Nota trascritto MANE: ',
      vusSummaryTitle: 'Riepilogo verdetto VUS',
      conflictingTitle: (n) => `Dettaglio sottomissioni in conflitto (${n})`,
      weightingLabel: 'Ponderazione: ',
      meanLabel: 'media ',
      subColDate: 'Data',
      subColVerdict: 'Verdetto',
      subColSubmitter: 'Laboratorio / Fonte',
      subColCriteria: 'Criteri / Commento',
      franklinTitle: 'Valutazione Franklin / Criteri ACMG (Variante assente da ClinVar)',
      openInFranklin: 'Apri variante in Franklin',
      acmgColCriterion: 'Criterio ACMG',
      acmgColDirection: 'Direzione',
      acmgColStrength: 'Forza',
      acmgColEvidence: 'Evidenza Franklin',
      noMatchingVariant: 'Nessuna variante corrisponde al filtro attuale.',
      modalTitle: (col) => `Assegna classi di ${col}`,
      modalSubtitle: (col) =>
        `Definisci la nomenclatura esatta utilizzata dal tuo centro nella colonna ${col} per filtrare per classe precedente o rilevare varianti riclassificate.`,
      modalCloseAria: 'Chiudi finestra',
      modalInstructions: (col) =>
        `Inserisci il testo esatto presente nella colonna ${col} della tua tabella per ogni categoria (puoi lasciare righe vuote o separare più sinonimi con virgole, es. Patogenica, P, 5).`,
      modalNoticePrefix: 'Avviso:',
      modalNoticeBody: (col) =>
        `qualsiasi valore nella colonna ${col} senza corrispondenza (o cella vuota) verrà classificato automaticamente come «Nessuna classificazione precedente».`,
      modalCancel: 'Annulla',
      modalApply: 'Applica assegnazione',
      prevFields: {
        pathogenic: { label: 'Patogenica =', placeholder: 'es. Patogenica, P, Classe 5' },
        likely_pathogenic: { label: 'Probabilmente patogenica =', placeholder: 'es. Probabilmente patogenica, LP, Classe 4' },
        vus: { label: 'Significato incerto =', placeholder: 'es. VUS, Significato incerto, Classe 3' },
        likely_benign: { label: 'Probabilmente benigna =', placeholder: 'es. Probabilmente benigna, LB, Classe 2' },
        benign: { label: 'Benigna =', placeholder: 'es. Benigna, B, Classe 1' },
        other: { label: 'Altri =', placeholder: 'es. Fattore di rischio, Conflitto, Altro' },
      },
      prevFilterLabels: {
        pathogenic: 'Patogenica',
        likely_pathogenic: 'Probabilmente patogenica',
        vus: 'Significato incerto',
        likely_benign: 'Probabilmente benigna',
        benign: 'Benigna',
        other: 'Altri',
        unclassified: 'Nessuna classificazione precedente',
      },
      currentClassLabels: {
        benign: 'Benigna (B)',
        likely_benign: 'Probabilmente benigna (LB)',
        vus: 'Significato incerto (VUS)',
        likely_pathogenic: 'Probabilmente patogenica (LP)',
        pathogenic: 'Patogenica (P)',
        conflicting: 'Classificazioni contrastanti',
        other: 'Altri (Drug response, Risk factor...)',
      },
    },
    history: {
      title: 'Cronologia',
      subtitle: '',
      searchPlaceholder: 'Cerca nella cronologia...',
      clearHistory: 'Cancella cronologia',
      empty: 'Nessuna query salvata in questo browser. Esegui un lotto nella scheda Annota lotto.',
      emptyFiltered: 'Nessuna voce corrisponde alla tua ricerca.',
      colTime: 'Ora',
      colVariant: 'Gene / HGVS',
      colTranscript: 'Trascritto usato',
      colSource: 'Origine',
      colLatency: 'Latenza',
      colVerdict: 'Verdetto',
      colLink: 'Link',
      viewSource: 'Vedi fonte',
    },
    confirm: {
      cancel: 'Annulla',
      clearTableTitle: 'Sei sicuro di voler svuotare la tabella?',
      clearTableDesc: 'Tutte le righe caricate e i risultati attuali della tabella verranno rimossi.',
      clearTableConfirm: 'Svuota tabella',
      clearCacheTitle: 'Sei sicuro di voler svuotare la cache?',
      clearCacheDesc: 'Tutte le varianti salvate nella cache di sessione verranno eliminate e le query successive interrogheranno di nuovo i repository.',
      clearCacheConfirm: 'Svuota cache',
      stopMappingTitle: 'Sei sicuro di voler interrompere il mapping?',
      stopMappingDesc: 'Le varianti in coda verranno annullate. I risultati già mappati verranno conservati.',
      stopMappingConfirm: 'Interrompi mapping',
    },
    cache: {
      title: 'Cache',
      subtitle: () =>
        'Per la risoluzione locale delle varianti già valutate nella sessione senza interrogare i repository esterni.',
      filterPlaceholder: 'Filtra cache...',
      refresh: 'Aggiorna',
      clearCache: 'Svuota cache',
      loading: 'Caricamento cache locale...',
      statEntries: 'Varianti in cache locale',
      statHits: 'Hit della cache',
      statSavings: 'Tasso di risparmio API',
      statDisk: 'Spazio su disco',
      empty: 'Nessuna voce ancora memorizzata nella cache locale.',
      colVariant: 'Gene / HGVS',
      colTranscript: 'Trascritto',
      colVerdict: 'Verdetto memorizzato',
      colSavedAt: 'Salvato il',
      colAction: 'Azione',
      deleteBtn: 'Elimina',
      advancedTitle: 'Opzioni avanzate',
      advancedSubtitle: 'Esporta tutta la cache in .json datato, unisci uno o più file alla cache esistente (mantenendo tutte le varianti uniche ed eliminando i duplicati) oppure sostituisci la cache attuale.',
      exportJsonBtn: 'Esporta cache (.json)',
      exportingJson: 'Esportazione...',
      importJsonBtn: 'Unisci cache (.json)',
      replaceJsonBtn: 'Sostituisci cache (.json)',
      importingJson: 'Importazione...',
      exportSuccess: (count, filename) => `${count} ${count === 1 ? 'voce esportata' : 'voci esportate'} in ${filename}.`,
      exportError: 'Impossibile esportare la cache locale.',
      importSuccess: (added, duplicates, skipped, totalEntries) => {
        const parts = [`Unito alla cache esistente: +${added} ${added === 1 ? 'variante unica aggiunta' : 'varianti uniche aggiunte'} (${totalEntries} totali)`];
        if (duplicates > 0) parts.push(`${duplicates} ${duplicates === 1 ? 'duplicato ignorato' : 'duplicati ignorati'}`);
        if (skipped > 0) parts.push(`${skipped} non valide`);
        return `${parts.join(' · ')}.`;
      },
      replaceSuccess: (added, skipped) => {
        const parts = [`Cache sostituita con ${added} ${added === 1 ? 'variante unica' : 'varianti uniche'}`];
        if (skipped > 0) parts.push(`${skipped} ignorate`);
        return `${parts.join(' · ')}.`;
      },
      replaceConfirmTitle: 'Sei sicuro di voler sostituire la cache attuale?',
      replaceConfirmDesc: 'Tutte le voci esistenti nella cache verranno sovrascritte dal file .json caricato. Usa «Unisci cache (.json)» per mantenere le varianti già presenti.',
      replaceConfirmBtn: 'Sostituisci cache',
      importInvalidJson: 'File non valido: carica un file .json di cache SNV Re-Class valido.',
      importError: 'Impossibile importare il file di cache caricato.',
    },
    excel: {
      sheetName: 'Riclassificazione',
      colRow: 'Riga',
      colGene: 'Gene',
      colHgvsInput: 'HGVS_c_Input',
      colTranscriptResolved: 'Trascritto_Risolto',
      colTranscriptOrigin: 'Origine_Trascritto',
      colCurrentVerdict: 'Verdetto_Attuale',
      colFranklinCriteria: 'Criteri_Franklin',
      colVerdictDate: 'Data_Verdetto',
      colReviewStrength: 'Forza_Revisione_Criteri',
      colCoordsHg19: 'Coord_Genomiche_hg19',
      colCoordsHg38: 'Coord_Genomiche_hg38',
      colOfficialSource: 'Fonte_Ufficiale',
      invalidSheetName: 'Righe_Non_Valide',
      invalidFilenamePrefix: 'ClinVar_Righe_Non_Valide',
      colDetailSummary: 'Riepilogo_Conflitto_ACMG',
      colDirectLink: 'Link_Diretto',
      colQueryOrigin: 'Origine_Query',
      originCache: 'Cache locale (24h)',
      originLive: 'Query live',
      noMatchPrefix: 'Nessuna corrispondenza',
      nonMatchingTranscriptsPrefix: 'Trascritti non corrispondenti: ',
      proteinCheckPrefix: 'Verifica proteica: ',
      maneNotePrefix: 'Nota MANE: ',
      conflictWeightPrefix: 'Ponderazione conflitto: ',
      meanLabel: 'media ',
      errorFallback: 'Errore di query',
      notAvailable: 'Non disponibile',
      noDetail: 'Nessun dettaglio aggiuntivo',
      noLink: 'Nessun link',
      noMatchForProtein: (p) => `Nessuna corrispondenza con ${p}`,
    },
    csv: {
      emptyFileWarning: 'Nessuna riga valida trovata nel file.',
      emptyExcelWarning: 'Il file Excel non contiene fogli con dati.',
      missingRequiredCols: (row, detail) => `Riga ${row}: colonne obbligatorie mancanti (${detail}).`,
      invalidRowsSummary: (count) =>
        count === 1
          ? "1 riga senza variante valida nell'input selezionato."
          : `${count} righe senza varianti valide nell'input selezionato.`,
      detailClinvar: 'ClinVar_ID',
      detailCoord: 'Coordinata: Chr-Pos-Ref-Alt',
      detailGenomic4: 'Chr, Pos, Ref, Alt',
      detailTranscript3: 'Gene, Trascritto, HGVS.c',
      detailGeneHgvs: 'Gene, HGVS.c',
      defaultExtraPrefix: 'Colonna_Extra',
      defaultPrevVerdictCol: 'Verdetto_Precedente',
      samplePathogenic: 'Patogenica',
      sampleLikelyBenign: 'Probabilmente benigna',
      sampleVus: 'VUS',
    },
  },

  es: {
    app: {
      subtitleLine1:
        'Consultor automatizado para la reclasificación de variantes de nucleótido único (SNVs) mediante API a repositorios oficiales y cálculo de criterios ACMG',
      subtitleLine2: 'EUROMEDLAB 2027',
      languageSwitcherAria: 'Idioma de la interfaz',
      mainNavAria: 'Navegación principal',
      navAnnotate: 'Anotar lote',
      navHistory: 'Historial',
      navCache: 'Caché',
      exportTooltipLabel: 'Información sobre la exportación a Excel',
      exportTooltipTitle: '¿Qué incluye el Excel (.xlsx) exportado?',
      exportTooltipP1: 'Conserva todas las columnas de entrada (incluidas las columnas extra como Veredicto_Previo) junto con la nueva anotación clínica.',
      exportTooltipP2: 'Añade el tránscrito RefSeq resuelto, veredicto actual con código de color, fecha de evaluación, fuerza de revisión, resumen VUS, desglose de conflictos o criterios ACMG.',
      exportTooltipP3: 'Incluye enlaces directos clicables a ClinVar o Franklin para cada variante. Si aplicas filtros, también podrás descargar solo las variantes filtradas.',
      exportExcelBtn: 'Exportar resultados (.xlsx)',
      exportFilteredExcelBtn: 'Exportar resultados con filtro (.xlsx)',
      exportFilteredSuffix: 'Filtrado',
      assemblyLabel: 'Ensamblado:',
      assemblyTooltipLabel: 'Información sobre ensamblado genómico GRCh37 vs GRCh38',
      assemblyTooltipTitle: 'Ensamblado del genoma de referencia (GRCh37 vs GRCh38)',
      assemblyTooltipP1: 'Selecciona el genoma de referencia empleado por tu pipeline bioinformático y coordenadas VCF (hg19/GRCh37 o hg38/GRCh38).',
      assemblyTooltipP2: 'Determina la resolución de coordenadas genómicas, las consultas directas a Ensembl VEP y los enlaces a Franklin by Genoox.',
      assemblyTooltipP3: 'No afecta a las búsquedas en ClinVar por HGVS con tránscrito RefSeq (NM_) ni por ClinVar ID, que son independientes del ensamblado.',
      assemblyToggleAria: 'Seleccionar ensamblado del genoma de referencia',
      recentActivityTitle: 'Actividad reciente de la sesión',
      recentActivitySeeAll: 'Ver historial completo',
      unexpectedError: 'Error inesperado',
      serverConnectionError: 'No se pudo conectar con el servidor',
      disclaimerPrefix: 'Aviso de uso técnico:',
      disclaimerBody:
        'Esta aplicación es una herramienta bioinformática de apoyo técnico y de investigación; no constituye un producto sanitario para diagnóstico in vitro certificado (IVDR / marcado CE) ni sustituye el criterio clínico profesional ni la validación diagnóstica.',
      githubLinkAria: 'Ver código fuente de SNV Re-Class en GitHub',
      githubFooterText: 'Código fuente en GitHub',
    },
    results: {
      emptyTitle: 'Resultados del mapeo',
      emptyBody:
        'Edita las celdas directamente en la tabla superior, importa un CSV/Excel o añade columnas extra (como Veredicto_Previo) y pulsa Ejecutar mapeo para comparar los veredictos actuales de ClinVar y Franklin.',
      kpiBatch: 'Variantes en lote',
      kpiPathogenic: 'Patogénicas / Prob. pat.',
      kpiConflictingFranklin: 'Conflictivas / Franklin',
      kpiCache: 'Resueltas desde caché',
      filterBy: 'Filtrar por:',
      logicOpAria: (i) => `Operador lógico para la condición ${i}`,
      selectFilterAria: (i) => `Seleccionar filtro de resultados ${i}`,
      filterNoneAll: (total) => `Sin filtro (Todas · ${total})`,
      filterSelectCondition: 'Seleccionar condición...',
      filterMapped: (n) => `Variantes mapeadas (${n})`,
      filterInProgress: (n) => `Variantes en mapeo (${n})`,
      filterClinvar: (n) => `Consultadas en ClinVar (${n})`,
      filterFranklin: (n) => `Consultadas en Franklin (${n})`,
      filterReclassified: (n) => `Variantes reclasificadas (${n})`,
      filterNotReclassified: (n) => `Variantes sin reclasificar (${n})`,
      filterPrevClass: 'Clasificación previa (==)',
      filterCurrentClass: 'Clasificación actual (==)',
      filterGene: 'Gen (HGNC)',
      filterTranscript: 'Tránscrito',
      filterChromosome: 'Cromosoma',
      filterMappingErrors: (n) => `Errores en mapeo (${n})`,
      selectPrevClassAria: 'Seleccionar clasificación previa asignada',
      selectPrevClassPlaceholder: 'Seleccionar clase previa...',
      assignPrevClassesRequired: (col) => `Asignar clases ${col} (requerido)`,
      selectCurrentClassAria: 'Seleccionar clasificación actual exacta',
      selectCurrentClassPlaceholder: 'Seleccionar clasificación...',
      filterGeneAria: 'Filtrar por gen (HGNC)',
      filterGenePlaceholder: 'ej. BRCA1 o BRCA1, TP53',
      filterTranscriptAria: 'Filtrar por tránscrito',
      filterTranscriptPlaceholder: 'ej. NM_007294.4 o NM_007294',
      selectChromosomeAria: 'Seleccionar cromosoma',
      selectChromosomePlaceholder: 'Seleccionar cromosoma...',
      removeConditionAria: (i) => `Eliminar condición ${i}`,
      removeConditionTitle: 'Eliminar esta condición',
      addFilterBtn: 'Añadir filtro (AND / OR)',
      editPrevClassesBtn: (col) => `Editar clases ${col}`,
      clearFiltersBtn: 'Limpiar filtros',
      searchPlaceholder: 'Buscar gen, HGVS, columnas...',
      downloadXlsx: 'Exportar resultados (.xlsx)',
      filteredXlsx: 'Exportar resultados con filtro (.xlsx)',
      colVariant: 'Variante (Gen / HGVS)',
      colTranscript: 'Tránscrito y versión',
      colCurrentVerdict: 'Veredicto actual',
      colFranklinCriteria: 'Criterios Franklin',
      colDate: 'Fecha',
      colStrength: 'Fuerza / Criterios',
      colCoordsHg19: 'Coord. (hg19)',
      colCoordsHg38: 'Coord. (hg38)',
      colSource: 'Fuente',
      collapseDetails: 'Contraer detalle',
      expandDetails: 'Expandir detalle',
      rowNum: (n) => `Fila ${n}`,
      intronicPos: 'Posición intrónica +/-',
      localCache: 'Caché local',
      noIntronicMatch: (h) => `Sin coincidencia intrónica para ${h}`,
      noProteinMatchShort: (p) => `Sin coincidencia con ${p}`,
      noRefMatch: (h) => `Sin coincidencia de nucleótido ref (${h})`,
      nonMatchingTranscripts: 'Tránscritos no coincidentes: ',
      matchesProtein: (p) => `Coincide con ${p}`,
      refVerified: 'Nucleótido ref verificado',
      queued: 'En cola',
      queryingNcbi: 'Consultando ClinVar (NCBI)...',
      queryStages: {
        cache: 'Comprobando caché...',
        ensembl_catalog: 'Consultando Ensembl (MANE/tránscritos)...',
        ensembl_sequence: 'Consultando secuencia en Ensembl...',
        ensembl_vep_grch38: 'Consultando Ensembl VEP...',
        ensembl_vep_grch37: 'Consultando Ensembl VEP...',
        ensembl_vep_batch_grch38: 'Precargando lote en Ensembl VEP...',
        ensembl_vep_batch_grch37: 'Precargando lote en Ensembl VEP...',
        ncbi_clinvar: 'Consultando ClinVar (NCBI)...',
        ncbi_vcv: 'Descargando detalle VCV (ClinVar)...',
        ncbi_refseq: 'Consultando RefSeq (NCBI)...',
        franklin: 'Consultando Franklin (ACMG)...',
      },
      queryError: 'Error de consulta',
      excessiveTimeoutError: 'Error por tiempo excesivo (> 10 min)',
      retry: 'Reintentar',
      weightingShort: (lbl, b, lb, vus, lp, p) =>
        `Ponderación: ${lbl} · B: ${b} · LB: ${lb} · VUS: ${vus} · LP: ${lp} · P: ${p} (clic para detalle)`,
      criteriaPrefix: 'Criterios',
      clickFranklinDetails: 'Clic para detalle Franklin / VEP',
      deleteRowTitle: (n) => `Eliminar fila ${n} de los resultados`,
      proteinVerificationLabel: 'Verificación proteica (HGVS.p): ',
      noProteinMatchLabel: (p) => `Sin coincidencia proteica (${p}): `,
      noTranscriptMatchLabel: 'Sin coincidencia de tránscrito: ',
      noTranscriptSelectedMsg: 'no se ha seleccionado ningún tránscrito ni veredicto.',
      maneNoteLabel: 'Nota de tránscrito MANE: ',
      vusSummaryTitle: 'Resumen del veredicto VUS',
      conflictingTitle: (n) => `Desglose de submissions origen del conflicto (${n})`,
      weightingLabel: 'Ponderación: ',
      meanLabel: 'media ',
      subColDate: 'Fecha',
      subColVerdict: 'Veredicto',
      subColSubmitter: 'Origen / Laboratorio remitente',
      subColCriteria: 'Criterios / Comentario',
      franklinTitle: 'Evaluación Franklin / Criterios ACMG (Variante no presente en ClinVar)',
      openInFranklin: 'Abrir variante en Franklin',
      acmgColCriterion: 'Criterio ACMG',
      acmgColDirection: 'Dirección',
      acmgColStrength: 'Fuerza',
      acmgColEvidence: 'Evidencia de Franklin',
      noMatchingVariant: 'Ninguna variante coincide con el filtro actual.',
      modalTitle: (col) => `Asignación de clases de ${col}`,
      modalSubtitle: (col) =>
        `Es necesario establecer la nomenclatura exacta que utiliza tu centro en la columna ${col} para filtrar por clase previa o detectar variantes reclasificadas.`,
      modalCloseAria: 'Cerrar ventana',
      modalInstructions: (col) =>
        `Indica el texto exacto que aparece en la columna ${col} de tu tabla para cada categoría (puedes dejar líneas vacías o separar varios sinónimos con comas, ej. Patogénica, P, 5).`,
      modalNoticePrefix: 'Aviso:',
      modalNoticeBody: (col) =>
        `todo valor de la columna ${col} con el que no haya coincidencia (o las celdas vacías) será clasificado automáticamente como «Sin clasificación previa».`,
      modalCancel: 'Cancelar',
      modalApply: 'Aplicar asignación',
      prevFields: {
        pathogenic: { label: 'Patogénica =', placeholder: 'Ej. Patogénica, P, Clase 5' },
        likely_pathogenic: { label: 'Probablemente patogénica =', placeholder: 'Ej. Probablemente patogénica, LP, Clase 4' },
        vus: { label: 'Significado incierto =', placeholder: 'Ej. VUS, Significado incierto, Clase 3' },
        likely_benign: { label: 'Probablemente benigna =', placeholder: 'Ej. Probablemente benigna, LB, Clase 2' },
        benign: { label: 'Benigna =', placeholder: 'Ej. Benigna, B, Clase 1' },
        other: { label: 'Otros =', placeholder: 'Ej. Factor de riesgo, Conflicto, Sin criterio, Otros' },
      },
      prevFilterLabels: {
        pathogenic: 'Patogénica',
        likely_pathogenic: 'Probablemente patogénica',
        vus: 'Significado incierto',
        likely_benign: 'Probablemente benigna',
        benign: 'Benigna',
        other: 'Otros',
        unclassified: 'Sin clasificación previa',
      },
      currentClassLabels: {
        benign: 'Benigna (B)',
        likely_benign: 'Probablemente benigna (LB)',
        vus: 'Significado incierto (VUS)',
        likely_pathogenic: 'Probablemente patogénica (LP)',
        pathogenic: 'Patogénica (P)',
        conflicting: 'Interpretación conflictiva',
        other: 'Otros (Drug response, Risk factor...)',
      },
    },
    history: {
      title: 'Historial',
      subtitle: '',
      searchPlaceholder: 'Buscar en historial...',
      clearHistory: 'Limpiar historial',
      empty: 'Todavía no hay consultas guardadas en este navegador. Ejecuta un lote en la pestaña Anotar lote.',
      emptyFiltered: 'No hay entradas que coincidan con tu búsqueda.',
      colTime: 'Hora',
      colVariant: 'Gen / HGVS',
      colTranscript: 'Tránscrito usado',
      colSource: 'Origen',
      colLatency: 'Latencia',
      colVerdict: 'Veredicto',
      colLink: 'Enlace',
      viewSource: 'Ver fuente',
    },
    confirm: {
      cancel: 'Cancelar',
      clearTableTitle: '¿Estás seguro de que quieres vaciar la tabla?',
      clearTableDesc: 'Se eliminarán todas las filas cargadas y los resultados actuales de la tabla.',
      clearTableConfirm: 'Vaciar tabla',
      clearCacheTitle: '¿Estás seguro de que quieres vaciar el caché?',
      clearCacheDesc: 'Se eliminarán todas las variantes almacenadas en tu sesión y las próximas consultas volverán a consultar los repositorios oficiales.',
      clearCacheConfirm: 'Vaciar caché',
      stopMappingTitle: '¿Estás seguro de que quieres detener el mapeo?',
      stopMappingDesc: 'Se cancelarán las variantes pendientes en cola. Los resultados ya mapeados se conservarán.',
      stopMappingConfirm: 'Detener mapeo',
    },
    cache: {
      title: 'Caché',
      subtitle: () =>
        'Para la resolución local de variantes ya evaluadas en la sesión sin consulta a los repositorios.',
      filterPlaceholder: 'Filtrar caché...',
      refresh: 'Actualizar',
      clearCache: 'Vaciar caché',
      loading: 'Cargando caché local...',
      statEntries: 'Variantes en caché local',
      statHits: 'Aciertos de caché',
      statSavings: 'Tasa de ahorro API',
      statDisk: 'Tamaño en disco',
      empty: 'No hay entradas almacenadas en la caché local todavía.',
      colVariant: 'Gen / HGVS',
      colTranscript: 'Tránscrito',
      colVerdict: 'Veredicto almacenado',
      colSavedAt: 'Guardado',
      colAction: 'Acción',
      deleteBtn: 'Eliminar',
      advancedTitle: 'Opciones avanzadas',
      advancedSubtitle: 'Descarga todo el caché en .json con fecha, combina uno o varios archivos sobre el caché existente (manteniendo todas las variantes únicas y eliminando duplicados) o reemplaza el caché actual.',
      exportJsonBtn: 'Descargar caché (.json)',
      exportingJson: 'Descargando...',
      importJsonBtn: 'Combinar caché (.json)',
      replaceJsonBtn: 'Reemplazar caché (.json)',
      importingJson: 'Importando...',
      exportSuccess: (count, filename) => `Se descargaron ${count} ${count === 1 ? 'entrada' : 'entradas'} del caché en ${filename}.`,
      exportError: 'No se pudo descargar el archivo del caché.',
      importSuccess: (added, duplicates, skipped, totalEntries) => {
        const parts = [`Combinado con el caché actual: +${added} ${added === 1 ? 'variante única añadida' : 'variantes únicas añadidas'} (${totalEntries} en total)`];
        if (duplicates > 0) parts.push(`${duplicates} ${duplicates === 1 ? 'duplicada omitida' : 'duplicadas omitidas'}`);
        if (skipped > 0) parts.push(`${skipped} no válidas`);
        return `${parts.join(' · ')}.`;
      },
      replaceSuccess: (added, skipped) => {
        const parts = [`Caché reemplazado con ${added} ${added === 1 ? 'variante única' : 'variantes únicas'}`];
        if (skipped > 0) parts.push(`${skipped} omitidas`);
        return `${parts.join(' · ')}.`;
      },
      replaceConfirmTitle: '¿Estás seguro de que quieres reemplazar el caché actual?',
      replaceConfirmDesc: 'Se eliminarán las entradas actuales y se sustituirán por las del archivo .json seleccionado. Si quieres conservar las variantes que ya tienes, usa «Combinar caché (.json)».',
      replaceConfirmBtn: 'Reemplazar caché',
      importInvalidJson: 'Archivo no válido: selecciona un archivo .json de caché válido de SNV Re-Class.',
      importError: 'No se pudo importar el archivo de caché.',
    },
    excel: {
      sheetName: 'Reclasificación',
      colRow: 'Fila',
      colGene: 'Gen',
      colHgvsInput: 'HGVS_c_Entrada',
      colTranscriptResolved: 'Tránscrito_Resuelto',
      colTranscriptOrigin: 'Origen_Tránscrito',
      colCurrentVerdict: 'Veredicto_Actual',
      colFranklinCriteria: 'Criterios_Franklin',
      colVerdictDate: 'Fecha_Veredicto',
      colReviewStrength: 'Fuerza_Revisión_Criterios',
      colCoordsHg19: 'Coordenadas_Genómicas_hg19',
      colCoordsHg38: 'Coordenadas_Genómicas_hg38',
      colOfficialSource: 'Fuente_Oficial',
      invalidSheetName: 'Filas_No_Válidas',
      invalidFilenamePrefix: 'ClinVar_Filas_No_Validas',
      colDetailSummary: 'Resumen_Conflicto_Detalle_ACMG',
      colDirectLink: 'Enlace_Directo',
      colQueryOrigin: 'Origen_Consulta',
      originCache: 'Caché local (24h)',
      originLive: 'Consulta directa',
      noMatchPrefix: 'Sin coincidencia',
      nonMatchingTranscriptsPrefix: 'Tránscritos no coincidentes: ',
      proteinCheckPrefix: 'Verificación proteica: ',
      maneNotePrefix: 'Nota MANE: ',
      conflictWeightPrefix: 'Ponderación conflicto: ',
      meanLabel: 'media ',
      errorFallback: 'Error de consulta',
      notAvailable: 'No disponible',
      noDetail: 'Sin detalle adicional',
      noLink: 'Sin enlace',
      noMatchForProtein: (p) => `Sin coincidencia con ${p}`,
    },
    csv: {
      emptyFileWarning: 'No se encontraron filas válidas en el archivo.',
      emptyExcelWarning: 'El archivo Excel no contiene hojas con datos.',
      missingRequiredCols: (row, detail) => `Fila ${row}: faltan columnas requeridas (${detail}).`,
      invalidRowsSummary: (count) =>
        count === 1
          ? '1 fila sin variantes válidas en el input seleccionado.'
          : `${count} filas sin variantes válidas en el input seleccionado.`,
      detailClinvar: 'ClinVar_ID',
      detailCoord: 'Coordenada: Cr-Pos-Ref-Alt',
      detailGenomic4: 'Cr, Pos, Ref, Alt',
      detailTranscript3: 'Gen, Tránscrito, HGVS.c',
      detailGeneHgvs: 'Gen, HGVS.c',
      defaultExtraPrefix: 'Columna_Extra',
      defaultPrevVerdictCol: 'Veredicto_Previo',
      samplePathogenic: 'Patogénica',
      sampleLikelyBenign: 'Probablemente benigna',
      sampleVus: 'VUS',
    },
  },

  pt: {
    app: {
      subtitleLine1:
        'Ferramenta automatizada para a reclassificação de variantes de nucleótido único (SNVs) via API a repositórios oficiais e cálculo de critérios ACMG',
      subtitleLine2: 'EUROMEDLAB 2027',
      languageSwitcherAria: 'Idioma da interface',
      mainNavAria: 'Navegação principal',
      navAnnotate: 'Anotar lote',
      navHistory: 'Histórico',
      navCache: 'Cache',
      exportTooltipLabel: 'Informações sobre a exportação Excel',
      exportTooltipTitle: 'O que inclui o ficheiro Excel (.xlsx) exportado?',
      exportTooltipP1: 'Preserva todas as colunas de entrada (incluindo colunas extra como Veredito_Anterior) juntamente com a nova anotação clínica.',
      exportTooltipP2: 'Adiciona o transcrito RefSeq resolvido, o veredito atual com código de cor, data de avaliação, nível de revisão, resumo VUS, detalhe de conflitos ou critérios ACMG.',
      exportTooltipP3: 'Inclui ligações clicáveis diretas para ClinVar ou Franklin para cada variante. Com filtros ativos, também pode exportar apenas as variantes filtradas.',
      exportExcelBtn: 'Exportar resultados (.xlsx)',
      exportFilteredExcelBtn: 'Exportar resultados filtrados (.xlsx)',
      exportFilteredSuffix: 'Filtrado',
      assemblyLabel: 'Montagem:',
      assemblyTooltipLabel: 'Informações sobre a montagem genómica GRCh37 vs GRCh38',
      assemblyTooltipTitle: 'Montagem do genoma de referência (GRCh37 vs GRCh38)',
      assemblyTooltipP1: 'Selecione o genoma de referência utilizado pelo seu pipeline bioinformático e coordenadas VCF (hg19/GRCh37 ou hg38/GRCh38).',
      assemblyTooltipP2: 'Determina a resolução de coordenadas genómicas, consultas diretas no Ensembl VEP e ligações para Franklin by Genoox.',
      assemblyTooltipP3: 'Não afeta pesquisas ClinVar HGVS por transcrito RefSeq (NM_) nem por ClinVar ID, que são independentes da montagem.',
      assemblyToggleAria: 'Selecionar montagem do genoma de referência',
      recentActivityTitle: 'Atividade recente da sessão',
      recentActivitySeeAll: 'Ver histórico completo',
      unexpectedError: 'Erro inesperado',
      serverConnectionError: 'Não foi possível ligar ao servidor',
      disclaimerPrefix: 'Aviso de utilização técnica:',
      disclaimerBody:
        'Esta aplicação é uma ferramenta bioinformática de apoio técnico e investigação; não é um dispositivo médico de diagnóstico in vitro certificado (IVDR / marcação CE) e não substitui o julgamento clínico profissional nem a validação diagnóstica.',
      githubLinkAria: 'Ver código-fonte do SNV Re-Class no GitHub',
      githubFooterText: 'Código-fonte no GitHub',
    },
    results: {
      emptyTitle: 'Resultados do mapeamento',
      emptyBody:
        'Edite as células diretamente na tabela acima, importe um ficheiro CSV/Excel ou adicione colunas extra (como Veredito_Anterior) e clique em Executar mapeamento para comparar as classificações atuais do ClinVar e Franklin.',
      kpiBatch: 'Variantes no lote',
      kpiPathogenic: 'Patogénicas / Prov. pat.',
      kpiConflictingFranklin: 'Conflituosas / Franklin',
      kpiCache: 'Resolvidas da cache',
      filterBy: 'Filtrar por:',
      logicOpAria: (i) => `Operador lógico para a condição ${i}`,
      selectFilterAria: (i) => `Selecionar filtro de resultados ${i}`,
      filterNoneAll: (total) => `Sem filtro (Todas · ${total})`,
      filterSelectCondition: 'Selecionar condição...',
      filterMapped: (n) => `Variantes mapeadas (${n})`,
      filterInProgress: (n) => `Variantes em mapeamento (${n})`,
      filterClinvar: (n) => `Consultadas no ClinVar (${n})`,
      filterFranklin: (n) => `Consultadas no Franklin (${n})`,
      filterReclassified: (n) => `Variantes reclassificadas (${n})`,
      filterNotReclassified: (n) => `Não reclassificadas (${n})`,
      filterPrevClass: 'Classificação anterior (==)',
      filterCurrentClass: 'Classificação atual (==)',
      filterGene: 'Gene (HGNC)',
      filterTranscript: 'Transcrito',
      filterChromosome: 'Cromossoma',
      filterMappingErrors: (n) => `Erros de mapeamento (${n})`,
      selectPrevClassAria: 'Selecionar classificação anterior atribuída',
      selectPrevClassPlaceholder: 'Selecionar classe anterior...',
      assignPrevClassesRequired: (col) => `Atribuir classes ${col} (obrigatório)`,
      selectCurrentClassAria: 'Selecionar classificação atual exata',
      selectCurrentClassPlaceholder: 'Selecionar classificação...',
      filterGeneAria: 'Filtrar por gene (HGNC)',
      filterGenePlaceholder: 'ex. BRCA1 ou BRCA1, TP53',
      filterTranscriptAria: 'Filtrar por transcrito',
      filterTranscriptPlaceholder: 'ex. NM_007294.4 ou NM_007294',
      selectChromosomeAria: 'Selecionar cromossoma',
      selectChromosomePlaceholder: 'Selecionar cromossoma...',
      removeConditionAria: (i) => `Remover condição ${i}`,
      removeConditionTitle: 'Remover esta condição',
      addFilterBtn: 'Adicionar filtro (AND / OR)',
      editPrevClassesBtn: (col) => `Editar classes ${col}`,
      clearFiltersBtn: 'Limpar filtros',
      searchPlaceholder: 'Pesquisar gene, HGVS, colunas...',
      downloadXlsx: 'Exportar resultados (.xlsx)',
      filteredXlsx: 'Exportar resultados filtrados (.xlsx)',
      colVariant: 'Variante (Gene / HGVS)',
      colTranscript: 'Transcrito e versão',
      colCurrentVerdict: 'Veredito atual',
      colFranklinCriteria: 'Critérios Franklin',
      colDate: 'Data',
      colStrength: 'Força / Critérios',
      colCoordsHg19: 'Coord. (hg19)',
      colCoordsHg38: 'Coord. (hg38)',
      colSource: 'Fonte',
      collapseDetails: 'Recolher detalhes',
      expandDetails: 'Expandir detalhes',
      rowNum: (n) => `Linha ${n}`,
      intronicPos: 'Posição intrónica +/-',
      localCache: 'Cache local',
      noIntronicMatch: (h) => `Sem correspondência intrónica para ${h}`,
      noProteinMatchShort: (p) => `Sem correspondência com ${p}`,
      noRefMatch: (h) => `Sem correspondência de nucleótido ref (${h})`,
      nonMatchingTranscripts: 'Transcritos não coincidentes: ',
      matchesProtein: (p) => `Coincide com ${p}`,
      refVerified: 'Nucleótido ref verificado',
      queued: 'Em fila',
      queryingNcbi: 'A consultar ClinVar (NCBI)...',
      queryStages: {
        cache: 'A verificar cache...',
        ensembl_catalog: 'A consultar Ensembl (MANE/transcritos)...',
        ensembl_sequence: 'A consultar sequência no Ensembl...',
        ensembl_vep_grch38: 'A consultar Ensembl VEP...',
        ensembl_vep_grch37: 'A consultar Ensembl VEP...',
        ensembl_vep_batch_grch38: 'A pré-carregar lote no Ensembl VEP...',
        ensembl_vep_batch_grch37: 'A pré-carregar lote no Ensembl VEP...',
        ncbi_clinvar: 'A consultar ClinVar (NCBI)...',
        ncbi_vcv: 'A transferir detalhe VCV (ClinVar)...',
        ncbi_refseq: 'A consultar RefSeq (NCBI)...',
        franklin: 'A consultar Franklin (ACMG)...',
      },
      queryError: 'Erro de consulta',
      excessiveTimeoutError: 'Erro por tempo excessivo (> 10 min)',
      retry: 'Tentar novamente',
      weightingShort: (lbl, b, lb, vus, lp, p) =>
        `Ponderação: ${lbl} · B: ${b} · LB: ${lb} · VUS: ${vus} · LP: ${lp} · P: ${p} (clique para detalhes)`,
      criteriaPrefix: 'Critérios',
      clickFranklinDetails: 'Clique para detalhes Franklin / VEP',
      deleteRowTitle: (n) => `Eliminar linha ${n} dos resultados`,
      proteinVerificationLabel: 'Verificação proteica (HGVS.p): ',
      noProteinMatchLabel: (p) => `Sem correspondência proteica (${p}): `,
      noTranscriptMatchLabel: 'Sem correspondência de transcrito: ',
      noTranscriptSelectedMsg: 'não foi selecionado nenhum transcrito nem veredito.',
      maneNoteLabel: 'Nota de transcrito MANE: ',
      vusSummaryTitle: 'Resumo do veredito VUS',
      conflictingTitle: (n) => `Detalhe das submissões em conflito (${n})`,
      weightingLabel: 'Ponderação: ',
      meanLabel: 'média ',
      subColDate: 'Data',
      subColVerdict: 'Veredito',
      subColSubmitter: 'Laboratório / Submissor',
      subColCriteria: 'Critérios / Comentário',
      franklinTitle: 'Avaliação Franklin / Critérios ACMG (Variante ausente do ClinVar)',
      openInFranklin: 'Abrir variante no Franklin',
      acmgColCriterion: 'Critério ACMG',
      acmgColDirection: 'Direção',
      acmgColStrength: 'Força',
      acmgColEvidence: 'Evidência Franklin',
      noMatchingVariant: 'Nenhuma variante corresponde ao filtro atual.',
      modalTitle: (col) => `Atribuir classes de ${col}`,
      modalSubtitle: (col) =>
        `Defina a nomenclatura exata utilizada pelo seu centro na coluna ${col} para filtrar por classe anterior ou detetar variantes reclassificadas.`,
      modalCloseAria: 'Fechar janela',
      modalInstructions: (col) =>
        `Indique o texto exato usado na coluna ${col} da sua tabela para cada categoria (pode deixar linhas vazias ou separar sinónimos por vírgulas, ex. Patogénica, P, 5).`,
      modalNoticePrefix: 'Aviso:',
      modalNoticeBody: (col) =>
        `qualquer valor na coluna ${col} sem correspondência (ou células vazias) será classificado automaticamente como «Sem classificação anterior».`,
      modalCancel: 'Cancelar',
      modalApply: 'Aplicar mapeamento',
      prevFields: {
        pathogenic: { label: 'Patogénica =', placeholder: 'ex. Patogénica, P, Classe 5' },
        likely_pathogenic: { label: 'Provavelmente patogénica =', placeholder: 'ex. Provavelmente patogénica, LP, Classe 4' },
        vus: { label: 'Significado incerto =', placeholder: 'ex. VUS, Significado incerto, Classe 3' },
        likely_benign: { label: 'Provavelmente benigna =', placeholder: 'ex. Provavelmente benigna, LB, Classe 2' },
        benign: { label: 'Benigna =', placeholder: 'ex. Benigna, B, Classe 1' },
        other: { label: 'Outros =', placeholder: 'ex. Fator de risco, Conflito, Outros' },
      },
      prevFilterLabels: {
        pathogenic: 'Patogénica',
        likely_pathogenic: 'Provavelmente patogénica',
        vus: 'Significado incerto',
        likely_benign: 'Provavelmente benigna',
        benign: 'Benigna',
        other: 'Outros',
        unclassified: 'Sem classificação anterior',
      },
      currentClassLabels: {
        benign: 'Benigna (B)',
        likely_benign: 'Provavelmente benigna (LB)',
        vus: 'Significado incerto (VUS)',
        likely_pathogenic: 'Provavelmente patogénica (LP)',
        pathogenic: 'Patogénica (P)',
        conflicting: 'Classificações conflituosas',
        other: 'Outros (Drug response, Risk factor...)',
      },
    },
    history: {
      title: 'Histórico',
      subtitle: '',
      searchPlaceholder: 'Pesquisar no histórico...',
      clearHistory: 'Limpar histórico',
      empty: 'Ainda não existem consultas guardadas neste navegador. Execute um lote no separador Anotar lote.',
      emptyFiltered: 'Nenhuma entrada corresponde à sua pesquisa.',
      colTime: 'Hora',
      colVariant: 'Gene / HGVS',
      colTranscript: 'Transcrito utilizado',
      colSource: 'Origem',
      colLatency: 'Latência',
      colVerdict: 'Veredito',
      colLink: 'Ligação',
      viewSource: 'Ver fonte',
    },
    confirm: {
      cancel: 'Cancelar',
      clearTableTitle: 'Tem a certeza de que pretende limpar a tabela?',
      clearTableDesc: 'Todas as linhas carregadas e os resultados atuais da tabela serão removidos.',
      clearTableConfirm: 'Limpar tabela',
      clearCacheTitle: 'Tem a certeza de que pretende esvaziar a cache?',
      clearCacheDesc: 'Todas as variantes guardadas na cache da sessão serão eliminadas e as próximas execuções voltarão a consultar os repositórios.',
      clearCacheConfirm: 'Esvaziar cache',
      stopMappingTitle: 'Tem a certeza de que pretende parar o mapeamento?',
      stopMappingDesc: 'As variantes pendentes na fila serão canceladas. Os resultados já mapeados serão mantidos.',
      stopMappingConfirm: 'Parar mapeamento',
    },
    cache: {
      title: 'Cache',
      subtitle: () =>
        'Para a resolução local de variantes já avaliadas na sessão sem consulta aos repositórios.',
      filterPlaceholder: 'Filtrar cache...',
      refresh: 'Atualizar',
      clearCache: 'Esvaziar cache',
      loading: 'A carregar cache local...',
      statEntries: 'Variantes na cache local',
      statHits: 'Acertos da cache',
      statSavings: 'Taxa de poupança API',
      statDisk: 'Espaço em disco',
      empty: 'Ainda não existem entradas guardadas na cache local.',
      colVariant: 'Gene / HGVS',
      colTranscript: 'Transcrito',
      colVerdict: 'Veredito guardado',
      colSavedAt: 'Guardado em',
      colAction: 'Ação',
      deleteBtn: 'Eliminar',
      advancedTitle: 'Opções avançadas',
      advancedSubtitle: 'Exporte toda a cache em .json com data, combine um ou mais ficheiros com a cache existente (mantendo todas as variantes únicas e eliminando duplicados) ou substitua a cache atual.',
      exportJsonBtn: 'Exportar cache (.json)',
      exportingJson: 'A exportar...',
      importJsonBtn: 'Combinar cache (.json)',
      replaceJsonBtn: 'Substituir cache (.json)',
      importingJson: 'A importar...',
      exportSuccess: (count, filename) => `Foram exportadas ${count} ${count === 1 ? 'entrada' : 'entradas'} da cache para ${filename}.`,
      exportError: 'Não foi possível exportar o ficheiro da cache.',
      importSuccess: (added, duplicates, skipped, totalEntries) => {
        const parts = [`Combinado com a cache atual: +${added} ${added === 1 ? 'variante única adicionada' : 'variantes únicas adicionadas'} (${totalEntries} no total)`];
        if (duplicates > 0) parts.push(`${duplicates} ${duplicates === 1 ? 'duplicada ignorada' : 'duplicadas ignoradas'}`);
        if (skipped > 0) parts.push(`${skipped} inválidas`);
        return `${parts.join(' · ')}.`;
      },
      replaceSuccess: (added, skipped) => {
        const parts = [`Cache substituída por ${added} ${added === 1 ? 'variante única' : 'variantes únicas'}`];
        if (skipped > 0) parts.push(`${skipped} ignoradas`);
        return `${parts.join(' · ')}.`;
      },
      replaceConfirmTitle: 'Tem a certeza de que pretende substituir a cache atual?',
      replaceConfirmDesc: 'Todas as entradas existentes serão substituídas pelo ficheiro .json carregado. Utilize «Combinar cache (.json)» se pretender manter as variantes atuais.',
      replaceConfirmBtn: 'Substituir cache',
      importInvalidJson: 'Ficheiro inválido: carregue um ficheiro .json de cache SNV Re-Class válido.',
      importError: 'Não foi possível importar o ficheiro de cache carregado.',
    },
    excel: {
      sheetName: 'Reclassificacao',
      colRow: 'Linha',
      colGene: 'Gene',
      colHgvsInput: 'HGVS_c_Entrada',
      colTranscriptResolved: 'Transcrito_Resolvido',
      colTranscriptOrigin: 'Origem_Transcrito',
      colCurrentVerdict: 'Veredito_Atual',
      colFranklinCriteria: 'Criterios_Franklin',
      colVerdictDate: 'Data_Veredito',
      colReviewStrength: 'Forca_Revisao_Criterios',
      colCoordsHg19: 'Coordenadas_Genomicas_hg19',
      colCoordsHg38: 'Coordenadas_Genomicas_hg38',
      colOfficialSource: 'Fonte_Oficial',
      invalidSheetName: 'Linhas_Invalidas',
      invalidFilenamePrefix: 'ClinVar_Linhas_Invalidas',
      colDetailSummary: 'Resumo_Conflito_ACMG',
      colDirectLink: 'Link_Direto',
      colQueryOrigin: 'Origem_Consulta',
      originCache: 'Cache local (24h)',
      originLive: 'Consulta direta',
      noMatchPrefix: 'Sem correspondência',
      nonMatchingTranscriptsPrefix: 'Transcritos não coincidentes: ',
      proteinCheckPrefix: 'Verificação proteica: ',
      maneNotePrefix: 'Nota MANE: ',
      conflictWeightPrefix: 'Ponderação conflito: ',
      meanLabel: 'média ',
      errorFallback: 'Erro de consulta',
      notAvailable: 'Não disponível',
      noDetail: 'Sem detalhes adicionais',
      noLink: 'Sem ligação',
      noMatchForProtein: (p) => `Sem correspondência com ${p}`,
    },
    csv: {
      emptyFileWarning: 'Não foram encontradas linhas válidas no ficheiro.',
      emptyExcelWarning: 'O ficheiro Excel não contém folhas com dados.',
      missingRequiredCols: (row, detail) => `Linha ${row}: faltam colunas obrigatórias (${detail}).`,
      invalidRowsSummary: (count) =>
        count === 1
          ? '1 linha sem variantes válidas no input selecionado.'
          : `${count} linhas sem variantes válidas no input selecionado.`,
      detailClinvar: 'ClinVar_ID',
      detailCoord: 'Coordenada: Chr-Pos-Ref-Alt',
      detailGenomic4: 'Chr, Pos, Ref, Alt',
      detailTranscript3: 'Gene, Transcrito, HGVS.c',
      detailGeneHgvs: 'Gene, HGVS.c',
      defaultExtraPrefix: 'Coluna_Extra',
      defaultPrevVerdictCol: 'Veredito_Anterior',
      samplePathogenic: 'Patogénica',
      sampleLikelyBenign: 'Provavelmente benigna',
      sampleVus: 'VUS',
    },
  },
};
