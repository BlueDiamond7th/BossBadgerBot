import { ButtonStyle } from 'discord.js';
import type { Schedule } from '../../store/schedules.ts';
import type { WorkspaceState } from '../../core/types.ts';
import { base, button, row, safe } from './common.ts';
import type { View } from './common.ts';

export function board(state: WorkspaceState,schedules: Schedule[]=[]): View {
  const count=state.characters.filter(c=>c.active).length, parties=state.parties.filter(p=>!p.archived);
  return {embeds:[base().setTitle('🍁 우리들의 보스방').setDescription('내 API 키로 캐릭터를 불러오고, 목록에서 골라 파티를 만들어 보세요.\n이 채널 또는 스레드 안에서 여러 파티와 파티별 보스를 관리해요.').addFields(
    {name:'등록 캐릭터',value:`${count}개`,inline:true},{name:'활성 파티',value:`${parties.length}개`,inline:true},
    {name:'파티 미리보기',value:parties.slice(0,6).map(p=>`• ${safe(p.name)} · ${p.characterIds.length}명 · 보스 ${p.bosses.length}개`).join('\n')||'아직 파티가 없어요. 파티 만들기부터 시작하세요.'},
    {name:'다음 보스 일정',value:schedules.slice(0,3).map(s=>`• ${safe(s.partyName)} · ${new Date(s.startAt).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',month:'2-digit',day:'2-digit',weekday:'short',hour:'2-digit',minute:'2-digit',hour12:false})}${s.status==='poll'?' · 투표 중':''}`).join('\n').slice(0,1000)||'등록된 일정이 없어요. 파티 정보에서 일정 잡기를 눌러 주세요.'}
  ).setFooter({text:'캐릭터 수 제한 없음 · API 연결은 본인만 · 편성은 파티 생성자/관리자'})],components:[
    // Actions first (connect, create, refresh), then places to look at.
    row(button('mp:register','내 API 키 연결',ButtonStyle.Primary),button('mp:create','파티 만들기',ButtonStyle.Primary),button('mp:board','새로고침')),
    row(button('mp:roster:all:0','캐릭터'),button('mp:parties:active:0','파티'),button('mp:parties:archived:0','보관함'),button('sc:list:0','일정 목록'),button('sc:mine:0','내 일정'))],allowedMentions:{parse:[]}};
}
