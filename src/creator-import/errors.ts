import type { CgnlpImportError, CgnlpImportErrorCode } from './model'

export class CgnlpImportIssue extends Error {
  readonly detail: CgnlpImportError

  constructor(
    code: CgnlpImportErrorCode,
    message: string,
    details: Omit<CgnlpImportError, 'code' | 'message'> = {},
  ) {
    super(message)
    this.name = 'CgnlpImportIssue'
    this.detail = Object.freeze({ code, message, ...details })
  }
}

export function importIssue(
  code: CgnlpImportErrorCode,
  message: string,
  details?: Omit<CgnlpImportError, 'code' | 'message'>,
): never {
  throw new CgnlpImportIssue(code, message, details)
}
