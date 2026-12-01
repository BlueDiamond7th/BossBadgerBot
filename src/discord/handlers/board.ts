import * as view from '../views/index.ts';
import type { Ctx } from '../../core/types.ts';
import type { Kit, Outcome } from '../kit.ts';

export const boardActions=['board'];

// /보스방
export async function boardCommand(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {service,schedules}=k;
  const sub=i.options.getSubcommand();
  let payload: any,changed=false;
  if(sub==='시작') {service.start(ctx,rid);changed=true;}
  payload=view.board(service.snapshot(ctx),schedules?.list(ctx)??[]);
  return {payload,changed};
}

// 관리판 버튼
export async function boardButtons(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {service,schedules}=k;
  const [,action]=i.customId.split(':');
  let payload: any,changed=false;
  if(action==='board') {payload=view.board(service.snapshot(ctx),schedules?.list(ctx)??[]);changed=true;}
  return {payload,changed};
}
