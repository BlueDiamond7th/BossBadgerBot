import { requireRule } from '../../core/errors.ts';
import { parseMeso, parseRatios, equalRatios, MAX_SPLIT } from '../../core/money.ts';
import * as view from '../views/index.ts';
import type { View } from '../views/common.ts';
import type { Ctx } from '../../core/types.ts';
import { selectValues } from '../kit.ts';
import type { Kit, Outcome } from '../kit.ts';

export const distributionActions=['calcadj','calcmvp','calcpick','calcratio','calcshow','distlist','distmvp','distno','distopen','distyes','dradj','drapply','drpick','drratio'];

// /분배
export async function distributionCommand(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {service,distributions,need}=k;
  const sub=i.options.getSubcommand(),get=n=>i.options.getString(n),pid=get('파티');
  let payload: any;
  if(sub==='목록') payload=view.distList(service.getParty(ctx,pid,true),need(distributions,'분배').list(ctx,pid),0);
  return {payload};
}

// 분배금 계산기·분배수익 입력창
export async function distributionModals(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {distributions,need,editPublic,getEligible}=k;
  const [,,kind,id,seller]=i.customId.split(':');
  let payload: any,changed=false,publicPost: View|null=null,publicRecordId: string|null=null;
  if(i.customId==='mp:modal:calc') {
    const n=Number(i.fields.getStringSelectValues('members')?.[0]);
    requireRule(Number.isInteger(n)&&n>=1&&n<=MAX_SPLIT,`분배 인원수는 1~${MAX_SPLIT}명 중에서 골라 주세요.`);
    payload=view.calcCard({price:parseMeso(i.fields.getTextInputValue('price')),ratios:equalRatios(n)});
  }
  if(kind==='distadd') {
    // The distributor comes from the party-member dropdown (older forms used the @ picker).
    const book=need(distributions,'분배');let sellerId: string|undefined=selectValues(i,'seller')[0];
    if(!sellerId) try {sellerId=i.fields.getSelectedUsers('seller')?.first()?.id;} catch {sellerId=undefined;}
    requireRule(sellerId,'분배자를 선택해 주세요.');book.requireSeller(ctx,id,sellerId);
    await getEligible(ctx,i,[sellerId]);requireRule(ctx.eligibleOwnerIds!.has(sellerId),'분배자가 현재 채널/스레드 참가자가 아니에요.','NOT_MEMBER');
    const record=book.create(ctx,{partyId:id,sellerId,item:i.fields.getTextInputValue('item'),price:i.fields.getTextInputValue('price')},rid);
    publicPost=view.distCard(record);publicRecordId=record.id;changed=true;payload={content:'분배수익을 기록하고 결과를 채널에 게시했어요. 파티 화면의 추가 분배수익에도 표시돼요.'};
  }
  if(kind==='dist') {
    const book=need(distributions,'분배');book.requireSeller(ctx,id,seller);
    await getEligible(ctx,i,[seller]);requireRule(ctx.eligibleOwnerIds!.has(seller),'판매자가 현재 채널/스레드 참가자가 아니에요.','NOT_MEMBER');
    const record=book.create(ctx,{partyId:id,sellerId:seller,item:i.fields.getTextInputValue('item'),price:i.fields.getTextInputValue('price')},rid);
    publicPost=view.distCard(record);payload={content:'분배금 계산 결과를 채널에 게시했어요.'};
  }
  if(kind==='distedit') {
    const record=need(distributions,'분배').update(ctx,id,{item:i.fields.getTextInputValue('item'),price:i.fields.getTextInputValue('price'),memberCount:i.fields.getTextInputValue('members')});
    payload=view.distCard(record);await editPublic(i,payload);payload.content='분배 기록을 수정하고 수정 로그를 저장했어요.';
  }
  return {payload,changed,publicPost,publicRecordId};
}

// 분배금 계산기·분배수익 버튼
export async function distributionButtons(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {service,distributions,need,editPublic,calcFrom,sellerRecord,refreshCard}=k;
  const [,action,id,a,b]=i.customId.split(':'),selected=i.values?.[0];
  let payload: any,changed=false;
  // Buttons from the old "분배할 아이템이 있나요?" flow.
  if(action==='distno'||action==='distyes') payload={content:'분배 방식이 바뀌었어요. 파티 화면의 분배수익 추가를 눌러 주세요.',components:[view.backToParty(id),view.home()]};
  if(['calcadj','calcpick','calcratio','calcshow','calcmvp'].includes(action)) {
    const state=calcFrom(id,a,b),index=action==='calcpick'?Number(selected):Number(i.customId.split(':')[5]);
    if(action==='calcadj') payload=view.calcRatioEditor(state);
    if(action==='calcpick'||action==='calcratio') {
      requireRule(Number.isInteger(index)&&index>=0&&index<state.ratios.length,'비율을 바꿀 사람을 다시 골라 주세요.');
      if(action==='calcratio') state.ratios[index]=parseRatios(selected)[0];
      payload=view.calcRatioEditor(state,index);
    }
    if(action==='calcshow') payload=view.calcCard(state,'분배 비율을 반영했어요.');
    // Buttons on older messages: the MVP discount no longer exists.
    if(action==='calcmvp') payload=view.calcCard(state,'MVP 할인은 없어졌어요. 모두 같은 금액을 받도록 계산해요.');
  }
  if(action==='dradj') {const {record,ratios}=sellerRecord(ctx,id,a);payload=view.distRatioEditor(record,ratios);}
  if(action==='drpick'||action==='drratio') {
    const {record,ratios}=sellerRecord(ctx,id,a),index=action==='drpick'?Number(selected):Number(b);
    requireRule(Number.isInteger(index)&&index>=0&&index<ratios.length,'비율을 바꿀 캐릭터를 다시 골라 주세요.');
    if(action==='drratio') ratios[index]=parseRatios(selected)[0];
    payload=view.distRatioEditor(record,ratios,index);
  }
  if(action==='drapply') {
    const {ratios}=sellerRecord(ctx,id,a),record=need(distributions,'분배').update(ctx,id,{ratios});
    await refreshCard(i,record);changed=true;
    payload={...view.distCard(record),content:'분배 비율을 반영하고 수정 로그를 저장했어요.'};
  }
  if(action==='distlist') payload=view.distList(service.getParty(ctx,id,true),need(distributions,'분배').list(ctx,id),Number(a));
  if(action==='distopen') payload=view.distCard(need(distributions,'분배').get(ctx,selected));
  // Buttons on older cards: the MVP discount no longer exists.
  if(action==='distmvp') payload={...view.distCard(need(distributions,'분배').get(ctx,id)),content:'MVP 할인은 없어졌어요. 모두 같은 금액을 받도록 계산해요.'};
  return {payload,changed};
}
