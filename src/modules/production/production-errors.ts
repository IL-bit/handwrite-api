import { HttpException } from '@nestjs/common';

const CODE_PATTERN = /^[A-Z0-9_]{1,64}$/;

/**
 * Stable, operator-visible code for a production/compilation failure:
 * an explicit `{ code }` response wins, then an already-coded message
 * (`WORKSPACE_OUT_OF_BOUNDS`), otherwise the message is turned into
 * UPPER_SNAKE (`Tool mapping is required for MAIN_TEXT` →
 * `TOOL_MAPPING_IS_REQUIRED_FOR_MAIN_TEXT`).
 */
export function productionErrorCode(error: unknown): string {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    if (
      typeof response === 'object' &&
      response !== null &&
      'code' in response &&
      typeof response.code === 'string' &&
      CODE_PATTERN.test(response.code)
    ) {
      return response.code;
    }
  }
  if (!(error instanceof Error)) return 'PRODUCTION_FAILED';
  if (CODE_PATTERN.test(error.message)) return error.message;
  const head = error.message.split(':')[0] ?? error.message;
  const slug = head
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase()
    .slice(0, 64)
    .replace(/_+$/g, '');
  return slug.length === 0 ? 'PRODUCTION_FAILED' : slug;
}

/** Human-readable detail (message after the code), safe to show to admins. */
export function productionErrorDetail(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  if (CODE_PATTERN.test(error.message)) return null;
  return error.message.slice(0, 500);
}

/**
 * Precondition failures (bad order/catalog state) are not retried: they
 * will not resolve by themselves and need an administrator.
 */
export function isPreconditionFailure(error: unknown): boolean {
  return error instanceof HttpException && error.getStatus() < 500;
}

const FAILURE_HINTS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /^WORKSPACE_OUT_OF_BOUNDS/u,
    'Текст выходит за рабочее поле плоттера — проверьте workspace и размещение листа в профиле.',
  ],
  [
    /^FORBIDDEN_ZONE_INTERSECTION/u,
    'Текст попадает в запрещённую зону (зажимы) — проверьте поля документа и forbiddenZones профиля.',
  ],
  [
    /^(UNSUPPORTED_MEDIA_PLACEMENT|UNVERIFIED_MEDIA_PLACEMENT)/u,
    'В профиле плоттера нет проверенного размещения для носителя заказа.',
  ],
  [
    /^MEDIA_PLACEMENT_DOES_NOT_MATCH_PAGE_SIZE/u,
    'Размер страницы заказа не совпадает с размером листа в профиле плоттера.',
  ],
  [
    /^(VERIFIED_PLOTTER_PROFILE_IS_REQUIRED|NO_MATCHING_VERIFIED_PROFILE)/u,
    'Нет проверенного профиля плоттера для этого носителя.',
  ],
  [
    /^MULTIPLE_MATCHING_PROFILES/u,
    'Подходит несколько профилей — создайте NC вручную, выбрав профиль.',
  ],
  [
    /^PLOTTER_PROFILE_CHECKSUM_MISMATCH/u,
    'Профиль плоттера изменился — создайте NC заново.',
  ],
  [
    /^(TOOL_MAPPING_IS_REQUIRED|TOOL_METADATA_IS_INCOMPLETE|INVALID_TOOL_CODE)/u,
    'Не настроены инструменты (ручки) для слоёв документа — проверьте каталог инструментов.',
  ],
  [
    /^HANDWRITING_NOT_READY/u,
    'Почерк заказа ещё не проверен — производство начнётся после активации шрифта.',
  ],
  [
    /^(COMPLETED_COMPILATION_IS_REQUIRED|COMPILATION_HAS_NO_PRINTABLE_LAYERS)/u,
    'Нет готовой компиляции документа — запустите компиляцию заново.',
  ],
  [
    /^(GCODE_|INVALID_GCODE|FINAL_PEN_NOT_UP|INVALID_TOOLPATH)/u,
    'Сгенерированный G-code не прошёл проверку — нужна помощь разработчика.',
  ],
];

/** Short Russian explanation of a production failure code for the admin. */
export function describeProductionFailure(
  code: string | null | undefined,
): string | null {
  if (code === null || code === undefined) return null;
  return FAILURE_HINTS.find(([pattern]) => pattern.test(code))?.[1] ?? null;
}

const MARK_READY_CONFLICTS: Record<string, string> = {
  'Production job must be in work first':
    'Сначала переведите задание в работу («▶️ В работу»).',
  'Production job was changed':
    'Задание уже изменилось — экран обновлён, проверьте статус и нажмите ещё раз.',
  'Active production run is required':
    'Нет активного запуска — переведите задание в работу заново.',
  'Plotter agent is printing this job':
    'Задание сейчас печатает плоттер-агент — дождитесь окончания или прервите печать.',
  'Production run has a failed operation':
    'В запуске есть операция с ошибкой — задание нельзя отметить готовым.',
  'Production state was changed':
    'Задание изменилось одновременно с нажатием — обновите экран и попробуйте ещё раз.',
};

/** Operator-facing text for a «✅ Готово» conflict. */
export function describeMarkReadyConflict(message: string): string {
  return (
    MARK_READY_CONFLICTS[message] ?? 'Не удалось отметить задание готовым.'
  );
}
