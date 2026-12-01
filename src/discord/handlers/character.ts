import { requireRule } from '../../core/errors.ts';
import * as view from '../views/index.ts';
import type { Ctx } from '../../core/types.ts';
import type { Kit, Outcome } from '../kit.ts';

export const characterActions=['accountsync','charadd','charcomplete','charpage','charremove','charselect','disconnect','disconnectask','register','roster','rosterall','rosterlvl','rosterowner'];

// /캐릭터: API 연결, 목록, 스펙·스케줄러, 수정·해제
export async function characterCommand(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {service,tracker,connections,onConnectionChanged,specs,connection,disconnect,imported,scheduler,rosterView}=k;
  const sub=i.options.getSubcommand(),get=n=>i.options.getString(n);
  let payload: any,changed=false;
  if(sub==='연결'||sub==='등록') payload=connection(ctx);
  if(sub==='연결해제') payload=disconnect(ctx);
  if(sub==='동기화') {connection(ctx);payload=await imported(ctx,await connections!.refresh(ctx));changed=true;onConnectionChanged();}
  if(sub==='스케줄러') payload=scheduler(ctx,get('캐릭터'));
  if(sub==='스케줄러갱신') {requireRule(tracker,'스케줄러 기능을 사용할 수 없어요.');const result=await tracker.syncScheduler(ctx,get('캐릭터'));payload=scheduler(ctx,get('캐릭터'));if(result.cached)payload.content='5분 이내 수집한 기록을 보여드려요.';}
  if(sub==='목록') {
    payload=await rosterView(ctx,i,service.snapshot(ctx),0,i.options.getUser('등록자')?.id??'all');
  }
  if(sub==='수정') {service.editCharacter(ctx,get('캐릭터'),{name:get('이름')??undefined},rid);changed=true;payload=await rosterView(ctx,i,service.snapshot(ctx),0,ctx.userId);}
  if(sub==='스펙') payload=specs(ctx,get('캐릭터'));
  if(sub==='스펙갱신') {requireRule(tracker,'스펙 추적 기능을 사용할 수 없어요.');const result=await tracker.sync(ctx,get('캐릭터'));changed=!result.cached;payload=specs(ctx,get('캐릭터'));}
  if(sub==='환산기록') {requireRule(tracker,'스펙 추적 기능을 사용할 수 없어요.');tracker.recordManual(ctx,get('캐릭터'),i.options.getNumber('수치'),get('종류'),rid);payload=specs(ctx,get('캐릭터'));}
  if(sub==='해제') {service.unregister(ctx,get('캐릭터'),rid);changed=true;payload={content:'내 캐릭터의 보스방 등록을 해제했어요. 과거 보관 데이터는 유지돼요.'};}
  return {payload,changed};
}

// API 키 입력창
export async function characterModals(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {connections,onConnectionChanged,connection,imported}=k;
  let payload: any,changed=false;
  if(i.customId==='mp:modal:register') payload=connection(ctx);
  if(i.customId==='mp:modal:apikey') {connection(ctx);payload=await imported(ctx,await connections!.connect(ctx,i.fields.getTextInputValue('apikey')));changed=true;onConnectionChanged();}
  return {payload,changed};
}

// API 연결·캐릭터 선택·캐릭터 목록 버튼
export async function characterButtons(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {service,connections,onConnectionChanged,connection,disconnect,imported,rosterView}=k;
  const [,action,id,a,b]=i.customId.split(':'),selected=i.values?.[0];
  let payload: any,changed=false;
  if(action==='register') payload=connection(ctx);
  if(action==='charadd'||action==='charremove') {connection(ctx);const draft=connections!.beginSelection(ctx,action==='charadd'?'add':'remove');payload=view.characterSelection(await connections!.loadSelectionPage(ctx,draft.id));}
  if(action==='charpage'||action==='charselect') {connection(ctx);const page=Number(a),draft=action==='charselect'?connections!.selection(ctx,id,page,i.values):await connections!.loadSelectionPage(ctx,id,page);payload=view.characterSelection(draft,page);}
  if(action==='charcomplete') {connection(ctx);const result=connections!.completeSelection(ctx,id);changed=true;onConnectionChanged();payload={...connection(ctx),content:result.removed!==undefined?`내 캐릭터 ${result.removed}개를 삭제했어요. 과거 파티·기록은 유지하며 자동 수집을 중단해요.`:`등록 완료: 추가 ${result.added}개 · 갱신 ${result.updated}개 · 이름 충돌 ${result.conflicts}개. 등록한 캐릭터만 자동 수집해요.`};}
  if(action==='accountsync') {connection(ctx);payload=await imported(ctx,await connections!.refresh(ctx));changed=true;onConnectionChanged();}
  if(action==='disconnectask') payload=disconnect(ctx);
  if(action==='disconnect') {connection(ctx);connections!.disconnect(ctx,id);payload={...connection(ctx),content:'내 API 연결을 해제했어요. 키를 삭제하고 자동 추적을 중단했습니다. 기존 캐릭터·파티·기록은 유지됩니다.'};}
  if(action==='roster') {
    payload=await rosterView(ctx,i,service.snapshot(ctx),Number(a)||0,id,Number(b)||0);
  }
  // Filters keep the other filter and restart from the first page.
  if(action==='rosterowner'||action==='rosterall'||action==='rosterlvl') {
    const owner=action==='rosterowner'?selected:action==='rosterall'?'all':id,minLevel=Number(action==='rosterlvl'?a:id)||0;
    requireRule(owner==='all'||/^[0-9A-Za-z_-]{1,32}$/.test(owner),'등록자를 다시 선택해 주세요.');
    payload=await rosterView(ctx,i,service.snapshot(ctx),0,owner,[0,285,290].includes(minLevel)?minLevel:0);
  }
  return {payload,changed};
}
