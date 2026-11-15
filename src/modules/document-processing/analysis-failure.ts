import { formatPaperSize } from './paper-size.js';

/** Failures caused by the environment: the same file may be analyzed again. */
export const RETRYABLE_ANALYSIS_FAILURES: ReadonlySet<string> = new Set([
  'DOCUMENT_ANALYSIS_TEMPORARY_ERROR',
  'DOCUMENT_JOB_LEASE_EXHAUSTED',
  'RENDERER_TIMEOUT',
  'RENDERER_UNAVAILABLE',
]);

export interface AnalysisFailureDescription {
  /** What is wrong with the file, for the client. */
  reason: string;
  /** What the client should do about it. */
  action: string;
  /** The same file may be analyzed again («🔄 Повторить анализ»). */
  retryable: boolean;
}

const DAMAGED: Omit<AnalysisFailureDescription, 'retryable'> = {
  reason: 'Файл повреждён или это не DOCX.',
  action: 'Сохраните документ заново через Word: «Сохранить как» → .docx.',
};
const TOO_COMPLEX: Omit<AnalysisFailureDescription, 'retryable'> = {
  reason: 'Документ слишком большой или сложный для анализа.',
  action:
    'Уменьшите число и размер изображений или разделите документ на части.',
};
const UNOPENABLE: Omit<AnalysisFailureDescription, 'retryable'> = {
  reason: 'Не удалось открыть документ.',
  action:
    'Уберите макросы и внедрённые объекты, сохраните DOCX заново и отправьте снова.',
};

const BY_CODE: Record<string, Omit<AnalysisFailureDescription, 'retryable'>> = {
  DOCX_INVALID_ZIP: DAMAGED,
  DOCX_CONTENT_TYPE_INVALID: DAMAGED,
  DOCX_DUPLICATE_ENTRY: DAMAGED,
  DOCX_RELATIONSHIP_INVALID: DAMAGED,
  DOCX_REQUIRED_PART_MISSING: DAMAGED,
  DOCX_UNSAFE_PATH: DAMAGED,
  DOCX_UNSAFE_XML: DAMAGED,
  DOCX_XML_INVALID: DAMAGED,
  INVALID_DOCX: DAMAGED,
  DOCX_ENCRYPTED: {
    reason: 'Документ защищён паролем.',
    action: 'Снимите пароль в Word и сохраните DOCX заново.',
  },
  DOCX_EXTERNAL_RELATIONSHIP: {
    reason:
      'Документ ссылается на внешние файлы (связанные объекты или шаблон).',
    action:
      'Удалите связи с внешними файлами или вставьте объекты в документ и сохраните заново.',
  },
  DOCX_TOO_MANY_ENTRIES: TOO_COMPLEX,
  DOCX_UNCOMPRESSED_LIMIT: TOO_COMPLEX,
  DOCX_COMPRESSION_RATIO: TOO_COMPLEX,
  DOCX_XML_PART_TOO_LARGE: TOO_COMPLEX,
  RENDERER_FAILED: UNOPENABLE,
  RENDERER_NO_OUTPUT: UNOPENABLE,
  RENDERER_INVALID_PDF: UNOPENABLE,
  RENDERER_OUTPUT_TOO_LARGE: TOO_COMPLEX,
  ANALYSIS_SUPERSEDED: {
    reason: 'Этот файл был заменён другим.',
    action: 'Откройте заказ, чтобы увидеть анализ актуального файла.',
  },
};

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function unsupportedPaper(paperSizes: unknown): AnalysisFailureDescription {
  const paper = Array.isArray(paperSizes)
    ? paperSizes.map(record).find((item) => item?.name === 'UNSUPPORTED')
    : undefined;
  const section =
    typeof paper?.section === 'number' ? ` (раздел ${paper.section})` : '';
  const width = typeof paper?.widthMm === 'number' ? paper.widthMm : 0;
  const height = typeof paper?.heightMm === 'number' ? paper.heightMm : 0;
  const reason =
    width > 0 && height > 0
      ? `Размер страницы ${formatPaperSize({ width, height })}${section} не поддерживается.`
      : `Не удалось определить размер страницы${section}.`;
  return {
    reason,
    action: 'Поставьте размер A4 или A3 в Word: «Макет» → «Размер».',
    retryable: false,
  };
}

/** Client text for a failed analysis, from its `failureCode`. */
export function describeAnalysisFailure(
  failureCode: string | null | undefined,
  paperSizes?: unknown,
): AnalysisFailureDescription {
  if (failureCode === 'UNSUPPORTED_PAPER_SIZE') {
    return unsupportedPaper(paperSizes);
  }
  if (
    failureCode !== null &&
    failureCode !== undefined &&
    RETRYABLE_ANALYSIS_FAILURES.has(failureCode)
  ) {
    return {
      reason: 'Временная ошибка при анализе — с файлом всё в порядке.',
      action: 'Нажмите «🔄 Повторить анализ» чуть позже.',
      retryable: true,
    };
  }
  const known =
    failureCode === null || failureCode === undefined
      ? undefined
      : BY_CODE[failureCode];
  return {
    ...(known ?? {
      reason: 'Документ не удалось проанализировать.',
      action:
        'Сохраните DOCX заново и загрузите его ещё раз. Если не поможет — напишите в поддержку.',
    }),
    retryable: false,
  };
}
