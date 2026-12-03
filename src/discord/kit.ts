import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { report } from '../ops/error-log.ts';
import { canEdit, EDIT_RULE } from '../store/distributions.ts';
import type { ErrorLog } from '../ops/error-log.ts';
import { contextFor, supportedChannel, eligibleOwners } from './access.ts';
import { requireRule } from '../core/errors.ts';
import { createPartyWith } from '../store/party-service.ts';
import { memberMentions, pickRepresentatives } from '../core/party-input.ts';
import { parseRatios, MAX_MESO } from '../core/money.ts';
import * as view from './views/index.ts';
import { createScheduleInteractions } from './handlers/schedule.ts';
import type { PartyService } from '../store/party-service.ts';
import type { SpecTracker } from '../store/spec-tracker.ts';
import type { PersonalConnections } from '../store/connections.ts';
import type { BossRecord } from '../core/boss-record.ts';
import type { BossRecords } from '../store/boss-records.ts';
import type { DistributionBook } from '../store/distributions.ts';
import type { PriceBook } from '../store/prices.ts';
import type { ScheduleService } from '../store/schedules.ts';
import type { ScheduleWorker } from '../jobs/schedule-worker.ts';
import type { BoardRefresher } from './board.ts';
import type { View } from './views/common.ts';
import type { Ctx, PartyBoss } from '../core/types.ts';

/** Collaborators the router talks to. Optional ones are features an older deployment may lack. */
export interface HandlerDeps {
  service: PartyService;
  guildId: string;
  tracker?: SpecTracker|null;
  connections?: PersonalConnections|null;
  records?: BossRecords|null;
  prices?: PriceBook|null;
  distributions?: DistributionBook|null;
  schedules?: ScheduleService|null;
  scheduleWorker?: ScheduleWorker|null;
  onConnectionChanged?: ()=>void;
  verifyContext?: (i: any,guildId: string)=>Promise<Ctx>;
  resolveOwners?: (channel: any,ids: Iterable<string>)=>Promise<Set<string>>;
  refreshBoard?: BoardRefresher;
  errorLog?: ErrorLog|null;
}
export interface Notice { owner: string; name: string; what: string }
export interface Mentions { users: string[]; content: string }
/** What a feature handler returns; the router turns it into replies, notices and board refreshes. */
export interface Outcome { payload?: View; changed?: boolean; notice?: Notice|null; mentions?: Mentions|null; publicPost?: View|null; publicRecordId?: string|null }

// Shared lookups and screens used by several feature handlers. Built once per handler instance.
export function createKit(deps: HandlerDeps) {
  const {service,guildId,tracker=null,connections=null,records=null,prices=null,distributions=null,schedules=null,scheduleWorker=null,onConnectionChanged=()=>{},verifyContext=contextFor,resolveOwners=eligibleOwners,refreshBoard=async()=>{},errorLog=null}=deps;
  const scheduleUI=schedules?createScheduleInteractions({schedules,resolveOwners}):null;
  const privatePanels=new Map<string,{id: string; expiresAt: number; remove: ()=>Promise<unknown>}>();
  const priceMap=(gid: string)=>prices?.all(gid).prices??{};
  const need=<T,>(feature: T|null|undefined,label: string): T=>{requireRule(feature,`${label} 기능을 사용할 수 없어요. 봇을 업데이트해 주세요.`);return feature;};
  // Edits the shared card the button or modal came from; ephemeral panels are replaced by the normal reply.
  async function editPublic(i,payload) {if(i.message&&!i.message.flags?.has(MessageFlags.Ephemeral)) await i.message.edit({...payload,allowedMentions:{parse:[]}}).catch(()=>console.warn('[card] edit-failed'));}
  // Opening a modal must be the first response, so these checks use stored data only; submit rechecks membership.
  function quickContext(i) {
    requireRule(i.inGuild()&&i.guildId===guildId&&supportedChannel(i.channel),'설정한 서버의 일반 채널 또는 스레드에서 사용해 주세요.');
    return {guildId:i.guildId,threadId:i.channel.id,userId:i.user.id,isManager:i.memberPermissions?.has(i.channel.isThread()?PermissionFlagsBits.ManageThreads:PermissionFlagsBits.ManageChannels)??false,isServerManager:i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)??false};
  }
  // Viewing another member's boss records notifies that member.
  // Shared by the creation form and /파티 생성: create, add what passes, list what was skipped.
  async function createAndShow(ctx: Ctx,i: any,input: {name: string; characterIds: string[]; bosses: PartyBoss[]},rid: string,errors: string[]=[]): Promise<{payload: View; mentions: Mentions|null}> {
    if(!ctx.eligibleOwnerIds) {const s=service.snapshot(ctx);await getEligible(ctx,i,input.characterIds.map(id=>s.characters.find(c=>c.id===id)?.ownerId).filter((o): o is string=>Boolean(o)));}
    const {party,added,skipped}=createPartyWith(service,ctx,input,rid),problems=[...errors,...skipped];
    const payload=await detail(ctx,i,party.id);
    payload.content=`**${view.safe(party.name)}** 파티를 만들었어요. 캐릭터 ${added.length}명 · 보스 ${party.bosses.length}개${problems.length?`\n건너뛴 항목:\n${problems.slice(0,8).map(p=>`• ${p}`).join('\n')}${problems.length>8?`\n• 외 ${problems.length-8}개`:''}`:''}`.slice(0,1900);
    return {payload,mentions:memberMentions(added,party.name,ctx.userId)};
  }
  // Calculator state from button IDs: price, ratio digits, MVP flag.
  // The third part is the retired MVP flag; it is ignored.
  function calcFrom(price,ratios,_mvp?) {
    const value=Number(price);requireRule(Number.isSafeInteger(value)&&value>0&&value<=MAX_MESO,'계산을 다시 시작해 주세요.');
    return {price:value,ratios:parseRatios(ratios)};
  }
  // Ratio editing on a stored record is for its distributor only; the draft must match the head count.
  function sellerRecord(ctx,id,draft=null) {
    const record=need(distributions,'분배').get(ctx,id);
    requireRule(canEdit(record,ctx.userId),EDIT_RULE,'FORBIDDEN');
    const ratios=draft===null?record.ratios:parseRatios(draft);
    requireRule(ratios.length===record.memberCount,'분배 인원이 바뀌었어요. 분배수익 조정을 다시 열어 주세요.','STALE');
    return {record,ratios};
  }
  // Keeps the public card posted in the channel in step with the stored record.
  async function refreshCard(i,record) {
    if(!record.messageId||!i.channel?.messages?.fetch) return;
    try {const message=await i.channel.messages.fetch(record.messageId);await message.edit({...view.distCard(record),allowedMentions:{parse:[]}});}
    catch(error) {report('dist-card',error,{kind:'background',action:'mp:dist',guildId:i.guildId,threadId:i.channel?.id});}
  }
  const bossNotice=(record: BossRecord,what: string): Notice=>({owner:record.ownerId,name:record.characterName,what});
  // History shows one week at a time; by default the most recently saved week.
  function historyView(ctx: Ctx,id: string,{selected=undefined as string|null|undefined,notice=null as string|null,page=0}={}): View {
    const o=need(records,'보스 기록').weekOptions(ctx,id);
    return view.bossHistory(o,priceMap(ctx.guildId),{selected:selected===undefined?o.options.find(x=>x.saved)?.week??null:selected,canEdit:o.character.ownerId===ctx.userId,notice,page});
  }
  // Making a party (form, /파티 생성, 구성 복사) is for people who registered a character here.
  function requireCharacterOwner(ctx: Ctx): void {
    requireRule(service.snapshot(ctx).characters.some(c=>c.active&&c.ownerId===ctx.userId),'봇에 캐릭터를 등록한 사람만 파티를 만들 수 있어요. 먼저 내 API 키 연결로 캐릭터를 등록해 주세요.','NO_CHARACTER');
  }
  // Everyone with an active character here, for the party form: the caller first, each shown with their
  // strongest character and server nickname when Discord already has it cached.
  function registrants(ctx: Ctx,i: any): view.Registrant[] {
    const s=service.snapshot(ctx),owners=[...new Set(s.characters.filter(c=>c.active).map(c=>c.ownerId))];
    const stats=tracker?.latestStats(ctx,s.characters.filter(c=>c.active).map(c=>c.id))??null;
    return owners.map(userId=>{
      const own=s.characters.filter(c=>c.active&&c.ownerId===userId),best=s.characters.find(c=>c.id===pickRepresentatives(s,[userId],stats).ids[0])??own[0];
      const nick=i.guild?.members?.cache?.get?.(userId)?.displayName;
      return {userId,label:`${best.name}${own.length>1?` 외 ${own.length-1}개`:''}`,description:`${nick?`${nick} · `:''}${best.world??'월드 미확인'} · ${best.job??'직업 미확인'}`};
    }).sort((a,b)=>Number(b.userId===ctx.userId)-Number(a.userId===ctx.userId)||a.label.localeCompare(b.label,'ko'));
  }
  // The party's members for the distributor list: their character in this party.
  function distributorOptions(ctx: Ctx,partyId: string): view.DistributorOption[] {
    const s=service.snapshot(ctx),p=service.getParty(ctx,partyId);
    return p.characterIds.map(id=>s.characters.find(c=>c.id===id)).filter(c=>c!==undefined).map(c=>({userId:c.ownerId,label:c.name,description:`${c.world??'월드 미확인'} · ${c.job??'직업 미확인'}`}));
  }
  // 보스 히스토리 without picking a character: the viewer's strongest active character here
  // (stored combat power, then registration order), or a notice when they have none.
  function myHistory(ctx: Ctx): View {
    const s=service.snapshot(ctx),own=s.characters.filter(c=>c.active&&c.ownerId===ctx.userId);
    if(!own.length) return view.noOwnCharacter();
    const [best]=pickRepresentatives(s,[ctx.userId],tracker?.latestStats(ctx,own.map(c=>c.id))??null).ids;
    return historyView(ctx,best??own[0].id);
  }
  // A saved week is shown from the database; only an unsaved this/last week loads a preview.
  async function pickWeek(ctx: Ctx,id: string,week: string): Promise<{payload: View; notice: Notice|null}> {
    const r=need(records,'보스 기록'),option=r.weekOptions(ctx,id).options.find(o=>o.week===week);
    requireRule(option,'선택할 수 없는 주차예요. 히스토리를 다시 열어 주세요.','NOT_FOUND');
    if(option.saved) return {payload:historyView(ctx,id,{selected:week}),notice:null};
    const result=await r.view(ctx,id,option.period!);
    return {payload:view.bossRecord(result.record,priceMap(ctx.guildId),{fetched:result.fetched}),notice:result.fetched?bossNotice(result.record,`${view.weekLabel(result.record.week)} 보스 기록`):null};
  }
  function specs(ctx,id,index=0,page=0) {
    requireRule(tracker,'스펙 추적 기능을 사용할 수 없어요. 봇을 업데이트해 주세요.');
    return view.specDetail(tracker.character(ctx,id),tracker.history(ctx,id),tracker.manualHistory(ctx,id),ctx,index,page);
  }
  function connection(ctx: Ctx): View {
    requireRule(connections,'개인 API 연결 기능을 사용할 수 없어요. 봇을 업데이트해 주세요.');
    return view.connectionPanel(connections.status(ctx));
  }
  function disconnect(ctx) {
    requireRule(connections,'개인 API 연결 기능을 사용할 수 없어요.');
    const row=connections.row(ctx);requireRule(row,'연결된 API 키가 없어요.');
    return view.disconnectConfirmation(row.version);
  }
  async function imported(ctx: Ctx,result: {cached?: boolean; total?: number}): Promise<View> {
    const connections=need(deps.connections,'개인 API 연결');
    const draft=connections.beginSelection(ctx,'add');
    const payload=view.characterSelection(await connections.loadSelectionPage(ctx,draft.id));
    return {...payload,content:`${result.cached?'최근 계정 목록을 사용해요.':'계정 목록을 갱신했어요.'} 새 캐릭터는 자동 등록하지 않아요.\n${payload.content}`};
  }
  function scheduler(ctx,id,index=0,page=0) {
    requireRule(tracker,'스케줄러 기능을 사용할 수 없어요.');
    return view.schedulerDetail(tracker.character(ctx,id,true),tracker.schedulerHistory(ctx,id),index,page);
  }
  // One stored-power lookup for the characters on the shown page; no API calls.
  // Stored level/power for every listed character (one query; no API), then a live
  // participant check only for the registrants shown on the requested page.
  async function rosterView(ctx,i,s,page=0,owner='all',minLevel=0) {
    const ids=s.characters.filter(c=>c.active&&(owner==='all'||c.ownerId===owner)).map(c=>c.id);
    const stats=tracker?.latestStats(ctx,ids)??null,shown=view.rosterPage(s,{page,owner,minLevel,stats}).items;
    await getEligible(ctx,i,shown.map(c=>c.ownerId));
    return view.roster(s,page,owner,ctx.eligibleOwnerIds,stats,minLevel);
  }
  async function getEligible(ctx,i,ids) {ctx.eligibleOwnerIds=await resolveOwners(i.channel,ids);return ctx;}
  async function detail(ctx,i,id) {
    const p=service.getParty(ctx,id,true),s=service.snapshot(ctx);
    await getEligible(ctx,i,p.characterIds.map(cid=>s.characters.find(c=>c.id===cid)?.ownerId).filter(Boolean));
    return view.partyDetail(s,p,ctx,service.warnings(s,p),prices?priceMap(ctx.guildId):null,{stats:tracker?.latestStats(ctx,p.characterIds)??null,distributions:distributions?.list(ctx,p.id)??null});
  }
  async function withPartyOwners(ctx,i,id) {
    const s=service.snapshot(ctx),p=service.getParty(ctx,id,true);
    return getEligible(ctx,i,p.characterIds.map(cid=>s.characters.find(c=>c.id===cid)?.ownerId).filter(Boolean));
  }
  async function candidate(ctx,i,characterId) {
    const c=service.snapshot(ctx).characters.find(c=>c.id===characterId&&c.active);
    requireRule(c,'현재 스레드에 등록된 캐릭터를 선택해 주세요.','NOT_FOUND');
    return getEligible(ctx,i,[c.ownerId]);
  }
  return {service,guildId,tracker,connections,records,prices,distributions,schedules,scheduleWorker,onConnectionChanged,verifyContext,resolveOwners,refreshBoard,errorLog,scheduleUI,priceMap,need,editPublic,quickContext,createAndShow,calcFrom,sellerRecord,refreshCard,bossNotice,historyView,myHistory,pickWeek,requireCharacterOwner,registrants,distributorOptions,specs,connection,disconnect,imported,scheduler,rosterView,getEligible,detail,withPartyOwners,candidate};
}
export type Kit=ReturnType<typeof createKit>;
// Reads a dropdown from a submitted form; forms sent before a field existed simply lack it.
export function selectValues(i: any,customId: string): string[] {
  try {return [...(i.fields.getStringSelectValues(customId)??[])];} catch {return [];}
}
