import { requireEditable } from '../../store/party-service.ts';
import { requireRule } from '../../core/errors.ts';
import { parseBossList, parseCharacterList, pickRepresentatives, bossesFromValues, memberMentions, MAX_PARTY_BOSSES } from '../../core/party-input.ts';
import { bossById } from '../../core/catalog.ts';
import * as view from '../views/index.ts';
import type { Ctx } from '../../core/types.ts';
import type { Kit, Outcome, Mentions } from '../kit.ts';
import { selectValues } from '../kit.ts';
import { DomainError } from '../../core/errors.ts';

export const partyActions=['addboss','addmember','archive','confirmarchive','confirmdisband','copy','disband','delboss','delmember','detail','difficulty','open','parties','removeboss','removemember','selectboss','selectmember'];

// /파티
export async function partyCommand(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {service,createAndShow,detail,withPartyOwners,candidate,requireCharacterOwner}=k;
  const sub=i.options.getSubcommand(),get=n=>i.options.getString(n),pid=get('파티');
  let payload: any,changed=false,mentions: Mentions|null=null;
  let p;
  if(sub==='생성') {
    requireCharacterOwner(ctx);
    const s=service.snapshot(ctx),chars=parseCharacterList(s,get('캐릭터')),bosses=parseBossList(get('보스'));
    ({payload,mentions}=await createAndShow(ctx,i,{name:get('이름'),characterIds:chars.ids,bosses:bosses.bosses},rid,[...chars.errors,...bosses.errors]));changed=true;
  }
  if(sub==='목록') payload=view.partyList(service.snapshot(ctx),0,i.options.getBoolean('보관함')??false);
  if(sub==='정보') payload=await detail(ctx,i,pid);
  if(sub==='캐릭터추가') {await candidate(ctx,i,get('캐릭터'));p=service.addCharacter(ctx,pid,get('캐릭터'),rid);changed=true;mentions=memberMentions([service.snapshot(ctx).characters.find(c=>c.id===get('캐릭터'))],p.name,ctx.userId);}
  if(sub==='캐릭터제외') {p=service.removeCharacter(ctx,pid,get('캐릭터'),rid);changed=true;}
  if(sub==='보스추가') {p=service.addBoss(ctx,pid,get('보스'),get('난이도'),rid);changed=true;}
  if(sub==='보스제외') {p=service.removeBoss(ctx,pid,get('보스'),rid);changed=true;}
  if(sub==='복사') {requireCharacterOwner(ctx);await withPartyOwners(ctx,i,pid);p=service.copyParty(ctx,pid,get('이름'),rid);changed=true;}
  if(sub==='이름변경') {p=service.renameParty(ctx,pid,get('이름'),rid);changed=true;}
  if(sub==='보관'||sub==='복원') {const existing=service.getParty(ctx,pid,true);requireEditable(ctx,existing);requireRule(sub==='복원'?existing.archived:!existing.archived,sub==='복원'?'이미 활성 상태인 파티예요.':'이미 보관한 파티예요.');payload=view.archiveConfirmation(existing);}
  if(p) payload=await detail(ctx,i,p.id);
  return {payload,changed,mentions};
}

// 파티 만들기 입력창
export async function partyModals(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {service,tracker,createAndShow,getEligible,requireCharacterOwner,detail}=k;
  let payload: any,changed=false,mentions: Mentions|null=null;
  if(i.customId==='mp:modal:create') {
    requireCharacterOwner(ctx);
    // People come from the registrant dropdown; forms opened before this change used the @ picker and boss menus.
    let users=selectValues(i,'members');
    if(!users.length) try {users=[...(i.fields.getSelectedUsers('members')?.keys?.()??[])];} catch {users=[];}
    const values=[...selectValues(i,'bossA'),...selectValues(i,'bossB')];
    await getEligible(ctx,i,users);
    const s=service.snapshot(ctx),present=users.filter(u=>ctx.eligibleOwnerIds!.has(u)),picks=pickRepresentatives(s,present,tracker?.latestStats(ctx,s.characters.filter(c=>c.active&&present.includes(c.ownerId)).map(c=>c.id))??null);
    const absent=users.filter(u=>!ctx.eligibleOwnerIds!.has(u)).map(u=>`<@${u}>: 현재 채널/스레드 참가자가 아니에요.`);
    ({payload,mentions}=await createAndShow(ctx,i,{name:i.fields.getTextInputValue('name'),characterIds:picks.ids,bosses:bossesFromValues(values)},rid,[...absent,...picks.errors]));changed=true;
  }
  // 보스 추가 form: every tier's picks at once. Rule violations (same boss twice, over 12) are listed, not fatal.
  if(i.customId.startsWith('mp:modal:bossadd:')) {
    const [,,,pid,version]=i.customId.split(':'),picks=bossesFromValues([0,1,2,3,4].flatMap(n=>selectValues(i,`tier${n}`)));
    requireRule(picks.length,'추가할 보스를 하나 이상 골라 주세요.');
    const added: string[]=[],skipped: string[]=[];
    for(const [n,b] of picks.entries()) {
      const label=`${b.difficulty} ${bossById(b.bossId)?.name??b.bossId}`;
      if(service.getParty(ctx,pid).bosses.length>=MAX_PARTY_BOSSES) {skipped.push(`${label}: 보스는 파티당 최대 ${MAX_PARTY_BOSSES}개예요.`);continue;}
      try {service.addBoss(ctx,pid,b.bossId,b.difficulty,`${rid}:b${n}`,n===0?Number(version):undefined);added.push(label);}
      catch(error) {if(!(error instanceof DomainError)||error.code==='STALE'||error.code==='FORBIDDEN') throw error;skipped.push(`${label}: ${error.message}`);}
    }
    changed=added.length>0;payload=await detail(ctx,i,pid);
    payload.content=`보스 ${added.length}개를 추가했어요.${skipped.length?`\n건너뛴 항목:\n${skipped.slice(0,8).map(x=>`• ${x}`).join('\n')}`:''}`.slice(0,1900);
  }
  return {payload,changed,mentions};
}

// 파티 목록·상세·편성·보관 버튼
export async function partyButtons(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {service,getEligible,detail,withPartyOwners,candidate,requireCharacterOwner}=k;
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
  if(action==='copy') {requireCharacterOwner(ctx);await withPartyOwners(ctx,i,id);const p=service.copyParty(ctx,id,null,rid);changed=true;payload=await detail(ctx,i,p.id);}
  if(action==='archive') {const p=requireEditable(ctx,service.getParty(ctx,id,true),Number(a));payload=view.archiveConfirmation(p);}
  if(action==='confirmarchive') {
    requireEditable(ctx,service.getParty(ctx,id,true),Number(a));
    if(b==='restore') await withPartyOwners(ctx,i,id);
    service.archive(ctx,id,b==='store',rid,Number(a));changed=true;payload=await detail(ctx,i,id);
  }
  // 파티 해체: confirm first; the creator or a server manager (서버 관리) may disband.
  if(action==='disband') {
    const p=service.getParty(ctx,id,true);
    requireRule(p.creatorId===ctx.userId||ctx.isServerManager,'파티를 만든 사람 또는 서버 관리자만 해체할 수 있어요.','FORBIDDEN');
    requireRule(p.version===Number(a),'파티가 변경됐어요. 파티 정보를 다시 열어 주세요.','STALE');
    payload=view.disbandConfirmation(p);
  }
  if(action==='confirmdisband') {
    const p=service.disband(ctx,id,rid,Number(a));changed=true;
    payload={...view.partyList(service.snapshot(ctx),0,false),content:`**${view.safe(p.name)}** 파티를 해체했어요.`};
  }
  return {payload,changed,mentions};
}
