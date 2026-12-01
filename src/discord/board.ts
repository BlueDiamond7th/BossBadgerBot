import { board } from './views/board.ts';
import { errorCode } from '../core/errors.ts';
import type { PartyService } from '../store/party-service.ts';
import type { ScheduleService } from '../store/schedules.ts';
import type { Ctx } from '../core/types.ts';

/** Anything with a channel and a unique id: an interaction, or a synthetic one from a background job. */
export interface BoardSource { channel: any; id: string }
export type BoardRefresher=(source: BoardSource,ctx: Ctx)=>Promise<void>;

// Serialize refreshes per thread and read the latest DB state inside the queue.
export function createBoardRefresher(service: PartyService,schedules: ScheduleService|null=null): BoardRefresher {
  const queues=new Map<string,Promise<void>>();
  return async (i,ctx)=>{
    const key=`${ctx.guildId}:${ctx.threadId}`;
    const prior=queues.get(key)??Promise.resolve();
    const current=prior.catch(()=>{}).then(async()=>{
      const state=service.snapshot(ctx),payload=board(state,schedules?.list(ctx)??[]),channel=i.channel;
      if(channel.joinable) await channel.join();
      if(state.boardMessageId) {
        try {const message=await channel.messages.fetch(state.boardMessageId);await message.edit(payload);return;}
        catch(error) {if(errorCode(error)!==10008) throw error;}
      }
      const sent=await channel.send(payload);
      service.setBoard(ctx,sent.id,`${i.id}:board`);
    });
    queues.set(key,current);
    try {await current;} finally {if(queues.get(key)===current) queues.delete(key);}
  };
}
