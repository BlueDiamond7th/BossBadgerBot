import { randomUUID } from 'node:crypto';
import { requireRule, errorCode } from './errors.ts';
import { report } from './error-log.ts';
import { kstDay } from './nexon.ts';
import type { Collected, NexonClient } from './nexon.ts';
import type { Repository } from './repository.ts';
import type { PartyService } from './service.ts';
import type { PersonalConnections } from './connections.ts';
import type { Character, Clock, Ctx, Row } from './types.ts';

export type SpecData=Collected['data'];
export interface SpecSnapshot extends SpecData { id: string; collectedAt: number; day: string }
export interface CharacterStats { power: string|null; level: number|null }
export interface SyncResult { cached?: boolean; stopped?: boolean }

const RETENTION_MS=29*86400_000;
const stable=(value: any): string=>JSON.stringify(value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,JSON.parse(stable(value[k]))])):value??null);
export function specChanges(previous: SpecData|null|undefined,current: SpecData): string[] {
  if(!previous) return ['첫 기록이에요. 다음 수집부터 변화를 비교해요.'];
  const lines: string[]=[];
  for(const [key,label] of [['level','레벨'],['combatPower','전투력']] as const) if(previous[key]!==current[key]) {
    const diff=BigInt(current[key])-BigInt(previous[key]);
    lines.push(`${label}: ${previous[key]} → ${current[key]} (${diff>=0n?'+':''}${diff})`);
  }
  for(const slot of new Set([...Object.keys(previous.equipment),...Object.keys(current.equipment)])) {
    const before=previous.equipment[slot],after=current.equipment[slot];
    if(stable(before)===stable(after)) continue;
    if(!before||!after||before.item_name!==after.item_name) lines.push(`${slot}: ${before?.item_name??'미착용'} → ${after?.item_name??'미착용'}`);
    if(before&&after) for(const key of new Set([...Object.keys(before),...Object.keys(after)])) {
      if(key==='item_name'||stable(before[key])===stable(after[key])) continue;
      const labels: Record<string,string>={starforce:'스타포스',potential_option_grade:'잠재 등급',additional_potential_option_grade:'에디셔널 등급',potential_option_1:'잠재 1',potential_option_2:'잠재 2',potential_option_3:'잠재 3',additional_potential_option_1:'에디 1',additional_potential_option_2:'에디 2',additional_potential_option_3:'에디 3',item_total_option:'최종 옵션',item_add_option:'추가 옵션'};
      const label=labels[key]??key;
      if(typeof before[key]==='object'||typeof after[key]==='object') {
        for(const field of new Set([...Object.keys(before[key]??{}),...Object.keys(after[key]??{})])) if(stable(before[key]?.[field])!==stable(after[key]?.[field])) lines.push(`${slot} ${label} ${field}: ${before[key]?.[field]??'-'} → ${after[key]?.[field]??'-'}`);
      } else lines.push(`${slot} ${label}: ${before[key]??'-'} → ${after[key]??'-'}`);
    }
  }
  for(const grade of new Set([...Object.keys(previous.skills),...Object.keys(current.skills)])) {
    // Missing sections mean unavailable data, never zero levels or removed skills.
    if(previous.unavailable?.includes(grade)||current.unavailable?.includes(grade)||!current.skills[grade]) continue;
    for(const name of new Set([...Object.keys(previous.skills[grade]??{}),...Object.keys(current.skills[grade])])) {
      const before=previous.skills[grade]?.[name],after=current.skills[grade][name];
      if(before!==after) lines.push(`${grade}차 ${name}: ${before??'미등록'} → ${after??'미등록'}`);
    }
  }
  return lines.length?lines:['비교 가능한 항목의 변화가 없어요.'];
}

export class SpecTracker {
  repo: Repository;
  service: PartyService;
  /** Shared operator key client; null when only personal keys are used. */
  api: NexonClient|null;
  connections: PersonalConnections|null;
  now: Clock;
  inflight: Map<string,Promise<SyncResult>>;
  stopped: boolean;
  constructor({repository,service,api=null,connections=null,now=()=>Date.now()}: {repository: Repository; service: PartyService; api?: NexonClient|null; connections?: PersonalConnections|null; now?: Clock}) {
    this.repo=repository;this.service=service;this.api=api;this.connections=connections;this.now=now;this.inflight=new Map();this.stopped=false;
    repository.db.exec(`CREATE TABLE IF NOT EXISTS spec_profiles (
      guild_id TEXT NOT NULL, thread_id TEXT NOT NULL, character_id TEXT NOT NULL, ocid TEXT NOT NULL,
      PRIMARY KEY(guild_id,thread_id,character_id));
      CREATE TABLE IF NOT EXISTS spec_snapshots (
      id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, thread_id TEXT NOT NULL, character_id TEXT NOT NULL,
      collected_at INTEGER NOT NULL, day TEXT NOT NULL, data_json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS spec_history ON spec_snapshots(guild_id,thread_id,character_id,collected_at);
      CREATE TABLE IF NOT EXISTS spec_manual (
      id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, thread_id TEXT NOT NULL, character_id TEXT NOT NULL,
      recorded_at INTEGER NOT NULL, value REAL NOT NULL, metric TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS nexon_budget(day TEXT PRIMARY KEY, calls INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS scheduler_snapshots (
      guild_id TEXT NOT NULL,thread_id TEXT NOT NULL,character_id TEXT NOT NULL,
      day TEXT NOT NULL,collected_at INTEGER NOT NULL,data_json TEXT NOT NULL,
      PRIMARY KEY(guild_id,thread_id,character_id,day));`);
  }
  reserve(limit=900): boolean {
    const day=kstDay(this.now());
    return this.repo.db.prepare(`INSERT INTO nexon_budget(day,calls) VALUES(?,1)
      ON CONFLICT(day) DO UPDATE SET calls=calls+1 WHERE calls<?`).run(day,limit).changes>0;
  }
  character(ctx: Ctx,id: string,owner=false): Character {
    const c=this.service.snapshot(ctx).characters.find(c=>c.id===id&&c.active);
    requireRule(c,'현재 등록된 캐릭터를 선택해 주세요.','NOT_FOUND');
    if(owner) requireRule(c.ownerId===ctx.userId,'본인이 등록한 캐릭터만 갱신하거나 환산을 기록할 수 있어요.','FORBIDDEN');
    return c;
  }
  history(ctx: Ctx,id: string): SpecSnapshot[] {
    this.character(ctx,id);this.prune();
    return (this.repo.db.prepare('SELECT * FROM spec_snapshots WHERE guild_id=? AND thread_id=? AND character_id=? ORDER BY collected_at DESC,rowid DESC LIMIT 100').all(ctx.guildId,ctx.threadId,id) as Row[]).map(row=>({...JSON.parse(row.data_json),id:row.id,collectedAt:row.collected_at,day:row.day}));
  }
  manualHistory(ctx: Ctx,id: string): Row[] {
    this.character(ctx,id);
    return this.repo.db.prepare('SELECT value,metric,recorded_at FROM spec_manual WHERE guild_id=? AND thread_id=? AND character_id=? ORDER BY recorded_at DESC,rowid DESC LIMIT 30').all(ctx.guildId,ctx.threadId,id) as Row[];
  }
  recordManual(ctx: Ctx,id: string,value: number,metric: string,rid: string): void {
    this.character(ctx,id,true);
    requireRule(Number.isFinite(value)&&value>0&&value<=1e9,'환산 수치를 양수로 입력해 주세요. 만 단위가 아닌 표시된 숫자를 그대로 입력해 주세요.');
    requireRule(['주스탯','헥사'].includes(metric),'환산 종류를 선택해 주세요.');
    this.repo.db.prepare('INSERT OR IGNORE INTO spec_manual VALUES(?,?,?,?,?,?,?)').run(rid,ctx.guildId,ctx.threadId,id,this.now(),value,metric);
  }
  async sync(ctx: Ctx,id: string,{automatic=false}={}): Promise<SyncResult> {
    const c=this.character(ctx,id,!automatic),key=`${ctx.guildId}:${ctx.threadId}:${id}`;
    requireRule(!this.stopped,'봇이 종료 중이에요. 잠시 후 다시 시도해 주세요.');
    const running=this.inflight.get(key);if(running) return running;
    const session=this.connections?.session(ctx,c);
    const history=this.history(ctx,id),latest=history[0];
    if(automatic&&latest?.day===kstDay(this.now())) return {cached:true};
    const work=(async(): Promise<SyncResult>=>{
      const profile=this.repo.db.prepare('SELECT ocid FROM spec_profiles WHERE guild_id=? AND thread_id=? AND character_id=?').get(ctx.guildId,ctx.threadId,id) as Row|undefined;
      const result=await (session?.api??this.api)!.collect(c.name,session?.ocid??profile?.ocid);
      session?.assertCurrent();
      if(this.stopped) return {stopped:true};
      // The character may have been renamed or unregistered while requests were pending.
      const current=this.character(ctx,id,!automatic);
      requireRule(current.name===c.name,'수집 중 캐릭터 이름이 변경됐어요. 다시 갱신해 주세요.','STALE');
      const now=this.now(),snapshotId=randomUUID();
      const db=this.repo.db;db.exec('BEGIN IMMEDIATE');
      try {
        const state=this.service.snapshot(ctx),target=state.characters.find(x=>x.id===id);
        requireRule(!state.characters.some(x=>x.active&&x.id!==id&&x.name.toLocaleLowerCase()===result.profile.name.toLocaleLowerCase()&&(!x.world||x.world===result.profile.world)),'API 정보와 중복되는 등록 캐릭터가 있어요. 기존 등록을 확인해 주세요.','DUPLICATE');
        Object.assign(target!,result.profile,{apiLinked:true});
        db.prepare('UPDATE workspaces SET state_json=?,revision=revision+1 WHERE guild_id=? AND thread_id=?').run(JSON.stringify(state),ctx.guildId,ctx.threadId);
        if(!session) db.prepare('INSERT INTO spec_profiles VALUES(?,?,?,?) ON CONFLICT(guild_id,thread_id,character_id) DO UPDATE SET ocid=excluded.ocid').run(ctx.guildId,ctx.threadId,id,result.ocid);
        db.prepare('INSERT INTO spec_snapshots VALUES(?,?,?,?,?,?,?)').run(snapshotId,ctx.guildId,ctx.threadId,id,now,kstDay(now),JSON.stringify(result.data));
        db.exec('COMMIT');
      } catch(error) {db.exec('ROLLBACK');throw error;}
      return {cached:false};
    })();
    this.inflight.set(key,work);
    try {return await work;} finally {this.inflight.delete(key);}
  }
  schedulerHistory(ctx: Ctx,id: string): Row[] {
    this.character(ctx,id,true);this.prune();
    return (this.repo.db.prepare('SELECT * FROM scheduler_snapshots WHERE guild_id=? AND thread_id=? AND character_id=? ORDER BY day DESC LIMIT 14').all(ctx.guildId,ctx.threadId,id) as Row[]).map(row=>({...JSON.parse(row.data_json),collectedAt:row.collected_at}));
  }
  async syncScheduler(ctx: Ctx,id: string,{automatic=false}={}): Promise<SyncResult> {
    const c=this.character(ctx,id,true);
    requireRule(this.connections,'개인 API 키를 먼저 연결해 주세요.','KEY_MISSING');
    requireRule(!this.stopped,'봇이 종료 중이에요.');
    const session=this.connections.session(ctx,c),key=`scheduler:${ctx.guildId}:${ctx.threadId}:${id}`;
    const running=this.inflight.get(key);if(running)return running;
    const latest=this.schedulerHistory(ctx,id)[0];
    if(latest&&latest.date===kstDay(this.now())&&this.now()-latest.collectedAt<(automatic?3600_000:5*60_000))return {cached:true};
    const work=(async(): Promise<SyncResult>=>{
      const result=await session.api.scheduler(session.ocid);session.assertCurrent();
      if(this.stopped)return {stopped:true};
      this.character(ctx,id,true);
      this.repo.db.prepare('INSERT INTO scheduler_snapshots VALUES(?,?,?,?,?,?) ON CONFLICT(guild_id,thread_id,character_id,day) DO UPDATE SET collected_at=excluded.collected_at,data_json=excluded.data_json').run(ctx.guildId,ctx.threadId,id,result.date,this.now(),JSON.stringify(result));
      return {cached:false};
    })();
    this.inflight.set(key,work);
    try {return await work;} finally {this.inflight.delete(key);}
  }
  // Latest stored combat power per character for list views; never calls the API.
  // Spec snapshots win; the selection-screen cache covers characters without a spec snapshot yet.
  latestPowers(ctx: Ctx,ids: string[]): Map<string,string> {
    const result=new Map<string,string>();if(!ids.length) return result;
    const marks=ids.map(()=>'?').join(',');
    for(const row of this.repo.db.prepare(`SELECT character_id,json_extract(data_json,'$.combatPower') AS power,MAX(collected_at) FROM spec_snapshots
      WHERE guild_id=? AND thread_id=? AND character_id IN (${marks}) GROUP BY character_id`).all(ctx.guildId,ctx.threadId,...ids) as Row[]) if(row.power!=null) result.set(row.character_id,String(row.power));
    const missing=ids.filter(id=>!result.has(id));
    if(missing.length&&this.repo.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='personal_selection_power'").get()) {
      for(const row of this.repo.db.prepare(`SELECT c.character_id,p.combat_power FROM personal_characters c JOIN personal_selection_power p
        ON p.guild_id=c.guild_id AND p.thread_id=c.thread_id AND p.user_id=c.user_id AND p.identity_hash=c.identity_hash
        WHERE c.guild_id=? AND c.thread_id=? AND c.character_id IN (${missing.map(()=>'?').join(',')})`).all(ctx.guildId,ctx.threadId,...missing) as Row[]) result.set(row.character_id,row.combat_power);
    }
    return result;
  }
  // Latest stored level and combat power per character; never calls the API.
  // Level falls back to the connected account's candidate list (one decrypt per owner).
  latestStats(ctx: Ctx,ids: string[]): Map<string,CharacterStats> {
    const powers=this.latestPowers(ctx,ids),result=new Map<string,CharacterStats>(ids.map(id=>[id,{power:powers.get(id)??null,level:null}]));
    if(!ids.length) return result;
    for(const row of this.repo.db.prepare(`SELECT character_id,json_extract(data_json,'$.level') AS level,MAX(collected_at) FROM spec_snapshots
      WHERE guild_id=? AND thread_id=? AND character_id IN (${ids.map(()=>'?').join(',')}) GROUP BY character_id`).all(ctx.guildId,ctx.threadId,...ids) as Row[]) if(Number.isInteger(row.level)) result.get(row.character_id)!.level=row.level;
    const missing=ids.filter(id=>result.get(id)!.level==null);
    const connections=this.connections;
    if(missing.length&&connections?.vault?.configured) {
      const bindings=this.repo.db.prepare(`SELECT character_id,user_id,identity_hash FROM personal_characters WHERE guild_id=? AND thread_id=? AND character_id IN (${missing.map(()=>'?').join(',')})`).all(ctx.guildId,ctx.threadId,...missing) as Row[];
      for(const owner of new Set<string>(bindings.map(b=>b.user_id))) {
        try {
          const levels=new Map(connections.candidates({...ctx,userId:owner}).map(c=>[connections.vault.fingerprint(c.ocid),c.level]));
          for(const b of bindings.filter(b=>b.user_id===owner)) if(Number.isInteger(levels.get(b.identity_hash))) result.get(b.character_id)!.level=levels.get(b.identity_hash)!;
        } catch {/* An unreadable candidate list only hides the level. */}
      }
    }
    return result;
  }
  prune(): void {
    this.repo.db.prepare('DELETE FROM scheduler_snapshots WHERE day<?').run(kstDay(this.now()-13*86400_000));
    this.repo.db.prepare('DELETE FROM spec_snapshots WHERE collected_at<?').run(this.now()-RETENTION_MS);
    this.repo.db.prepare('DELETE FROM nexon_budget WHERE day<?').run(kstDay(this.now()-2*86400_000));
  }
  async sweep({guildId,canCollect=async()=>true,onUpdate=async()=>{}}: {guildId: string; canCollect?: (ctx: Ctx)=>Promise<boolean>; onUpdate?: (ctx: Ctx)=>Promise<unknown>}): Promise<void> {
    this.prune();
    const rows=this.repo.db.prepare('SELECT guild_id,thread_id,state_json FROM workspaces WHERE guild_id=?').all(guildId) as Row[];
    const targets: {ctx: Ctx; id: string}[]=[];
    for(const row of rows) for(const c of (JSON.parse(row.state_json).characters as Character[]).filter(c=>c.active)) targets.push({ctx:{guildId:row.guild_id,threadId:row.thread_id,userId:c.ownerId},id:c.id});
    // Collect scheduler state first so a large equipment import cannot consume its entire budget.
    for(const kind of this.connections?['scheduler','spec']:['spec']) for(const {ctx,id} of targets) {
      if(this.stopped) return;
      try {
        if(kind==='spec'&&this.history(ctx,id)[0]?.day===kstDay(this.now()))continue;
        if(this.connections&&(!this.connections.status(ctx).connected||!this.connections.isTracked(ctx,id)))continue;
        if(!await canCollect(ctx))continue;
        const result=kind==='scheduler'?await this.syncScheduler(ctx,id,{automatic:true}):await this.sync(ctx,id,{automatic:true});
        if(this.stopped)return;
        if(kind==='spec'&&!result.cached)await onUpdate(ctx);
      } catch(error) {
        report(`${kind}-sync`,error,{action:kind,guildId:ctx.guildId,threadId:ctx.threadId});
        if(!this.connections&&['NEXON_BUDGET','NEXON_CONFIG','OPENAPI00005','OPENAPI00007'].includes(String(errorCode(error))))return;
      }
    }
  }
  async stop(): Promise<void> {this.stopped=true;this.api?.close?.();await Promise.allSettled([...this.inflight.values()]);}
}
