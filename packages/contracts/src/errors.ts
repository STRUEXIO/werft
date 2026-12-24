/**
 * Uniform error contract (guideline, page 6): 400 invalid format · 401 not registered · 403 missing right · 404
 * not found (also deliberately for foreign tenants) · 409 version/potential conflict · 422 technically invalid
 * · 429 limitation.
 */
export const ERROR_CODES = [
  'bad_request',
  'unauthorized',
  'forbidden',
  'not_found',
  'version_conflict',
  'op_conflict',
  'unprocessable',
  'rate_limited',
  'setup_required',
  // P20: Share links with password
  'password_required',
  'password_wrong',
  // Briefing AF21: same file name – new version or own file must be explicitly selected
  'same_name',
  // ADR 0064: work has already emerged from the process – `current` calls it
  'already_derived',
  'transition_blocked',
  'list_status_mapping',
  /** ADR 0072: Time falls in time change (there is no / double) */
  'time_gap',
  'time_ambiguous',
  /** ADR 0083: confirmed booking overlaps with another (units/buffer of resource) */
  'resource_conflict',
  /** ADR 0112: derived work would be visible to more people than their occasion (list in other area) */
  'unsafe_target',
  /** ADR 0112: there is no list in the event area – create (`safeList: true`) or select area */
  'no_safe_list',
  /** ADR 0122: Project is archived – only read, restore by line */
  'project_archived',
  // 0.131: Preview and execution of the displacement deviates
  'plan_changed',
  // 0.131 (R03): Derivation would show more people than the occasion
  'wider_audience',
  /** ADR 0317: Form computing task missing, expired or already used – retrieve and resend */
  'challenge',
  'signed_in',
  /** F10 (ADR 0293): Jira unreachable, refused or unknown issue */
  'jira',
  /** F15 (ADR 0294): AI endpoint unreachable or refused */
  'ai',
  /** ADR 0303: form quota reached */
  'form_full',
  /** ADR 0363: external storage – connect first, sign in again, refused or unreachable */
  'drive_no_account',
  'drive_reauth',
  'drive_no_access',
  'drive_missing',
  'drive_unavailable',
  'internal',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorBody {
  code: ErrorCode;
  message: string;
  fieldErrors?: Record<string, string[]>;
  /** 409 version_conflict: the current status so that the client can show the conflict */
  current?: unknown;
  requestId?: string;
}
