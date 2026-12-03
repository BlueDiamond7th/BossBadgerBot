import { requireRule } from '../../core/errors.ts';
import { parsePartySizes } from '../../core/boss-record.ts';
import * as view from '../views/index.ts';
import type { Ctx } from '../../core/types.ts';
import type { Kit, Outcome, Notice } from '../kit.ts';

export const historyActions=['bhboss','bhmine','bhist','bhload','bhpick','bhpicker','bhquick','bhrefresh','bhreload','bhsave','bhshow','bhsize','bhskip','bhweek','selectbh'];

// /보스기록
export async function historyCommand(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {records,need,historyView,myHistory}=k;
  const sub=i.options.getSubcommand(),get=n=>i.options.getString(n);
  let payload: any,notice: Notice|null=null;
  const r=need(records,'보스 기록'),id=get('캐릭터');
  // Without a character: the caller's strongest character, or "등록된 캐릭터가 없습니다."
  if(sub==='히스토리'&&!id) payload=myHistory(ctx);
  else if(sub==='히스토리') {const c=r.access(ctx,id);payload=historyView(ctx,id);notice={owner:c.ownerId,name:c.name,what:'보스 히스토리'};}
  return {payload,notice};
}

// 보스 히스토리 버튼
export async function historyButtons(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {records,priceMap,need,bossNotice,historyView,myHistory,pickWeek}=k;
  const [,action,id,a,b]=i.customId.split(':'),selected=i.values?.[0];
  let payload: any,notice: Notice|null=null;
  if(action==='bhrefresh'||action==='bhreload') {
    const r=need(records,'보스 기록'),period=a==='last'?'last':'current',result=await r.refresh(ctx,id,period),record=r.cached(ctx,id,period);
    requireRule(record,'해당 주차의 스케줄러 기록을 찾지 못했어요. 게임 접속 여부와 API 제공 상태를 확인해 주세요.','NEXON_NO_SCHEDULER');
    payload=view.bossRecord(record,priceMap(ctx.guildId),{fetched:!result.cached,refreshed:result.cached?'cached':'fetched'});
    if(!result.cached) notice=bossNotice(record,`${view.weekLabel(record.week)} 보스 기록`);
  }
  if(action==='bhpick'||action==='bhload') {
    // bhload: buttons on messages sent before the week dropdown existed.
    const r=need(records,'보스 기록'),week=action==='bhpick'?selected:r.weekOptions(ctx,id).options.find(o=>o.period===(a==='last'?'last':'current'))?.week;
    ({payload,notice}=await pickWeek(ctx,id,week));
  }
  if(action==='bhshow') payload=historyView(ctx,id,{selected:a});
  if(action==='bhquick') {
    const r=need(records,'보스 기록'),{record,fetched}=await r.saveLatest(ctx,id,a==='last'?'last':'current'),done=`${view.weekLabel(record.week)} 보스 기록을 저장했어요.`;
    payload=historyView(ctx,id,{selected:record.week,notice:record.ownerId===ctx.userId&&record.cleared.length?`${done}\n**인원 편집**에서 보스별로 함께 클리어한 인원을 한 번에 적을 수 있어요.`:done});
    if(fetched) notice=bossNotice(record,`${view.weekLabel(record.week)} 보스 기록`);
  }
  if(action==='bhmine') payload=myHistory(ctx);
  if(action==='bhpicker') payload=view.bossHistoryPicker(need(records,'보스 기록').viewableCharacters(ctx),Number(id));
  if(action==='selectbh') {const c=need(records,'보스 기록').access(ctx,selected);payload=historyView(ctx,selected);notice={owner:c.ownerId,name:c.name,what:'보스 히스토리'};}
  // Saving returns to the saved week; its 인원 편집 button opens the one-form editor.
  if(action==='bhsave') {
    const r=need(records,'보스 기록'),record=r.save(ctx,id,a,Number(b)),done='보스 기록을 저장했어요. 같은 주차는 마지막으로 저장한 기록으로 바뀌어요.';
    payload=historyView(ctx,id,{selected:record.week,notice:record.ownerId===ctx.userId&&record.cleared.length?`${done}\n**인원 편집**에서 보스별로 함께 클리어한 인원을 한 번에 적을 수 있어요.`:done});
  }
  if(action==='bhskip') payload=historyView(ctx,id,{notice:'저장하지 않았어요.'});
  if(action==='bhist') payload=historyView(ctx,id,{page:Number(a)||0});
  // bhweek/bhboss/bhsize: the one-boss-at-a-time editor, still reachable from older messages.
  if(action==='bhweek') {
    const w=need(records,'보스 기록').week(ctx,id,selected??a);
    requireRule(w.character.ownerId===ctx.userId,'캐릭터를 등록한 본인만 보스 기록을 편집할 수 있어요.','FORBIDDEN');
    payload=view.bossWeekEditor(w,priceMap(ctx.guildId));
  }
  if(action==='bhboss') {
    const w=need(records,'보스 기록').week(ctx,id,a);
    requireRule(w.character.ownerId===ctx.userId,'캐릭터를 등록한 본인만 보스 기록을 편집할 수 있어요.','FORBIDDEN');
    requireRule((w.week.rev??0)===Number(b),'그 사이 기록이 바뀌었어요. 히스토리를 다시 열어 주세요.','STALE');
    payload=view.partySizePicker(w,Number(selected),priceMap(ctx.guildId));
  }
  if(action==='bhsize') {
    const index=Number(i.customId.split(':')[5]),w=need(records,'보스 기록').setPartySize(ctx,id,a,Number(b),index,Number(selected)),entry=w.week.cleared[index];
    payload=view.bossWeekEditor(w,priceMap(ctx.guildId),`**${view.safe(entry.difficulty)} ${view.safe(entry.name)}**을(를) ${entry.partySize}인으로 바꿨어요.`);
  }
  return {payload,notice};
}

// 인원 편집 입력창: every line's trailing number is that boss's party size; all or nothing.
export async function historyModals(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {records,need,historyView}=k;
  const [,,,id,week,rev]=i.customId.split(':');
  const r=need(records,'보스 기록'),w=r.week(ctx,id,week);
  requireRule(w.character.ownerId===ctx.userId,'캐릭터를 등록한 본인만 보스 기록을 편집할 수 있어요.','FORBIDDEN');
  const parsed=parsePartySizes(i.fields.getTextInputValue('sizes'),w.week.cleared);
  if(parsed.errors.length) return {payload:view.partySizeRetry(id,week,parsed.errors)};
  r.setPartySizes(ctx,id,week,Number(rev),parsed.sizes);
  return {payload:historyView(ctx,id,{selected:week,notice:parsed.changed?`보스 ${parsed.changed}개의 인원을 바꿨어요.`:'바뀐 인원이 없어요.'})};
}
