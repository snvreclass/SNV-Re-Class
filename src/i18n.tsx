import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { VerdictCategory, VariantAnnotationResult } from './types';
import { UI_TRANSLATIONS, type UiDictionary } from './locales/ui';
import { INPUT_PANEL_TRANSLATIONS, type InputPanelDictionary } from './locales/inputPanel';

export type Language = 'en' | 'de' | 'fr' | 'it' | 'es' | 'pt';

export const LOCALE_BY_LANG: Record<Language, string> = {
  en: 'en-GB',
  de: 'de-DE',
  fr: 'fr-FR',
  it: 'it-IT',
  es: 'es-ES',
  pt: 'pt-PT',
};

const VALID_LANGUAGES = new Set<Language>(['en', 'de', 'fr', 'it', 'es', 'pt']);
const LANGUAGE_STORAGE_KEY = 'snv_reclass_lang_v1';

interface LanguageContextValue {
  lang: Language;
  setLang: (next: Language) => void;
  isEn: boolean;
  locale: string;
  t: UiDictionary;
  tInput: InputPanelDictionary;
}

const LanguageContext = createContext<LanguageContextValue>({
  lang: 'en',
  setLang: () => {},
  isEn: true,
  locale: 'en-GB',
  t: UI_TRANSLATIONS.en,
  tInput: INPUT_PANEL_TRANSLATIONS.en,
});

function readStoredLanguage(): Language {
  try {
    const raw = localStorage.getItem(LANGUAGE_STORAGE_KEY) as Language | null;
    if (raw && VALID_LANGUAGES.has(raw)) return raw;
  } catch {
    // Ignore storage errors
  }
  return 'en';
}

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<Language>(() => readStoredLanguage());

  const setLang = useCallback((next: Language) => {
    setLangState(next);
    try {
      localStorage.setItem(LANGUAGE_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const contextValue = useMemo<LanguageContextValue>(
    () => ({
      lang,
      setLang,
      isEn: lang === 'en',
      locale: LOCALE_BY_LANG[lang],
      t: UI_TRANSLATIONS[lang],
      tInput: INPUT_PANEL_TRANSLATIONS[lang],
    }),
    [lang, setLang]
  );

  return (
    <LanguageContext.Provider value={contextValue}>
      {children}
    </LanguageContext.Provider>
  );
};

export function useLanguage(): LanguageContextValue {
  return useContext(LanguageContext);
}

const TRANSCRIPT_SOURCE_LABELS: Record<
  Language,
  Record<VariantAnnotationResult['transcriptSource'], string>
> = {
  en: {
    Usuario: 'Provided by user',
    'MANE Select (Ensembl)': 'MANE Select (Ensembl)',
    'MANE Select (versión previa)': 'MANE Select (previous version)',
    'MANE Plus Clinical': 'MANE Plus Clinical',
    'Canónico (Ensembl/RefSeq)': 'Canonical (Ensembl/RefSeq)',
    'No canónico': 'Non-canonical',
    'ClinVar RefSeq': 'ClinVar RefSeq',
    'No resuelto': 'Unresolved',
  },
  de: {
    Usuario: 'Vom Benutzer angegeben',
    'MANE Select (Ensembl)': 'MANE Select (Ensembl)',
    'MANE Select (versión previa)': 'MANE Select (Vorversion)',
    'MANE Plus Clinical': 'MANE Plus Clinical',
    'Canónico (Ensembl/RefSeq)': 'Kanonisch (Ensembl/RefSeq)',
    'No canónico': 'Nicht-kanonisch',
    'ClinVar RefSeq': 'ClinVar RefSeq',
    'No resuelto': 'Nicht aufgelöst',
  },
  fr: {
    Usuario: "Fourni par l'utilisateur",
    'MANE Select (Ensembl)': 'MANE Select (Ensembl)',
    'MANE Select (versión previa)': 'MANE Select (version précédente)',
    'MANE Plus Clinical': 'MANE Plus Clinical',
    'Canónico (Ensembl/RefSeq)': 'Canonique (Ensembl/RefSeq)',
    'No canónico': 'Non canonique',
    'ClinVar RefSeq': 'ClinVar RefSeq',
    'No resuelto': 'Non résolu',
  },
  it: {
    Usuario: "Fornito dall'utente",
    'MANE Select (Ensembl)': 'MANE Select (Ensembl)',
    'MANE Select (versión previa)': 'MANE Select (versione precedente)',
    'MANE Plus Clinical': 'MANE Plus Clinical',
    'Canónico (Ensembl/RefSeq)': 'Canonico (Ensembl/RefSeq)',
    'No canónico': 'Non canonico',
    'ClinVar RefSeq': 'ClinVar RefSeq',
    'No resuelto': 'Non risolto',
  },
  es: {
    Usuario: 'Usuario',
    'MANE Select (Ensembl)': 'MANE Select (Ensembl)',
    'MANE Select (versión previa)': 'MANE Select (versión previa)',
    'MANE Plus Clinical': 'MANE Plus Clinical',
    'Canónico (Ensembl/RefSeq)': 'Canónico (Ensembl/RefSeq)',
    'No canónico': 'No canónico',
    'ClinVar RefSeq': 'ClinVar RefSeq',
    'No resuelto': 'No resuelto',
  },
  pt: {
    Usuario: 'Fornecido pelo utilizador',
    'MANE Select (Ensembl)': 'MANE Select (Ensembl)',
    'MANE Select (versión previa)': 'MANE Select (versão anterior)',
    'MANE Plus Clinical': 'MANE Plus Clinical',
    'Canónico (Ensembl/RefSeq)': 'Canónico (Ensembl/RefSeq)',
    'No canónico': 'Não canónico',
    'ClinVar RefSeq': 'ClinVar RefSeq',
    'No resuelto': 'Não resolvido',
  },
};

export function localizeTranscriptSource(
  source: VariantAnnotationResult['transcriptSource'],
  lang: Language
): string {
  return TRANSCRIPT_SOURCE_LABELS[lang][source] || source;
}

const VERDICT_BY_CATEGORY: Record<Language, Record<VerdictCategory, string>> = {
  en: {
    benign: 'Benign',
    likely_benign: 'Likely benign',
    vus: 'Uncertain significance (VUS)',
    likely_pathogenic: 'Likely pathogenic',
    pathogenic: 'Pathogenic',
    conflicting: 'Conflicting classifications',
    other: 'Other',
    franklin: 'Franklin ACMG',
    not_found: 'Not found',
    error: 'Query error',
  },
  de: {
    benign: 'Benigne',
    likely_benign: 'Wahrscheinlich benigne',
    vus: 'Unklare Signifikanz (VUS)',
    likely_pathogenic: 'Wahrscheinlich pathogen',
    pathogenic: 'Pathogen',
    conflicting: 'Widersprüchliche Klassifikationen',
    other: 'Sonstige',
    franklin: 'Franklin ACMG',
    not_found: 'Nicht gefunden',
    error: 'Abfragefehler',
  },
  fr: {
    benign: 'Bénin',
    likely_benign: 'Probablement bénin',
    vus: 'Signification incertaine (VUS)',
    likely_pathogenic: 'Probablement pathogène',
    pathogenic: 'Pathogène',
    conflicting: 'Classifications conflictuelles',
    other: 'Autres',
    franklin: 'Franklin ACMG',
    not_found: 'Non trouvé',
    error: 'Erreur de requête',
  },
  it: {
    benign: 'Benigna',
    likely_benign: 'Probabilmente benigna',
    vus: 'Significato incerto (VUS)',
    likely_pathogenic: 'Probabilmente patogenica',
    pathogenic: 'Patogenica',
    conflicting: 'Classificazioni contrastanti',
    other: 'Altri',
    franklin: 'Franklin ACMG',
    not_found: 'Non trovata',
    error: 'Errore di query',
  },
  es: {
    benign: 'Benigna',
    likely_benign: 'Probablemente benigna',
    vus: 'Significado incierto (VUS)',
    likely_pathogenic: 'Probablemente patogénica',
    pathogenic: 'Patogénica',
    conflicting: 'Interpretación conflictiva',
    other: 'Otros',
    franklin: 'Franklin ACMG',
    not_found: 'No encontrada',
    error: 'Error de consulta',
  },
  pt: {
    benign: 'Benigna',
    likely_benign: 'Provavelmente benigna',
    vus: 'Significado incerto (VUS)',
    likely_pathogenic: 'Provavelmente patogénica',
    pathogenic: 'Patogénica',
    conflicting: 'Classificações conflituosas',
    other: 'Outros',
    franklin: 'Franklin ACMG',
    not_found: 'Não encontrada',
    error: 'Erro de consulta',
  },
};

export function localizeSingleTermVerdict(raw: string, lang: Language): string {
  const low = (raw || '').trim().toLowerCase();
  if (!low) return raw;
  if (low.includes('unavailable') || low.includes('sin respuesta') || low.includes('sin clasificación')) {
    const unavailable: Record<Language, string> = {
      en: 'Franklin classification unavailable',
      de: 'Franklin-Klassifikation nicht verfügbar',
      fr: 'Classification Franklin indisponible',
      it: 'Classificazione Franklin non disponibile',
      es: 'Sin respuesta de Franklin',
      pt: 'Classificação Franklin indisponível',
    };
    return unavailable[lang];
  }
  if (low.includes('conflict')) {
    return VERDICT_BY_CATEGORY[lang].conflicting;
  }
  // Check VUS / Uncertain BEFORE pathogenic/benign so "VUS — Leaning/Moderate/Low Pathogenic/Benign" stays VUS
  if (low.includes('uncertain') || low.includes('vus') || low.includes('incierto')) {
    if (low.includes('moderate pathogenic') || low.includes('soporte patogénico moderado') || low.includes('soporte patogenico moderado')) {
      const mpVus: Record<Language, string> = {
        en: 'Uncertain significance (VUS — Moderate Pathogenic Support)',
        de: 'Unklare Signifikanz (VUS — Moderater pathogener Hinweis)',
        fr: 'Signification incertaine (VUS — Support pathogène modéré)',
        it: 'Significato incerto (VUS — Supporto patogenico moderato)',
        es: 'Significado incierto (VUS — Soporte patogénico moderado)',
        pt: 'Significado incerto (VUS — Suporte patogénico moderado)',
      };
      return mpVus[lang];
    }
    if (low.includes('low pathogenic') || low.includes('tendencia patogénica leve') || low.includes('tendencia patogenica leve')) {
      const lowpVus: Record<Language, string> = {
        en: 'Uncertain significance (VUS — Low Pathogenic Support)',
        de: 'Unklare Signifikanz (VUS — Leichte Tendenz pathogen)',
        fr: 'Signification incertaine (VUS — Faible tendance pathogène)',
        it: 'Significato incerto (VUS — Lieve tendenza patogenica)',
        es: 'Significado incierto (VUS — Tendencia patogénica leve)',
        pt: 'Significado incerto (VUS — Tendência patogénica leve)',
      };
      return lowpVus[lang];
    }
    if (low.includes('leaning pathogenic') || low.includes('tendencia patog')) {
      const lpVus: Record<Language, string> = {
        en: 'Uncertain significance (VUS — Leaning Pathogenic)',
        de: 'Unklare Signifikanz (VUS — Tendenz pathogen)',
        fr: 'Signification incertaine (VUS — Tendance pathogène)',
        it: 'Significato incerto (VUS — Tendenza patogenica)',
        es: 'Significado incierto (VUS — Tendencia patogénica)',
        pt: 'Significado incerto (VUS — Tendência patogénica)',
      };
      return lpVus[lang];
    }
    if (low.includes('moderate benign') || low.includes('soporte benigno moderado')) {
      const mbVus: Record<Language, string> = {
        en: 'Uncertain significance (VUS — Moderate Benign Support)',
        de: 'Unklare Signifikanz (VUS — Moderater benigner Hinweis)',
        fr: 'Signification incertaine (VUS — Support bénin modéré)',
        it: 'Significato incerto (VUS — Supporto benigno moderato)',
        es: 'Significado incierto (VUS — Soporte benigno moderado)',
        pt: 'Significado incerto (VUS — Suporte benigno moderado)',
      };
      return mbVus[lang];
    }
    if (low.includes('low benign') || low.includes('tendencia benigna leve')) {
      const lowbVus: Record<Language, string> = {
        en: 'Uncertain significance (VUS — Low Benign Support)',
        de: 'Unklare Signifikanz (VUS — Leichte Tendenz benigne)',
        fr: 'Signification incertaine (VUS — Faible tendance bénigne)',
        it: 'Significato incerto (VUS — Lieve tendenza benigna)',
        es: 'Significado incierto (VUS — Tendencia benigna leve)',
        pt: 'Significado incerto (VUS — Tendência benigna leve)',
      };
      return lowbVus[lang];
    }
    if (low.includes('leaning benign') || low.includes('tendencia benign')) {
      const lbVus: Record<Language, string> = {
        en: 'Uncertain significance (VUS — Leaning Benign)',
        de: 'Unklare Signifikanz (VUS — Tendenz benigne)',
        fr: 'Signification incertaine (VUS — Tendance bénigne)',
        it: 'Significato incerto (VUS — Tendenza benigna)',
        es: 'Significado incierto (VUS — Tendencia benigna)',
        pt: 'Significado incerto (VUS — Tendência benigna)',
      };
      return lbVus[lang];
    }
    return VERDICT_BY_CATEGORY[lang].vus;
  }

  const appendQualifiers = (base: string): string => {
    let out = base;
    if (low.includes('low penetrance') || low.includes('baja penetrancia')) {
      const q: Record<Language, string> = {
        en: ' (low penetrance)',
        de: ' (niedrige Penetranz)',
        fr: ' (faible pénétrance)',
        it: ' (bassa penetranza)',
        es: ' (baja penetrancia)',
        pt: ' (baixa penetrância)',
      };
      out += q[lang];
    }
    if (low.includes('drug response') || low.includes('respuesta a fármacos') || low.includes('respuesta a farmacos')) {
      const q: Record<Language, string> = {
        en: ' + drug response',
        de: ' + Arzneimittelreaktion',
        fr: ' + réponse médicamenteuse',
        it: ' + risposta ai farmaci',
        es: ' + respuesta a fármacos',
        pt: ' + resposta a fármacos',
      };
      out += q[lang];
    }
    if (low.includes('risk factor') || low.includes('factor de riesgo')) {
      const q: Record<Language, string> = {
        en: ' + risk factor',
        de: ' + Risikofaktor',
        fr: ' + facteur de risque',
        it: ' + fattore di rischio',
        es: ' + factor de riesgo',
        pt: ' + fator de risco',
      };
      out += q[lang];
    }
    return out;
  };

  if (low.includes('likely pathogenic') || low.includes('probablemente patog')) {
    return appendQualifiers(VERDICT_BY_CATEGORY[lang].likely_pathogenic);
  }
  if (low.includes('pathogenic') || low.includes('patogénica') || low.includes('patogenica')) {
    return appendQualifiers(VERDICT_BY_CATEGORY[lang].pathogenic);
  }
  if (low.includes('likely benign') || low.includes('probablemente benign')) {
    return appendQualifiers(VERDICT_BY_CATEGORY[lang].likely_benign);
  }
  if (low.includes('benign') || low.includes('benigna')) {
    return appendQualifiers(VERDICT_BY_CATEGORY[lang].benign);
  }

  // Non-5-tier ClinVar classifications
  if (/^not\s+provided$|^no\s+classification\s+provided$|^no\s+proporcionada$/.test(low)) {
    const t: Record<Language, string> = {
      en: 'Not provided',
      de: 'Nicht angegeben',
      fr: 'Non fourni',
      it: 'Non fornito',
      es: 'No proporcionada',
      pt: 'Não fornecida',
    };
    return t[lang];
  }
  if (low.includes('drug response') || low.includes('respuesta a fármacos') || low.includes('respuesta a farmacos')) {
    const t: Record<Language, string> = {
      en: 'Drug response',
      de: 'Arzneimittelreaktion',
      fr: 'Réponse médicamenteuse',
      it: 'Risposta ai farmaci',
      es: 'Respuesta a fármacos',
      pt: 'Resposta a fármacos',
    };
    return t[lang];
  }
  if (low.includes('established risk allele') || low.includes('alelo de riesgo establecido')) {
    const t: Record<Language, string> = {
      en: 'Established risk allele',
      de: 'Etabliertes Risikoallel',
      fr: 'Allèle de risque établi',
      it: 'Allele di rischio stabilito',
      es: 'Alelo de riesgo establecido',
      pt: 'Alelo de risco estabelecido',
    };
    return t[lang];
  }
  if (low.includes('likely risk allele') || low.includes('probable alelo de riesgo')) {
    const t: Record<Language, string> = {
      en: 'Likely risk allele',
      de: 'Wahrscheinliches Risikoallel',
      fr: 'Allèle de risque probable',
      it: 'Probabile allele di rischio',
      es: 'Probable alelo de riesgo',
      pt: 'Provável alelo de risco',
    };
    return t[lang];
  }
  if (low.includes('risk factor') || low.includes('factor de riesgo')) {
    const t: Record<Language, string> = {
      en: 'Risk factor',
      de: 'Risikofaktor',
      fr: 'Facteur de risque',
      it: 'Fattore di rischio',
      es: 'Factor de riesgo',
      pt: 'Fator de risco',
    };
    return t[lang];
  }
  if (low.includes('protective') || low.includes('protectora')) {
    const t: Record<Language, string> = {
      en: 'Protective',
      de: 'Schützend',
      fr: 'Protecteur',
      it: 'Protettivo',
      es: 'Protectora',
      pt: 'Protetora',
    };
    return t[lang];
  }
  if (low.includes('association') || low.includes('asociación') || low.includes('asociacion')) {
    const t: Record<Language, string> = {
      en: 'Association',
      de: 'Assoziation',
      fr: 'Association',
      it: 'Associazione',
      es: 'Asociación',
      pt: 'Associação',
    };
    return t[lang];
  }
  if (low === 'affects' || low.includes('efecto funcional')) {
    const t: Record<Language, string> = {
      en: 'Affects',
      de: 'Funktionaler Effekt',
      fr: 'Effet fonctionnel',
      it: 'Effetto funzionale',
      es: 'Efecto funcional',
      pt: 'Efeito funcional',
    };
    return t[lang];
  }
  if (low === 'other' || low === 'otra clasificación' || low === 'otra clasificacion') {
    const t: Record<Language, string> = {
      en: 'Other',
      de: 'Sonstige',
      fr: 'Autre',
      it: 'Altro',
      es: 'Otra clasificación',
      pt: 'Outra classificação',
    };
    return t[lang];
  }
  return raw;
}

const MAPPING_ERROR_TRANSLATIONS: Record<string, Record<Language, string>> = {
  'ClinVar ID inexistente': {
    en: 'Non-existent ClinVar ID',
    de: 'Nicht existierende ClinVar-ID',
    fr: 'ClinVar ID inexistant',
    it: 'ClinVar ID inesistente',
    es: 'ClinVar ID inexistente',
    pt: 'ClinVar ID inexistente',
  },
  'Coordenada cromosómica inexistente': {
    en: 'Non-existent chromosomal coordinate',
    de: 'Nicht existierende Chromosomenkoordinate',
    fr: 'Coordonnée chromosomique inexistante',
    it: 'Coordinata cromosomica inesistente',
    es: 'Coordenada cromosómica inexistente',
    pt: 'Coordenada cromossómica inexistente',
  },
  'Símbolo HGNC no válido': {
    en: 'Invalid HGNC symbol',
    de: 'Ungültiges HGNC-Symbol',
    fr: 'Symbole HGNC non valide',
    it: 'Simbolo HGNC non valido',
    es: 'Símbolo HGNC no válido',
    pt: 'Símbolo HGNC inválido',
  },
  'Sintaxis HGVS no válida': {
    en: 'Invalid HGVS syntax',
    de: 'Ungültige HGVS-Syntax',
    fr: 'Syntaxe HGVS non valide',
    it: 'Sintassi HGVS non valida',
    es: 'Sintaxis HGVS no válida',
    pt: 'Sintaxe HGVS inválida',
  },
  'Sin coincidencia proteica': {
    en: 'No protein match (HGVS.p)',
    de: 'Keine Protein-Übereinstimmung',
    fr: 'Aucune correspondance protéique',
    it: 'Nessuna corrispondenza proteica',
    es: 'Sin coincidencia proteica',
    pt: 'Sem correspondência proteica',
  },
  'Sin coincidencia en tránscrito': {
    en: 'No matching transcript',
    de: 'Kein passendes Transkript',
    fr: 'Aucun transcrit correspondant',
    it: 'Nessun trascritto corrispondente',
    es: 'Sin coincidencia en tránscrito',
    pt: 'Sem correspondência de transcrito',
  },
  'Sin coincidencia de nucleótido ref': {
    en: 'No reference nucleotide match',
    de: 'Kein Referenz-Nukleotid-Treffer',
    fr: 'Aucune correspondance de nucléotide réf.',
    it: 'Nessuna corrispondenza nucleotide ref',
    es: 'Sin coincidencia de nucleótido ref',
    pt: 'Sem correspondência de nucleótido ref',
  },
  'Variante o tránscrito no encontrado': {
    en: 'Variant or transcript not found',
    de: 'Variante oder Transkript nicht gefunden',
    fr: 'Variant ou transcrit introuvable',
    it: 'Variante o trascritto non trovato',
    es: 'Variante o tránscrito no encontrado',
    pt: 'Variante ou transcrito não encontrado',
  },
  'Variante no mapeable en Ensembl/ClinVar': {
    en: 'Unmappable in Ensembl/ClinVar',
    de: 'Nicht kartierbar in Ensembl/ClinVar',
    fr: 'Non mappable dans Ensembl/ClinVar',
    it: 'Non mappabile in Ensembl/ClinVar',
    es: 'Variante no mapeable en Ensembl/ClinVar',
    pt: 'Não mapeável no Ensembl/ClinVar',
  },
  'Tiempo de espera agotado (reintentar)': {
    en: 'Request timed out (retry)',
    de: 'Zeitüberschreitung (erneut versuchen)',
    fr: 'Délai dépassé (réessayer)',
    it: 'Timeout scaduto (riprova)',
    es: 'Tiempo de espera agotado (reintentar)',
    pt: 'Tempo esgotado (tentar novamente)',
  },
};

function inferLegacyNotFoundKey(result?: VariantAnnotationResult): string {
  if (!result) return '';
  if ((result.proteinCheckNote || '').includes('Confirmed invalid HGNC symbol')) {
    return 'Símbolo HGNC no válido';
  }
  if ((result.proteinCheckNote || '').includes('ClinVar Variation ID')) {
    return 'ClinVar ID inexistente';
  }
  if (result.proteinCheckStatus === 'not_matched') {
    return result.inputProteinChange
      ? 'Sin coincidencia proteica'
      : 'Sin coincidencia de nucleótido ref';
  }
  if (result.cacheKey?.includes('1col_clinvar') || result.cacheKey?.includes('invalid|clinvar')) {
    return 'ClinVar ID inexistente';
  }
  if (result.cacheKey?.includes('4col_genomic') || result.cacheKey?.includes('invalid|genomic')) {
    return 'Coordenada cromosómica inexistente';
  }
  return '';
}

export function localizeVerdictLabel(
  category: VerdictCategory,
  verdictLabelEs: string,
  lang: Language,
  result?: VariantAnnotationResult
): string {
  if (category === 'other') {
    const rawOther = result?.verdictRawEn || verdictLabelEs || '';
    return rawOther ? localizeSingleTermVerdict(rawOther, lang) : VERDICT_BY_CATEGORY[lang].other;
  }
  if (category === 'not_found') {
    const key = verdictLabelEs || inferLegacyNotFoundKey(result);
    if (key && MAPPING_ERROR_TRANSLATIONS[key]) {
      return MAPPING_ERROR_TRANSLATIONS[key][lang];
    }
    if (lang === 'es' && verdictLabelEs) return verdictLabelEs;
    return VERDICT_BY_CATEGORY[lang].not_found;
  }
  if (lang === 'es') return verdictLabelEs;

  if (category === 'franklin') {
    const isClinVarFallback = Boolean(result?.foundInClinVar);
    const isNotProvidedFallback =
      isClinVarFallback && /not provided/i.test(result?.verdictRawEn || verdictLabelEs || '');
    const cvPrefix = isClinVarFallback
      ? isNotProvidedFallback
        ? 'ClinVar (Not provided) → '
        : 'ClinVar (0★) → '
      : '';
    if (result?.franklinResult && result.franklinResult.available === false) {
      return `${cvPrefix}${localizeSingleTermVerdict('unavailable', lang)}`;
    }
    const clsRaw = result?.franklinResult?.classificationEn || verdictLabelEs || '';
    const localizedCls = clsRaw ? localizeSingleTermVerdict(clsRaw, lang) : '';
    return localizedCls ? `${cvPrefix}Franklin: ${localizedCls}` : `${cvPrefix}${VERDICT_BY_CATEGORY[lang].franklin}`;
  }
  if (category === 'error') {
    return VERDICT_BY_CATEGORY[lang].error;
  }
  if (result?.verdictRawEn && /low penetrance|drug response|risk factor/i.test(result.verdictRawEn)) {
    return localizeSingleTermVerdict(result.verdictRawEn, lang);
  }
  return VERDICT_BY_CATEGORY[lang][category] || verdictLabelEs;
}

const REVIEW_STRENGTH_BY_STARS: Record<Language, Record<number, string>> = {
  en: {
    4: '4 stars · Practice guideline',
    3: '3 stars · Reviewed by expert panel',
    2: '2 stars · Multiple submitters, no conflicts',
    1: '1 star · Single submitter / criteria provided',
    0: '0 stars · No assertion criteria provided',
  },
  de: {
    4: '4 Sterne · Klinische Leitlinie',
    3: '3 Sterne · Expertenpanel geprüft',
    2: '2 Sterne · Mehrere Einreicher, ohne Konflikte',
    1: '1 Stern · Einzelner Einreicher / Kriterien vorhanden',
    0: '0 Sterne · Keine Bewertungskriterien',
  },
  fr: {
    4: '4 étoiles · Recommandation pratique',
    3: "3 étoiles · Revu par panel d'experts",
    2: '2 étoiles · Soumetteurs multiples, sans conflit',
    1: '1 étoile · Soumetteur unique / critères fournis',
    0: '0 étoile · Aucun critère fourni',
  },
  it: {
    4: '4 stelle · Linea guida clinica',
    3: '3 stelle · Revisionato da panel di esperti',
    2: '2 stelle · Più laboratori, senza conflitti',
    1: '1 stella · Singolo laboratorio / criteri forniti',
    0: '0 stelle · Nessun criterio fornito',
  },
  es: {
    4: '4 estrellas · Guía práctica',
    3: '3 estrellas · Revisado por panel de expertos',
    2: '2 estrellas · Múltiples laboratorios sin conflicto',
    1: '1 estrella · Un remitente / criterios proporcionados',
    0: '0 estrellas · Sin criterios de evaluación',
  },
  pt: {
    4: '4 estrelas · Diretriz clínica',
    3: '3 estrelas · Revisto por painel de peritos',
    2: '2 estrelas · Múltiplos laboratórios, sem conflito',
    1: '1 estrela · Submissor único / critérios fornecidos',
    0: '0 estrelas · Sem critérios fornecidos',
  },
};

export function localizeReviewStrength(result: VariantAnnotationResult, lang: Language): string {
  const raw = result.reviewStrengthLabel || '';
  if (!raw) return raw;

  if (result.category === 'franklin') {
    if (/Sin criterios ACMG disparados|Sin criterios ACMG automáticos|No automated ACMG criteria|No ACMG criteria triggered/i.test(raw)) {
      const noCriteria: Record<Language, string> = {
        en: 'No ACMG criteria triggered',
        de: 'Keine ACMG-Kriterien ausgelöst',
        fr: 'Aucun critère ACMG déclenché',
        it: 'Nessun criterio ACMG attivato',
        es: 'Sin criterios ACMG automáticos',
        pt: 'Nenhum critério ACMG ativado',
      };
      return noCriteria[lang];
    }
    if (lang === 'es') return raw;
    return raw.replace(/^Criterios:\s*/i, `${UI_TRANSLATIONS[lang].results.criteriaPrefix}: `);
  }
  if (lang === 'es') return raw;

  if (typeof result.reviewStars === 'number' && result.reviewStars in REVIEW_STRENGTH_BY_STARS[lang]) {
    return REVIEW_STRENGTH_BY_STARS[lang][result.reviewStars];
  }

  if (result.reviewStatusEn && lang === 'en') {
    const stars = result.reviewStars ?? 0;
    const starText = stars === 1 ? '1 star' : `${stars} stars`;
    return `${starText} · ${result.reviewStatusEn}`;
  }
  return raw;
}

export function localizeSourceLabel(label: string, lang: Language): string {
  if (lang === 'es' || !label) return label;
  const labels: Record<Language, { noMatch: string; notFound: string; error: string }> = {
    en: { noMatch: 'No transcript match', notFound: 'Not found', error: 'Error' },
    de: { noMatch: 'Keine Transkript-Übereinstimmung', notFound: 'Nicht gefunden', error: 'Fehler' },
    fr: { noMatch: 'Aucune concordance de transcrit', notFound: 'Non trouvé', error: 'Erreur' },
    it: { noMatch: 'Nessuna corrispondenza trascritto', notFound: 'Non trovata', error: 'Errore' },
    es: { noMatch: label, notFound: label, error: label },
    pt: { noMatch: 'Sem correspondência de transcrito', notFound: 'Não encontrada', error: 'Erro' },
  };
  if (/Sin coincidencia de tránscrito/i.test(label)) return labels[lang].noMatch;
  if (/No encontrada/i.test(label)) return labels[lang].notFound;
  if (/Error/i.test(label) && !/ClinVar|Franklin/i.test(label)) return labels[lang].error;
  return label;
}

export function localizeHistorySource(source: string, lang: Language): string {
  if (lang === 'es') return source;
  if (source === 'Caché' || source === 'Caché local') {
    return UI_TRANSLATIONS[lang].results.localCache;
  }
  return localizeSourceLabel(source, lang);
}

export function localizeAcmgDirection(direction: string, lang: Language): string {
  if (lang === 'es') return direction;
  if (direction === 'Patogénico') {
    return { en: 'Pathogenic', de: 'Pathogen', fr: 'Pathogène', it: 'Patogenico', es: direction, pt: 'Patogénico' }[lang];
  }
  if (direction === 'Benigno') {
    return { en: 'Benign', de: 'Benigne', fr: 'Bénin', it: 'Benigno', es: direction, pt: 'Benigno' }[lang];
  }
  return direction;
}

export function localizeAcmgStrength(strength: string, lang: Language): string {
  if (lang === 'es') return strength;
  const table: Record<string, Record<Language, string>> = {
    'Muy Fuerte': { en: 'Very Strong', de: 'Sehr stark', fr: 'Très fort', it: 'Molto forte', es: 'Muy Fuerte', pt: 'Muito Forte' },
    'Muy fuerte': { en: 'Very Strong', de: 'Sehr stark', fr: 'Très fort', it: 'Molto forte', es: 'Muy fuerte', pt: 'Muito Forte' },
    Fuerte: { en: 'Strong', de: 'Stark', fr: 'Fort', it: 'Forte', es: 'Fuerte', pt: 'Forte' },
    Moderado: { en: 'Moderate', de: 'Moderat', fr: 'Modéré', it: 'Moderato', es: 'Moderado', pt: 'Moderado' },
    Soporte: { en: 'Supporting', de: 'Unterstützend', fr: 'Support', it: 'Di supporto', es: 'Soporte', pt: 'Suporte' },
    'Stand-Alone': { en: 'Stand-Alone', de: 'Eigenständig', fr: 'Autonome', it: 'Autonomo', es: 'Stand-Alone', pt: 'Isolado' },
    Independiente: { en: 'Stand-Alone', de: 'Eigenständig', fr: 'Autonome', it: 'Autonomo', es: 'Independiente', pt: 'Isolado' },
  };
  return table[strength]?.[lang] || strength;
}

export function localizeBackendNote(note: string, lang: Language): string {
  if (!note) return note;
  const replacements: Record<Language, { intronFail: string; exonStart: string; exonEnd: string; proteinCheck: string; codonFail: string; refFail: string }> = {
    en: {
      intronFail: 'No gene transcript matched the exon boundary and reference nucleotide.',
      exonStart: 'exon start',
      exonEnd: 'exon end',
      proteinCheck: 'Protein check',
      codonFail: 'Mathematical inconsistency between codon and nucleotide (HGVSp vs HGVSc)',
      refFail: 'No gene transcript matched the indicated reference nucleotide.',
    },
    de: {
      intronFail: 'Kein Gentranskript entsprach Exongrenze und Referenz-Nukleotid.',
      exonStart: 'Exonanfang',
      exonEnd: 'Exonende',
      proteinCheck: 'Proteinprüfung',
      codonFail: 'Mathematische Inkonsistenz zwischen Codon und Nukleotid (HGVSp vs. HGVSc)',
      refFail: 'Kein Gentranskript entsprach dem angegebenen Referenz-Nukleotid.',
    },
    fr: {
      intronFail: 'Aucun transcrit du gène ne correspond à la jonction exonique et au nucléotide réf.',
      exonStart: "début d'exon",
      exonEnd: "fin d'exon",
      proteinCheck: 'Vérification protéique',
      codonFail: 'Incohérence mathématique entre codon et nucléotide (HGVSp vs HGVSc)',
      refFail: 'Aucun transcrit du gène ne correspond au nucléotide de référence indiqué.',
    },
    it: {
      intronFail: 'Nessun trascritto del gene corrisponde al confine esonico e al nucleotide ref.',
      exonStart: 'inizio esone',
      exonEnd: 'fine esone',
      proteinCheck: 'Verifica proteica',
      codonFail: 'Incoerenza matematica tra codone e nucleotide (HGVSp vs HGVSc)',
      refFail: 'Nessun trascritto del gene corrisponde al nucleotide di riferimento indicato.',
    },
    es: {
      intronFail: note,
      exonStart: 'inicio de exón',
      exonEnd: 'final de exón',
      proteinCheck: 'Verificación proteica',
      codonFail: 'Inconsistencia matemática entre codón y nucleótido (HGVSp vs HGVSc)',
      refFail: note,
    },
    pt: {
      intronFail: 'Nenhum transcrito do gene correspondeu ao limite exónico e ao nucleótido ref.',
      exonStart: 'início de exão',
      exonEnd: 'fim de exão',
      proteinCheck: 'Verificação proteica',
      codonFail: 'Inconsistência matemática entre codão e nucleótido (HGVSp vs HGVSc)',
      refFail: 'Nenhum transcrito do gene correspondeu ao nucleótido de referência indicado.',
    },
  };

  if (
    /Mathematical inconsistency between codon and nucleotide|Inconsistencia matemática entre codón y nucleótido|1ª verificación de seguridad|FALLO_POSICION_CODON|3n-2|3\*n/i.test(
      note
    )
  ) {
    return replacements[lang].codonFail;
  }
  if (lang === 'es') return note;
  if (/Ningún tránscrito.*nucleótido de referencia/i.test(note)) {
    return replacements[lang].refFail;
  }
  return note
    .replace(/Ningún tránscrito del gen cumplió borde de exón y nucleótido de referencia\.?/gi, replacements[lang].intronFail)
    .replace(/inicio de exón/gi, replacements[lang].exonStart)
    .replace(/final de exón/gi, replacements[lang].exonEnd)
    .replace(/Verificación proteica/gi, replacements[lang].proteinCheck);
}
