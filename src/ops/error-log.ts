// Error log: unexpected exceptions, Discord timeouts, external API failures and background job
// failures are stored for /오류로그. User mistakes (DomainError such as "이미 등록된 캐릭터") are not.
// Nothing user-identifying is stored: no user id, no typed input. Long token-like strings are masked.
import { DomainError, discordCode } from '../core/errors.ts';
import type { Repository } from '../store/repository.ts';
import type { Clock, Db } from '../core/types.ts';

export type ErrorKind='error'|'timeout'|'external'|'background'|'slow';
export const ERROR_KINDS: Record<ErrorKind,string>={error:'오류',timeout:'시간 초과',external:'외부 API',background:'백그라운드',slow:'지연'};
export const ERROR_TTL=30*86400_000,ERROR_MAX=2000;
/** The same failure repeating within this window is counted on one row instead of flooding the log. */
const REPEAT_WINDOW=10*60_000;
/** Discord acknowledges an interaction only within 3 seconds; slower first replies risk "상호작용 실패". */
export const ACK_WARN_MS=2500,SLOW_MS=10_000;

export interface ErrorEntry {
  id: number; at: number; lastAt: number; count: number; kind: ErrorKind; source: string;
  code: string|null; message: string; stack: string|null; action: string|null;
  guildId: string|null; threadId: string|null; durationMs: number|null;
}
export interface ReportContext { kind?: ErrorKind; action?: string|null; guildId?: string|null; threadId?: string|null; durationMs?: number|null }

const EXTERNAL=/^(NEXON_|OPENAPI|KEY_DECRYPT|KEY_CONFIG)/;
const TIMEOUT_CODES=new Set([10062,40060]);
const mask=(text: string)=>text.replace(/[A-Za-z0-9+/_=-]{32,}/g,'[masked]');

/** Code, short message and the top of the stack, with paths shortened and secrets masked. */
export function describe(error: unknown): {code: string|null; message: string; stack: string|null; name: string} {
  const e=(typeof error==='object'&&error!==null?error:{message:String(error)}) as {name?: string; message?: string; stack?: string};
  const {code,status}=discordCode(error);
  const message=mask(String(e.message??e.name??'unknown')).replace(/\s+/g,' ').slice(0,300);
  const stack=typeof e.stack==='string'?mask(e.stack.split('\n').slice(1,6).map(l=>l.trim().replace(/\(?(file:\/\/)?[^\s(]*\/(src|scripts|node_modules)\//,'$2/').replace(/\)$/,'')).join('\n')).slice(0,800):null;
  return {code:code!=null?String(code):status!=null?`HTTP_${status}`:null,message,stack,name:e.name??'Error'};
}
/** Which log a failure belongs to, or null when it is an expected user-facing rule message. */
export function classify(error: unknown): ErrorKind|null {
  const {code}=discordCode(error);
  if(error instanceof DomainError) return EXTERNAL.test(error.code)?(error.code==='NEXON_NETWORK'?'timeout':'external'):null;
  if(TIMEOUT_CODES.has(Number(code))) return 'timeout';
  const name=(error as {name?: string})?.name;
  if(name==='AbortError'||name==='TimeoutError') return 'timeout';
  return 'error';
}

export class ErrorLog {
  db: Db;
  now: Clock;
  constructor(repository: Repository,now: Clock=()=>Date.now()) {
    this.db=repository.db;this.now=now;
    this.db.exec(`CREATE TABLE IF NOT EXISTS error_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, last_at INTEGER NOT NULL, count INTEGER NOT NULL DEFAULT 1,
      kind TEXT NOT NULL, source TEXT NOT NULL, code TEXT, message TEXT NOT NULL, stack TEXT, action TEXT,
      guild_id TEXT, thread_id TEXT, duration_ms INTEGER);
      CREATE INDEX IF NOT EXISTS error_logs_recent ON error_logs(last_at);`);
  }
  /** Stores one failure and returns its row id (an existing row when it is a recent repeat). */
  record(kind: ErrorKind,source: string,error: unknown,context: ReportContext={}): number {
    const d=describe(error),now=this.now();
    const repeat=this.db.prepare(`SELECT id FROM error_logs WHERE kind=? AND source=? AND code IS ? AND message=? AND action IS ? AND last_at>=? ORDER BY id DESC LIMIT 1`)
      .get(kind,source,d.code,d.message,context.action??null,now-REPEAT_WINDOW);
    if(repeat) {
      this.db.prepare('UPDATE error_logs SET count=count+1,last_at=?,duration_ms=COALESCE(?,duration_ms) WHERE id=?').run(now,context.durationMs??null,repeat.id);
      return Number(repeat.id);
    }
    return Number(this.db.prepare('INSERT INTO error_logs(at,last_at,kind,source,code,message,stack,action,guild_id,thread_id,duration_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(now,now,kind,source,d.code,d.message,d.stack,context.action??null,context.guildId??null,context.threadId??null,context.durationMs!=null?Math.round(context.durationMs):null).lastInsertRowid);
  }
  list({guildId,kind=null,page=0,size=10}: {guildId: string; kind?: ErrorKind|null; page?: number; size?: number}): {entries: ErrorEntry[]; page: number; pages: number; total: number} {
    // Rows without a guild (process-level failures) are shown to every server's managers of this bot.
    const where='(guild_id=? OR guild_id IS NULL)'+(kind?' AND kind=?':''),args=kind?[guildId,kind]:[guildId];
    const total=Number(this.db.prepare(`SELECT COUNT(*) n FROM error_logs WHERE ${where}`).get(...args).n);
    const pages=Math.max(1,Math.ceil(total/size)),current=Math.max(0,Math.min(Number.isSafeInteger(page)?page:0,pages-1));
    const rows=this.db.prepare(`SELECT * FROM error_logs WHERE ${where} ORDER BY last_at DESC,id DESC LIMIT ? OFFSET ?`).all(...args,size,current*size);
    return {entries:rows.map(toEntry),page:current,pages,total};
  }
  get(guildId: string,id: number): ErrorEntry|null {
    const row=this.db.prepare('SELECT * FROM error_logs WHERE id=? AND (guild_id=? OR guild_id IS NULL)').get(id,guildId);
    return row?toEntry(row):null;
  }
  /** Occurrences per kind in the last `since` ms, counting repeats. */
  counts(guildId: string,since=86400_000): Record<ErrorKind,number> {
    const result={error:0,timeout:0,external:0,background:0,slow:0};
    for(const r of this.db.prepare('SELECT kind,SUM(count) n FROM error_logs WHERE (guild_id=? OR guild_id IS NULL) AND last_at>=? GROUP BY kind').all(guildId,this.now()-since)) result[r.kind as ErrorKind]=Number(r.n);
    return result;
  }
  prune(): number {
    const old=Number(this.db.prepare('DELETE FROM error_logs WHERE last_at<?').run(this.now()-ERROR_TTL).changes);
    const extra=Number(this.db.prepare('DELETE FROM error_logs WHERE id NOT IN (SELECT id FROM error_logs ORDER BY id DESC LIMIT ?)').run(ERROR_MAX).changes);
    return old+extra;
  }
}
const toEntry=(r: any): ErrorEntry=>({id:Number(r.id),at:r.at,lastAt:r.last_at,count:r.count,kind:r.kind,source:r.source,code:r.code,message:r.message,stack:r.stack,action:r.action,guildId:r.guild_id,threadId:r.thread_id,durationMs:r.duration_ms});

// Process-wide sink so any module can report without threading the log through every constructor.
let sink: ErrorLog|null=null;
export function setErrorSink(log: ErrorLog|null): void {sink=log;}
/**
 * Prints the same short console line as before and stores the failure when it is worth keeping.
 * Returns the stored row id, or null. Never throws: a broken log must not break the bot.
 */
export function report(source: string,error: unknown,context: ReportContext={}): number|null {
  const d=describe(error);
  console.warn(`[${source}]`,d.code??d.name);
  const kind=context.kind??classify(error);
  if(!kind||!sink) return null;
  try {return sink.record(kind,source,error,context);} catch {return null;}
}
