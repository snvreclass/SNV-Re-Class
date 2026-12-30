import ExcelJS from 'exceljs';
import type { GenomicInputFormat, InputMode, VariantAnnotationResult, VariantInputRow } from '../types';
import { evaluateConflictingWeight } from './conflictWeight';
import { getDefaultCoreColumns } from './csvParser';
import {
  localizeBackendNote,
  localizeReviewStrength,
  localizeSourceLabel,
  localizeTranscriptSource,
  localizeVerdictLabel,
  type Language,
} from '../i18n';
import { UI_TRANSLATIONS } from '../locales/ui';

export interface ExportRowPair {
  input: VariantInputRow;
  result?: VariantAnnotationResult;
  error?: string;
  isSkippedPlaceholder?: boolean;
}

interface VerdictExcelStyle {
  fillArgb: string;
  fontArgb: string;
}

function sanitizeExcelText(value: string): string {
  const s = String(value ?? '');
  // Guard against spreadsheet formula injection when opened in Excel/LibreOffice
  if (/^[=+\-@\t\r]/.test(s)) {
    return `'${s}`;
  }
  return s;
}

// Color code requested:
// B = verde, LB = verde claro, VUS = gris, LP = rojo claro, P = rojo, Conflictiva = morado
function getVerdictExcelStyle(result?: VariantAnnotationResult): VerdictExcelStyle | null {
  if (!result) return null;

  if (result.category === 'conflicting') {
    const cw = evaluateConflictingWeight(result.conflictingSubmissions, result.conflictSummaryText);
    if (cw?.tendency === 'pathogenic') {
      return { fillArgb: 'FFF3E8FF', fontArgb: 'FFB91C1C' }; // Conflictiva con texto rojo (P/LP)
    }
    if (cw?.tendency === 'benign') {
      return { fillArgb: 'FFF3E8FF', fontArgb: 'FF15803D' }; // Conflictiva con texto verde (B/LB)
    }
    return { fillArgb: 'FFF3E8FF', fontArgb: 'FF4B5563' }; // Conflictiva con texto gris (VUS)
  }
  if (result.category === 'pathogenic') {
    return { fillArgb: 'FFDC2626', fontArgb: 'FFFFFFFF' }; // Rojo
  }
  if (result.category === 'likely_pathogenic') {
    return { fillArgb: 'FFFECACA', fontArgb: 'FF991B1B' }; // Rojo claro
  }
  if (result.category === 'vus') {
    return { fillArgb: 'FFD1D5DB', fontArgb: 'FF1F2937' }; // Gris
  }
  if (result.category === 'likely_benign') {
    return { fillArgb: 'FFC8E6C9', fontArgb: 'FF1B5E20' }; // Verde claro
  }
  if (result.category === 'benign') {
    return { fillArgb: 'FF2E7D32', fontArgb: 'FFFFFFFF' }; // Verde
  }
  if (result.category === 'other') {
    return { fillArgb: 'FFFEF3C7', fontArgb: 'FF92400E' }; // Ámbar claro (Otros: Drug response, Risk factor, etc.)
  }

  // For Franklin classifications (variants not in ClinVar), match Franklin's weighted classification tier
  if (result.category === 'franklin') {
    if (result.franklinResult && result.franklinResult.available === false) {
      return null;
    }
    const cls = (result.franklinResult?.classificationEn || result.verdictLabelEs || '').toLowerCase();
    if (cls.includes('unavailable') || cls.includes('sin respuesta') || cls.includes('sin clasificación')) {
      return null;
    }
    // Check VUS / Uncertain BEFORE pathogenic/benign so "VUS — Leaning Pathogenic/Benign" stays VUS gray
    if (cls.includes('vus') || cls.includes('uncertain') || cls.includes('incierto')) {
      return { fillArgb: 'FFD1D5DB', fontArgb: 'FF1F2937' }; // Gris (VUS)
    }
    if (cls.includes('likely pathogenic') || cls.includes('probablemente patogénica')) {
      return { fillArgb: 'FFFECACA', fontArgb: 'FF991B1B' }; // Rojo claro (LP)
    }
    if (cls.includes('pathogenic') || cls.includes('patogénica')) {
      return { fillArgb: 'FFDC2626', fontArgb: 'FFFFFFFF' }; // Rojo (P)
    }
    if (cls.includes('likely benign') || cls.includes('probablemente benigna')) {
      return { fillArgb: 'FFC8E6C9', fontArgb: 'FF1B5E20' }; // Verde claro (LB)
    }
    if (cls.includes('benign') || cls.includes('benigna')) {
      return { fillArgb: 'FF2E7D32', fontArgb: 'FFFFFFFF' }; // Verde (B)
    }
    return { fillArgb: 'FFD1D5DB', fontArgb: 'FF1F2937' }; // Gris (VUS)
  }

  return null;
}

function formatConflictCountSummary(result: VariantAnnotationResult, lang: Language): string {
  const cw = evaluateConflictingWeight(result.conflictingSubmissions, result.conflictSummaryText);
  const t = UI_TRANSLATIONS[lang];
  if (cw) {
    const meanStr = `${cw.weightedMean >= 0 ? '+' : ''}${cw.weightedMean.toFixed(2)}`;
    const lbl = t.results.prevFilterLabels;
    return `${t.excel.conflictWeightPrefix}${cw.tendencyLabelEs} (${meanStr}) | ${lbl.benign}: ${cw.counts.b} | ${lbl.likely_benign}: ${cw.counts.lb} | VUS: ${cw.counts.vus} | ${lbl.likely_pathogenic}: ${cw.counts.lp} | ${lbl.pathogenic}: ${cw.counts.p}`;
  }

  return result.conflictSummaryText || t.excel.noDetail;
}

export async function exportResultsToExcel(
  pairs: ExportRowPair[],
  coreColumnNames: string[],
  extraColumnNames: string[],
  mode: InputMode,
  options?: { filenameSuffix?: string; genomicFormat?: GenomicInputFormat; lang?: Language }
) {
  if (pairs.length === 0) return;

  const lang: Language = options?.lang ?? 'en';
  const t = UI_TRANSLATIONS[lang];
  const genomicFormat: GenomicInputFormat = options?.genomicFormat ?? '4col_split';
  const fallbackCore = getDefaultCoreColumns(mode, genomicFormat, lang);
  const expectedCore = fallbackCore.length;
  const baseCols =
    coreColumnNames.length >= expectedCore ? coreColumnNames.slice(0, expectedCore) : fallbackCore;

  // Conditional columns ("solo si procede")
  const hasFranklin = pairs.some(({ result }) => result?.category === 'franklin');
  const hasConflictOrFranklin = pairs.some(
    ({ result }) => result?.category === 'conflicting' || result?.category === 'franklin'
  );
  const hasVus = pairs.some(({ result }) => result?.category === 'vus');

  const headers: string[] = [
    ...baseCols,
    ...extraColumnNames,
    t.excel.colCurrentVerdict,
    ...(hasFranklin ? [t.excel.colFranklinCriteria] : []),
    t.excel.colVerdictDate,
    t.excel.colReviewStrength,
    t.excel.colTranscriptResolved,
    t.excel.colTranscriptOrigin,
    'ClinVarID',
    t.excel.colCoordsHg19,
    t.excel.colCoordsHg38,
    t.excel.colOfficialSource,
  ];

  if (hasConflictOrFranklin) {
    headers.push(t.excel.colDetailSummary);
  }
  if (hasVus) {
    headers.push(t.results.vusSummaryTitle);
  }

  const verdictColIndex = baseCols.length + extraColumnNames.length + 1; // 1-based for ExcelJS

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SNV Re-Class';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(t.excel.sheetName, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  // Add styled header row
  const headerRow = sheet.addRow(headers);
  headerRow.height = 24;
  headerRow.eachCell((cell) => {
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF0F172A' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFE2E8F0' },
    };
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'medium', color: { argb: 'FF94A3B8' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };
  });

  const maxLengths = headers.map((h) => h.length);

  for (const { input, result, error, isSkippedPlaceholder } of pairs) {
    const rowValues: string[] =
      mode === '1col_clinvar'
        ? [sanitizeExcelText(input.originalColumns[baseCols[0]] ?? input.clinvarId ?? '')]
        : mode === '4col_genomic' && genomicFormat === '1col_compact'
          ? [sanitizeExcelText(input.originalColumns[baseCols[0]] ?? input.genomicCompact ?? input.hgvs ?? '')]
          : mode === '4col_genomic'
            ? [
                sanitizeExcelText(input.originalColumns[baseCols[0]] ?? input.chrom ?? ''),
                sanitizeExcelText(input.originalColumns[baseCols[1]] ?? input.pos ?? ''),
                sanitizeExcelText(input.originalColumns[baseCols[2]] ?? input.ref ?? ''),
                sanitizeExcelText(input.originalColumns[baseCols[3]] ?? input.alt ?? ''),
              ]
            : mode === '3col_transcript'
              ? [
                  sanitizeExcelText(input.originalColumns[baseCols[0]] ?? input.gene),
                  sanitizeExcelText(input.originalColumns[baseCols[1]] ?? input.transcript ?? ''),
                  sanitizeExcelText(input.originalColumns[baseCols[2]] ?? input.hgvs),
                ]
              : [
                  sanitizeExcelText(input.originalColumns[baseCols[0]] ?? input.gene),
                  sanitizeExcelText(input.originalColumns[baseCols[1]] ?? input.hgvs),
                  ...(mode === '3col_protein'
                    ? [sanitizeExcelText(input.originalColumns[baseCols[2]] ?? input.proteinChange ?? '')]
                    : []),
                ];

    // Preserve extra non-evaluated columns (e.g. Veredicto_Previo)
    for (const extraCol of extraColumnNames) {
      rowValues.push(
        sanitizeExcelText(input.extraColumns?.[extraCol] ?? input.originalColumns[extraCol] ?? '')
      );
    }

    if (isSkippedPlaceholder || input.isSkippedPlaceholder) {
      // Preserve row spacing 1-to-1 for blank or non-variant placeholder rows (e.g. 0 / 0 / 0) with empty annotation cells
      rowValues.push('', ...(hasFranklin ? [''] : []), '', '', '', '', '', '', '', '');
      if (hasConflictOrFranklin) rowValues.push('');
      if (hasVus) rowValues.push('');
    } else if (result) {
      if (result.proteinCheckStatus === 'not_matched') {
        const mismatchLabel = result.inputProteinChange
          ? t.excel.noMatchForProtein(result.inputProteinChange)
          : t.results.noRefMatch(result.normalizedHgvs || input.hgvs);
        const discardedText =
          result.discardedTranscripts && result.discardedTranscripts.length > 0
            ? `${mismatchLabel} · ${t.excel.nonMatchingTranscriptsPrefix}${result.discardedTranscripts.join(', ')}`
            : result.proteinCheckNote
              ? `${mismatchLabel} · ${localizeBackendNote(result.proteinCheckNote, lang)}`
              : mismatchLabel;
        const localizedNotMatchedVerdict = localizeVerdictLabel(
          result.category,
          result.verdictLabelEs,
          lang,
          result
        );
        rowValues.push(
          sanitizeExcelText(localizedNotMatchedVerdict),
          ...(hasFranklin ? [''] : []),
          '',
          '',
          '',
          sanitizeExcelText(discardedText),
          '',
          '',
          '',
          ''
        );
        if (hasConflictOrFranklin) rowValues.push('');
        if (hasVus) rowValues.push('');
      } else if (result.category === 'not_found') {
        const localizedNotFoundVerdict = localizeVerdictLabel(
          result.category,
          result.verdictLabelEs,
          lang,
          result
        );
        rowValues.push(
          sanitizeExcelText(localizedNotFoundVerdict),
          ...(hasFranklin ? [''] : []),
          '',
          '',
          '',
          '',
          '',
          sanitizeExcelText(result.coordsHg19 || ''),
          sanitizeExcelText(result.coordsHg38 || ''),
          ''
        );
        if (hasConflictOrFranklin) rowValues.push('');
        if (hasVus) rowValues.push('');
      } else {
        let transcriptOrigin: string = localizeTranscriptSource(
          result.transcriptSource || 'fallback_input',
          lang
        );
        if (result.proteinCheckStatus === 'matched') {
          const matchedP = result.matchedProteinChange || result.inputProteinChange || '';
          transcriptOrigin = matchedP
            ? `${transcriptOrigin} · ${t.results.matchesProtein(matchedP)}`
            : `${transcriptOrigin} · ${t.results.refVerified}`;
        }
        if (result.validationState === '3_PRIME_UTR') {
          transcriptOrigin = `${transcriptOrigin} · ${result.validationState}`;
        }

        const clinvarId = result.foundInClinVar
          ? result.clinvarVariationId ||
            (result.clinvarAccession ? result.clinvarAccession.replace(/^VCV0*/i, '') : '')
          : '';

        const franklinCriteriaCell =
          result.category === 'franklin' && result.franklinResult && result.franklinResult.criteria.length > 0
            ? result.franklinResult.criteria.map((c) => c.code).join(', ')
            : '';

        rowValues.push(
          sanitizeExcelText(localizeVerdictLabel(result.category, result.verdictLabelEs, lang, result)),
          ...(hasFranklin ? [sanitizeExcelText(franklinCriteriaCell)] : []),
          sanitizeExcelText(result.verdictDate),
          sanitizeExcelText(localizeReviewStrength(result, lang)),
          sanitizeExcelText(result.resolvedTranscript || ''),
          sanitizeExcelText(transcriptOrigin),
          sanitizeExcelText(clinvarId),
          sanitizeExcelText(result.coordsHg19 || ''),
          sanitizeExcelText(result.coordsHg38 || ''),
          sanitizeExcelText(localizeSourceLabel(result.sourceLabel, lang))
        );

        if (hasConflictOrFranklin) {
          let detail = '';
          if (result.category === 'conflicting') {
            detail = formatConflictCountSummary(result, lang);
          } else if (result.category === 'franklin' && result.franklinResult) {
            detail = result.franklinResult.summaryText;
          }
          rowValues.push(sanitizeExcelText(detail));
        }

        if (hasVus) {
          rowValues.push(sanitizeExcelText(result.category === 'vus' ? result.vusSummary || '' : ''));
        }
      }
    } else {
      rowValues.push(
        sanitizeExcelText(error ? `${t.excel.errorFallback}: ${error}` : t.excel.notAvailable),
        ...(hasFranklin ? [''] : []),
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        ''
      );
      if (hasConflictOrFranklin) rowValues.push('');
      if (hasVus) rowValues.push('');
    }

    rowValues.forEach((val, idx) => {
      if (val.length > maxLengths[idx]) maxLengths[idx] = val.length;
    });

    const dataRow = sheet.addRow(rowValues);
    dataRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
      cell.alignment = { vertical: 'top', horizontal: 'left', wrapText: colNumber > verdictColIndex + 2 };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
    });

    // Apply color coding to the new verdict cell
    const style = getVerdictExcelStyle(result);
    if (style) {
      const verdictCell = dataRow.getCell(verdictColIndex);
      verdictCell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: style.fillArgb },
      };
      verdictCell.font = {
        name: 'Calibri',
        size: 10,
        bold: true,
        color: { argb: style.fontArgb },
      };
      verdictCell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    }
  }

  // Auto-size columns with sensible min/max limits
  headers.forEach((_h, idx) => {
    const col = sheet.getColumn(idx + 1);
    col.width = Math.min(Math.max(maxLengths[idx] + 4, 15), 62);
  });

  // Enable Excel auto-filter across the header row
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: headers.length },
  };

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  a.href = url;
  const suffix = options?.filenameSuffix ? `_${options.filenameSuffix}` : '';
  a.download = `SNV_Re-Class${suffix}_${dateStamp}.xlsx`;
  a.click();
  URL.revokeObjectURL(url);
}

export async function exportInvalidRowsToExcel(
  invalidRows: VariantInputRow[],
  coreColumnNames: string[],
  extraColumnNames: string[],
  mode: InputMode,
  options?: { genomicFormat?: GenomicInputFormat; lang?: Language }
) {
  if (invalidRows.length === 0) return;

  const lang: Language = options?.lang ?? 'en';
  const t = UI_TRANSLATIONS[lang];
  const genomicFormat: GenomicInputFormat = options?.genomicFormat ?? '4col_split';
  const fallbackCore = getDefaultCoreColumns(mode, genomicFormat, lang);
  const expectedCore = fallbackCore.length;
  const baseCols =
    coreColumnNames.length >= expectedCore ? coreColumnNames.slice(0, expectedCore) : fallbackCore;

  const headers: string[] = [t.excel.colRow, ...baseCols, ...extraColumnNames];

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SNV Re-Class';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(t.excel.invalidSheetName, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  const headerRow = sheet.addRow(headers);
  headerRow.height = 24;
  headerRow.eachCell((cell) => {
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF78350F' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFFEF3C7' },
    };
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFFCD34D' } },
      bottom: { style: 'medium', color: { argb: 'FFF59E0B' } },
      left: { style: 'thin', color: { argb: 'FFFCD34D' } },
      right: { style: 'thin', color: { argb: 'FFFCD34D' } },
    };
  });

  const maxLengths = headers.map((h) => h.length);

  for (const input of invalidRows) {
    const coreValues: string[] =
      mode === '1col_clinvar'
        ? [sanitizeExcelText(input.originalColumns[baseCols[0]] ?? input.clinvarId ?? '')]
        : mode === '4col_genomic' && genomicFormat === '1col_compact'
          ? [sanitizeExcelText(input.originalColumns[baseCols[0]] ?? input.genomicCompact ?? input.hgvs ?? '')]
          : mode === '4col_genomic'
            ? [
                sanitizeExcelText(input.originalColumns[baseCols[0]] ?? input.chrom ?? ''),
                sanitizeExcelText(input.originalColumns[baseCols[1]] ?? input.pos ?? ''),
                sanitizeExcelText(input.originalColumns[baseCols[2]] ?? input.ref ?? ''),
                sanitizeExcelText(input.originalColumns[baseCols[3]] ?? input.alt ?? ''),
              ]
            : mode === '3col_transcript'
              ? [
                  sanitizeExcelText(input.originalColumns[baseCols[0]] ?? input.gene),
                  sanitizeExcelText(input.originalColumns[baseCols[1]] ?? input.transcript ?? ''),
                  sanitizeExcelText(input.originalColumns[baseCols[2]] ?? input.hgvs),
                ]
              : [
                  sanitizeExcelText(input.originalColumns[baseCols[0]] ?? input.gene),
                  sanitizeExcelText(input.originalColumns[baseCols[1]] ?? input.hgvs),
                  ...(mode === '3col_protein'
                    ? [sanitizeExcelText(input.originalColumns[baseCols[2]] ?? input.proteinChange ?? '')]
                    : []),
                ];

    const extraValues = extraColumnNames.map((extraCol) =>
      sanitizeExcelText(input.extraColumns?.[extraCol] ?? input.originalColumns[extraCol] ?? '')
    );

    const rowValues: (string | number)[] = [input.rowIndex, ...coreValues, ...extraValues];
    rowValues.forEach((val, idx) => {
      const len = String(val).length;
      if (len > maxLengths[idx]) maxLengths[idx] = len;
    });

    const dataRow = sheet.addRow(rowValues);
    dataRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
      cell.alignment = { vertical: 'top', horizontal: colNumber === 1 ? 'right' : 'left' };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
    });
  }

  headers.forEach((_h, idx) => {
    const col = sheet.getColumn(idx + 1);
    col.width = Math.min(Math.max(maxLengths[idx] + 4, idx === 0 ? 10 : 15), 55);
  });

  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: headers.length },
  };

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  a.href = url;
  a.download = `${t.excel.invalidFilenamePrefix}_${dateStamp}.xlsx`;
  a.click();
  URL.revokeObjectURL(url);
}
