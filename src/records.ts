import { requireRule } from './errors.ts';
import { kstDay } from './nexon.ts';
import { fromScheduler, priceKey, bossById, partyLimit } from './catalog.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Repository } from './repository.ts';
import type { PartyService } from './service.ts';
import type { SpecTracker } from './specs.ts';
import type { PersonalConnections } from './connections.ts';
import type { Character, Clock, Ctx, Prices, Row } from './types.ts';

export type Period='current'|'last';
export interface ClearedBoss { name: string; bossId: string|null; difficulty: string; monthly: boolean; partySize?: number }
export interface BossRecord {
  characterId: string; characterName: string; ownerId: string; period: Period|null; week: string; day: string;
  collectedAt: number; final: boolean; clearCount: number|null; clearLimit: number|null; cleared: ClearedBoss[];
}
/** A saved week in boss_history. `rev` counts party-size edits for optimistic locking. */
export interface SavedWeek { week: string; savedBy: string; savedAt: number; rev?: number; day: string; collectedAt: number; final: boolean; clearCount: number|null; clearLimit: number|null; cleared: ClearedBoss[]; characterId: string }
export interface WeekOption { week: string; saved: boolean; period: Period|null; data?: SavedWeek }

const DAY=86400_000;
// MapleStory weekly bosses reset on Thursday 00:00 KST. Returns that Thursday as YYYY-MM-DD.
export function weekStart(time: number): string {
  const kst=new Date(time+9*3600_000),since=(kst.getUTCDay()-4+7)%7;
  return new Date(Date.UTC(kst.getUTCFullYear(),kst.getUTCMonth(),kst.getUTCDate())-since*DAY).toISOString().slice(0,10);
}
export const addDays=(day: string,n: number): string=>new Date(Date.parse(`${day}T00:00:00Z`)+n*DAY).toISOString().slice(0,10);
const weekOfDay=(day: string)=>weekStart(Date.parse(`${day}T00:00:00+09:00`));

// Boss records reuse the scheduler snapshots that PersonalConnections/SpecTracker already collect.
// Reads come from that cache; only an explicit refresh (or an empty cache) calls the API with the owner's key.
export class BossRecords {
  db: DatabaseSync;
  service: PartyService;
  tracker: SpecTracker;
  connections: PersonalConnections|null;
  now: Clock;
  inflight: Map<string,Promise<{cached: boolean}>>;
  constructor({repository,service,tracker,connections,now=()=>Date.now()}: {repository: Repository; service: PartyService; tracker: SpecTracker; connections?: PersonalConnections|null; now?: Clock}) {
    this.db=repository.db;this.service=service;this.tracker=tracker;this.connections=connections??null;this.now=now;this.inflight=new Map();
    this.db.exec(`CREATE TABLE IF NOT EXISTS boss_history (
      guild_id TEXT NOT NULL, thread_id TEXT NOT NULL, character_id TEXT NOT NULL, week TEXT NOT NULL,
      data_json TEXT NOT NULL, saved_by TEXT NOT NULL, saved_at INTEGER NOT NULL,
      PRIMARY KEY(guild_id,thread_id,character_id,week));`);
  }
  // A viewer may see a character's records if they own it or have a character in the same active party.
  access(ctx: Ctx,characterId: string): Character {
    const s=this.service.snapshot(ctx),c=s.characters.find(c=>c.id===characterId&&c.active);
    requireRule(c,'현재 등록된 캐릭터를 선택해 주세요.','NOT_FOUND');
    if(c.ownerId!==ctx.userId) {
      const shared=s.parties.some(p=>!p.archived&&p.characterIds.includes(c.id)&&p.characterIds.some(id=>s.characters.find(x=>x.id===id)?.ownerId===ctx.userId));
      requireRule(shared,'같은 파티의 파티원 캐릭터 기록만 조회할 수 있어요.','FORBIDDEN');
    }
    return c;
  }
  range(period: Period|null): {from: string; to: string} {
    const thisWeek=weekStart(this.now());
    return period==='last'?{from:addDays(thisWeek,-7),to:addDays(thisWeek,-1)}:{from:thisWeek,to:kstDay(this.now())};
  }
  cached(ctx: Ctx,characterId: string,period: Period): BossRecord|null {
    const c=this.access(ctx,characterId),{from,to}=this.range(period);
    const row=this.db.prepare('SELECT day,collected_at,data_json FROM scheduler_snapshots WHERE guild_id=? AND thread_id=? AND character_id=? AND day BETWEEN ? AND ? ORDER BY day DESC LIMIT 1').get(ctx.guildId,ctx.threadId,characterId,from,to) as Row|undefined;
    return row?toRecord(c,period,row):null;
  }
  async refresh(ctx: Ctx,characterId: string,period: Period): Promise<{cached: boolean}> {
    const c=this.access(ctx,characterId),owner={...ctx,userId:c.ownerId};
    requireRule(this.connections?.status(owner).connected,c.ownerId===ctx.userId?'먼저 /캐릭터 연결로 내 API 키를 연결해 주세요.':'이 캐릭터의 등록자가 아직 API 키를 연결하지 않았어요.','KEY_MISSING');
    const key=`${ctx.guildId}:${ctx.threadId}:${characterId}:${period}`;
    const running=this.inflight.get(key);if(running) return running;
    const work=(async()=>{
      if(period!=='last') return {cached:Boolean((await this.tracker.syncScheduler(owner,characterId)).cached)};
      // A past day's data no longer changes, so one successful read for that day is final.
      const day=this.range('last').to,existing=this.db.prepare('SELECT data_json FROM scheduler_snapshots WHERE guild_id=? AND thread_id=? AND character_id=? AND day=?').get(ctx.guildId,ctx.threadId,characterId,day) as Row|undefined;
      if(existing&&JSON.parse(existing.data_json).final) return {cached:true};
      const session=this.connections!.session(ctx,c),result=await session.api.scheduler(session.ocid,day);
      session.assertCurrent();this.access(ctx,characterId);
      this.db.prepare('INSERT INTO scheduler_snapshots VALUES(?,?,?,?,?,?) ON CONFLICT(guild_id,thread_id,character_id,day) DO UPDATE SET collected_at=excluded.collected_at,data_json=excluded.data_json').run(ctx.guildId,ctx.threadId,characterId,result.date,this.now(),JSON.stringify({...result,final:result.date<kstDay(this.now())}));
      return {cached:false};
    })();
    this.inflight.set(key,work);
    try {return await work;} finally {this.inflight.delete(key);}
  }
  // Shows the cache; calls the API only when nothing is cached for that week.
  async view(ctx: Ctx,characterId: string,period: Period='current'): Promise<{record: BossRecord; fetched: boolean}> {
    const cached=this.cached(ctx,characterId,period);
    if(cached) return {record:cached,fetched:false};
    const result=await this.refresh(ctx,characterId,period);
    const record=this.cached(ctx,characterId,period);
    requireRule(record,'해당 주차의 스케줄러 기록을 찾지 못했어요. 게임 접속 여부와 API 제공 상태를 확인해 주세요.','NEXON_NO_SCHEDULER');
    return {record,fetched:!result.cached};
  }
  // History "저장" button: make sure the week is current (this week: 5-minute cache; last week: final record),
  // then save it directly. Falls back to the cache when the owner has no API connection.
  async saveLatest(ctx: Ctx,characterId: string,period: Period): Promise<{record: BossRecord; fetched: boolean}> {
    this.access(ctx,characterId);let fetched=false;
    try {fetched=!(await this.refresh(ctx,characterId,period)).cached;}
    catch(error) {if((error as {code?: string}).code!=='KEY_MISSING'||!this.cached(ctx,characterId,period)) throw error;}
    const record=this.cached(ctx,characterId,period);
    requireRule(record,'해당 주차의 스케줄러 기록을 찾지 못했어요. 게임 접속 여부와 API 제공 상태를 확인해 주세요.','NEXON_NO_SCHEDULER');
    return {record:this.save(ctx,characterId,record.day,record.collectedAt),fetched};
  }
  save(ctx: Ctx,characterId: string,day: string,collectedAt: number): BossRecord {
    const c=this.access(ctx,characterId);
    const row=this.db.prepare('SELECT day,collected_at,data_json FROM scheduler_snapshots WHERE guild_id=? AND thread_id=? AND character_id=? AND day=?').get(ctx.guildId,ctx.threadId,characterId,day) as Row|undefined;
    requireRule(row,'불러온 기록이 만료됐어요. 다시 조회해 주세요.','NOT_FOUND');
    requireRule(row.collected_at===collectedAt,'그 사이 기록이 갱신됐어요. 다시 확인한 뒤 저장해 주세요.','STALE');
    const record=toRecord(c,null,row),{characterName,ownerId,period,...data}=record;
    // Re-saving a week keeps party sizes already chosen for the same boss and difficulty.
    const previous=this.db.prepare('SELECT data_json FROM boss_history WHERE guild_id=? AND thread_id=? AND character_id=? AND week=?').get(ctx.guildId,ctx.threadId,characterId,record.week) as Row|undefined;
    if(previous) {
      const sizes=new Map<string,number>((JSON.parse(previous.data_json).cleared as ClearedBoss[]).filter(b=>b.partySize).map(b=>[entryKey(b),b.partySize!]));
      for(const b of data.cleared) if(sizes.has(entryKey(b))) b.partySize=sizes.get(entryKey(b));
    }
    this.db.prepare(`INSERT INTO boss_history VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(guild_id,thread_id,character_id,week) DO UPDATE SET data_json=excluded.data_json,saved_by=excluded.saved_by,saved_at=excluded.saved_at`).run(ctx.guildId,ctx.threadId,characterId,record.week,JSON.stringify(data),ctx.userId,this.now());
    return record;
  }
  history(ctx: Ctx,characterId: string): {character: Character; weeks: SavedWeek[]} {
    const c=this.access(ctx,characterId);
    return {character:c,weeks:(this.db.prepare('SELECT * FROM boss_history WHERE guild_id=? AND thread_id=? AND character_id=? ORDER BY week DESC').all(ctx.guildId,ctx.threadId,characterId) as Row[]).map(r=>({...JSON.parse(r.data_json),week:r.week,savedBy:r.saved_by,savedAt:r.saved_at}))};
  }
  // Characters whose boss history this viewer may open: their own and those of party members.
  viewableCharacters(ctx: Ctx): Character[] {
    const s=this.service.snapshot(ctx),owner=(id: string)=>s.characters.find(c=>c.id===id)?.ownerId;
    const shared=new Set(s.parties.filter(p=>!p.archived&&p.characterIds.some(id=>owner(id)===ctx.userId)).flatMap(p=>p.characterIds));
    const list=s.characters.filter(c=>c.active&&(c.ownerId===ctx.userId||shared.has(c.id)));
    return [...list.filter(c=>c.ownerId===ctx.userId),...list.filter(c=>c.ownerId!==ctx.userId)];
  }
  periodOf(week: string): Period|null {
    const thisWeek=weekStart(this.now());
    return week===thisWeek?'current':week===addDays(thisWeek,-7)?'last':null;
  }
  // Dropdown entries: every saved week plus this week and last week when they are not saved yet.
  // Saved weeks are shown from the database and never trigger an API request.
  weekOptions(ctx: Ctx,characterId: string): {character: Character; options: WeekOption[]} {
    const {character,weeks}=this.history(ctx,characterId),thisWeek=weekStart(this.now()),saved=new Set(weeks.map(w=>w.week));
    const options: WeekOption[]=weeks.map(w=>({week:w.week,saved:true,period:this.periodOf(w.week),data:w}));
    for(const week of [thisWeek,addDays(thisWeek,-7)]) if(!saved.has(week)) options.push({week,saved:false,period:this.periodOf(week)});
    options.sort((a,b)=>b.week.localeCompare(a.week));
    return {character,options};
  }
  week(ctx: Ctx,characterId: string,week: string): {character: Character; week: SavedWeek} {
    const {character,weeks}=this.history(ctx,characterId),w=weeks.find(x=>x.week===week);
    requireRule(w,'저장한 주차 기록을 찾을 수 없어요. 히스토리를 다시 열어 주세요.','NOT_FOUND');
    return {character,week:w};
  }
  // Only the character's registrant edits how many people shared each clear.
  setPartySize(ctx: Ctx,characterId: string,week: string,rev: number,index: number,size: number): {character: Character; week: SavedWeek} {
    const {character,week:w}=this.week(ctx,characterId,week);
    requireRule(character.ownerId===ctx.userId,'캐릭터를 등록한 본인만 보스 기록을 편집할 수 있어요.','FORBIDDEN');
    requireRule((w.rev??0)===rev,'그 사이 기록이 바뀌었어요. 히스토리를 다시 열어 주세요.','STALE');
    const entry=w.cleared[index];
    requireRule(Number.isInteger(index)&&entry,'편집할 보스를 다시 선택해 주세요.','NOT_FOUND');
    const limit=entryLimit(entry);
    requireRule(Number.isInteger(size)&&size>=1&&size<=limit,`인원은 1~${limit}명 중에서 선택해 주세요.`);
    entry.partySize=size;
    const {week:_,savedBy,savedAt,...data}={...w,rev:(w.rev??0)+1};
    this.db.prepare('UPDATE boss_history SET data_json=? WHERE guild_id=? AND thread_id=? AND character_id=? AND week=?').run(JSON.stringify(data),ctx.guildId,ctx.threadId,characterId,week);
    return {character,week:{...w,...data}};
  }
}

function toRecord(character: Character,period: Period|null,row: Row): BossRecord {
  const data=JSON.parse(row.data_json);
  return {
    characterId:character.id,characterName:character.name,ownerId:character.ownerId,period,week:weekOfDay(row.day),day:row.day,collectedAt:row.collected_at,final:Boolean(data.final),
    clearCount:data.weeklyBossCount??null,clearLimit:data.weeklyBossLimit??null,
    cleared:((data.bosses??[]) as Row[]).filter(b=>b.complete===true).map(b=>{
      const {boss,difficulty}=fromScheduler(b.name,b.difficulty);
      return {name:b.name,bossId:boss?.id??null,difficulty,monthly:/monthly/i.test(b.cycle??'')};
    }),
  };
}
const entryKey=(b: ClearedBoss)=>`${b.bossId??b.name}|${b.difficulty}`;
// Unknown bosses (not in the catalog) can still be split up to 6.
export const entryLimit=(b: Pick<ClearedBoss,'bossId'|'difficulty'>): number=>{const boss=b.bossId&&bossById(b.bossId);return boss?partyLimit(boss,b.difficulty):6;};
export const entryPrice=(b: Pick<ClearedBoss,'bossId'|'difficulty'>,prices: Prices): number=>b.bossId?prices[priceKey(b.bossId,b.difficulty)]??0:0;
// One clear's crystal share: price divided by the chosen party size (1 when not chosen).
export const entryShare=(b: Pick<ClearedBoss,'bossId'|'difficulty'|'partySize'>,prices: Prices): number=>Math.floor(entryPrice(b,prices)/(b.partySize??1));
export function clearedValue(cleared: ClearedBoss[],prices: Prices): number {
  return cleared.reduce((sum,b)=>sum+entryShare(b,prices),0);
}
