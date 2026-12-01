import { requireRule } from '../../core/errors.ts';
import * as view from '../views/index.ts';
import type { Ctx } from '../../core/types.ts';
import type { Kit, Outcome, Notice } from '../kit.ts';

export const historyActions=['bhboss','bhedit','bhist','bhload','bhpick','bhpicker','bhquick','bhrefresh','bhreload','bhsave','bhshow','bhsize','bhskip','bhweek','selectbh'];

// /보스기록
export async function historyCommand(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {records,need,historyView}=k;
  const sub=i.options.getSubcommand(),get=n=>i.options.getString(n);
  let payload: any,notice: Notice|null=null;
  const r=need(records,'보스 기록'),id=get('캐릭터');
  if(sub==='히스토리') {const c=r.access(ctx,id);payload=historyView(ctx,id);notice={owner:c.ownerId,name:c.name,what:'보스 히스토리'};}
  return {payload,notice};
}

// 보스 히스토리 버튼
export async function historyButtons(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {records,priceMap,need,bossNotice,historyView,pickWeek}=k;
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
    if(record.ownerId===ctx.userId&&record.cleared.length) payload=view.bossWeekEditor(r.week(ctx,id,record.week),priceMap(ctx.guildId),`${done}\n함께 클리어한 인원을 고르면 결정석을 그 인원만큼 나눠요.`);
    else payload=historyView(ctx,id,{selected:record.week,notice:done});
    if(fetched) notice=bossNotice(record,`${view.weekLabel(record.week)} 보스 기록`);
  }
  if(action==='bhpicker') payload=view.bossHistoryPicker(need(records,'보스 기록').viewableCharacters(ctx),Number(id));
  if(action==='selectbh') {const c=need(records,'보스 기록').access(ctx,selected);payload=historyView(ctx,selected);notice={owner:c.ownerId,name:c.name,what:'보스 히스토리'};}
  // Saving leads straight to the party-size editor for the owner; others return to the history.
  if(action==='bhsave') {
    const r=need(records,'보스 기록'),record=r.save(ctx,id,a,Number(b)),done='보스 기록을 저장했어요. 같은 주차는 마지막으로 저장한 기록으로 바뀌어요.';
    if(record.ownerId===ctx.userId&&record.cleared.length) payload=view.bossWeekEditor(r.week(ctx,id,record.week),priceMap(ctx.guildId),`${done}\n함께 클리어한 인원을 고르면 결정석을 그 인원만큼 나눠요.`);
    else payload=historyView(ctx,id,{selected:record.week,notice:done});
  }
  if(action==='bhskip') payload=historyView(ctx,id,{notice:'저장하지 않았어요.'});
  if(action==='bhist') payload=historyView(ctx,id,{page:Number(a)||0});
  if(action==='bhweek'||action==='bhedit') {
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
