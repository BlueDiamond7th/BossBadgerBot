import { requireRule } from '../../core/errors.ts';
import * as view from '../views/index.ts';
import type { Ctx } from '../../core/types.ts';
import type { Kit, Outcome } from '../kit.ts';

export const specActions=['scheduler','schedulerpicker','schedulersync','selectscheduler','selectspec','spec','specpicker','specsync'];

// 스펙 변화·스케줄러 버튼
export async function specButtons(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {service,tracker,specs,scheduler}=k;
  const [,action,id,a,b]=i.customId.split(':'),selected=i.values?.[0];
  let payload: any,changed=false;
  if(action==='schedulerpicker') payload=view.schedulerPicker(service.snapshot(ctx),ctx.userId,Number(id));
  if(action==='scheduler'||action==='selectscheduler') payload=scheduler(ctx,selected??id,Number(a)||0,Number(b)||0);
  if(action==='schedulersync') {requireRule(tracker,'스케줄러 기능을 사용할 수 없어요.');const result=await tracker.syncScheduler(ctx,id);payload=scheduler(ctx,id);if(result.cached)payload.content='5분 이내 수집한 기록을 보여드려요.';}
  if(action==='specpicker') payload=view.specPicker(service.snapshot(ctx),Number(id));
  if(action==='selectspec'||action==='spec') payload=specs(ctx,selected??id,Number(a)||0,Number(b)||0);
  if(action==='specsync') {requireRule(tracker,'스펙 추적 기능을 사용할 수 없어요.');const result=await tracker.sync(ctx,id);changed=!result.cached;payload=specs(ctx,id);}
  return {payload,changed};
}
