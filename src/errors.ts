export class DomainError extends Error {
  code: string;
  constructor(message: string, code='INVALID_INPUT') { super(message); this.name='DomainError'; this.code=code; }
}
export function requireRule(condition: unknown, message: string, code?: string): asserts condition { if(!condition) throw new DomainError(message,code); }
/** Discord REST errors carry an HTTP status and a JSON error code; anything else reads as undefined. */
export const discordCode=(error: unknown): {status?: number; code?: number|string}=>(typeof error==='object'&&error!==null?error as {status?: number; code?: number|string}:{});
/** The `code` of a DomainError or Discord/Nexon error, if any. */
export const errorCode=(error: unknown): string|number|undefined=>discordCode(error).code;
