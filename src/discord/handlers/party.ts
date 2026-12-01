import { requireEditable } from '../../store/party-service.ts';
import { requireRule } from '../../core/errors.ts';
import { parseBossList, parseCharacterList, pickRepresentatives, bossesFromValues, memberMentions } from '../../core/party-input.ts';
import { bossById } from '../../core/catalog.ts';
import * as view from '../views/index.ts';
import type { Ctx } from '../../core/types.ts';
import type { Kit, Outcome, Mentions } from '../kit.ts';

export const partyActions=['addboss','addmember','archive','confirmarchive','copy','delboss','delmember','detail','difficulty','open','parties','removeboss','removemember','selectboss','selectmember'];

// /파티
export async function partyCommand(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {service,createAndShow,detail,withPartyOwners,candidate}=k;
  const sub=i.options.getSubcommand(),get=n=>i.options.getString(n),pid=get('파티');
  let payload: any,changed=false,mentions: Mentions|null=null;
  let p;
  if(sub==='생성') {
    const s=service.snapshot(ctx),chars=parseCharacterList(s,get('캐릭터')),bosses=parseBossList(get('보스'));
    ({payload,mentions}=await createAndShow(ctx,i,{name:get('이름'),characterIds:chars.ids,bosses:bosses.bosses},rid,[...chars.errors,...bosses.errors]));changed=true;
  }
  if(sub==='목록') payload=view.partyList(service.snapshot(ctx),0,i.options.getBoolean('보관함')??false);
  if(sub==='정보') payload=await detail(ctx,i,pid);
  if(sub==='캐릭터추가') {await candidate(ctx,i,get('캐릭터'));p=service.addCharacter(ctx,pid,get('캐릭터'),rid);changed=true;mentions=memberMentions([service.snapshot(ctx).characters.find(c=>c.id===get('캐릭터'))],p.name,ctx.userId);}
  if(sub==='캐릭터제외') {p=service.removeCharacter(ctx,pid,get('캐릭터'),rid);changed=true;}
  if(sub==='보스추가') {p=service.addBoss(ctx,pid,get('보스'),get('난이도'),rid);changed=true;}
  if(sub==='보스제외') {p=service.removeBoss(ctx,pid,get('보스'),rid);changed=true;}
  if(sub==='복사') {await withPartyOwners(ctx,i,pid);p=service.copyParty(ctx,pid,get('이름'),rid);changed=true;}
  if(sub==='이름변경') {p=service.renameParty(ctx,pid,get('이름'),rid);changed=true;}
  if(sub==='보관'||sub==='복원') {const existing=service.getParty(ctx,pid,true);requireEditable(ctx,existing);requireRule(sub==='복원'?existing.archived:!existing.archived,sub==='복원'?'이미 활성 상태인 파티예요.':'이미 보관한 파티예요.');payload=view.archiveConfirmation(existing);}
  if(p) payload=await detail(ctx,i,p.id);
  return {payload,changed,mentions};
}

// 파티 만들기 입력창
export async function partyModals(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {service,tracker,createAndShow,getEligible}=k;
  let payload: any,changed=false,mentions: Mentions|null=null;
  if(i.customId==='mp:modal:create') {
    const users=[...(i.fields.getSelectedUsers('members')?.keys?.()??[])],values=[...(i.fields.getStringSelectValues('bossA')??[]),...(i.fields.getStringSelectValues('bossB')??[])];
    await getEligible(ctx,i,users);
    const s=service.snapshot(ctx),present=users.filter(u=>ctx.eligibleOwnerIds!.has(u)),picks=pickRepresentatives(s,present,tracker?.latestStats(ctx,s.characters.filter(c=>c.active&&present.includes(c.ownerId)).map(c=>c.id))??null);
    const absent=users.filter(u=>!ctx.eligibleOwnerIds!.has(u)).map(u=>`<@${u}>: 현재 채널/스레드 참가자가 아니에요.`);
    ({payload,mentions}=await createAndShow(ctx,i,{name:i.fields.getTextInputValue('name'),characterIds:picks.ids,bosses:bossesFromValues(values)},rid,[...absent,...picks.errors]));changed=true;
  }
  return {payload,changed,mentions};
}

// 파티 목록·상세·편성·보관 버튼
export async function partyButtons(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {service,getEligible,detail,withPartyOwners,candidate}=k;
  const [,action,id,a,b]=i.customId.split(':'),selected=i.values?.[0];
  let payload: any,changed=false,mentions: Mentions|null=null;
  if(action==='parties') payload=view.partyList(service.snapshot(ctx),Number(a),id==='archived');
  if(action==='open'||action==='detail') payload=await detail(ctx,i,selected??id);
  if(action==='addmember'||action==='delmember') {
    const p=requireEditable(ctx,service.getParty(ctx,id),Number(b)),s=service.snapshot(ctx);
    if(action==='addmember') await getEligible(ctx,i,s.characters.filter(c=>c.active).map(c=>c.ownerId));
    payload=view.memberPicker(s,p,Number(a),action==='delmember',ctx.eligibleOwnerIds??null);
  }
  if(action==='selectmember') {await candidate(ctx,i,selected);const p=service.addCharacter(ctx,id,selected,rid,Number(a));changed=true;payload=await detail(ctx,i,id);mentions=memberMentions([service.snapshot(ctx).characters.find(c=>c.id===selected)],p.name,ctx.userId);}
  if(action==='removemember') {service.removeCharacter(ctx,id,selected,rid,Number(a));changed=true;payload=await detail(ctx,i,id);}
  if(action==='addboss'||action==='delboss') {const p=requireEditable(ctx,service.getParty(ctx,id),Number(b));payload=view.bossPicker(p,action==='delboss');}
  if(action==='selectboss') {const p=requireEditable(ctx,service.getParty(ctx,id),Number(a));requireRule(bossById(selected),'보스를 다시 선택해 주세요.');payload=view.difficultyPicker(p,selected);}
  if(action==='difficulty') {service.addBoss(ctx,id,b,selected,rid,Number(a));changed=true;payload=await detail(ctx,i,id);}
  if(action==='removeboss') {service.removeBoss(ctx,id,selected,rid,Number(a));changed=true;payload=await detail(ctx,i,id);}
  if(action==='copy') {await withPartyOwners(ctx,i,id);const p=service.copyParty(ctx,id,null,rid);changed=true;payload=await detail(ctx,i,p.id);}
  if(action==='archive') {const p=requireEditable(ctx,service.getParty(ctx,id,true),Number(a));payload=view.archiveConfirmation(p);}
  if(action==='confirmarchive') {
    requireEditable(ctx,service.getParty(ctx,id,true),Number(a));
    if(b==='restore') await withPartyOwners(ctx,i,id);
    service.archive(ctx,id,b==='store',rid,Number(a));changed=true;payload=await detail(ctx,i,id);
  }
  return {payload,changed,mentions};
}
