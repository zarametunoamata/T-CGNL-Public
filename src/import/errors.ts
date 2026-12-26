import type { CgnldImportError, CgnldImportErrorCode } from './model'

export class CgnldImportIssue extends Error {
  readonly detail: CgnldImportError

  constructor(
    code: CgnldImportErrorCode,
    message: string,
    details: Omit<CgnldImportError, 'code' | 'message'> = {},
  ) {
    super(message)
    this.name = 'CgnldImportIssue'
    this.detail = Object.freeze({ code, message, ...details })
  }
}

export function importIssue(
  code: CgnldImportErrorCode,
  message: string,
  details?: Omit<CgnldImportError, 'code' | 'message'>,
): never {
  throw new CgnldImportIssue(code, message, details)
}
