import { ActionRowBuilder, ButtonStyle, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import type { SelectionDraft } from '../../store/connections.ts';
import { button, home, pager, paginate, row, truncate } from './common.ts';
import type { View } from './common.ts';
import { power } from './roster.ts';
import { stamp } from './spec.ts';

export function registrationModal() {
  return new ModalBuilder().setCustomId('mp:modal:apikey').setTitle('내 API 키 연결').addComponents(row(new TextInputBuilder().setCustomId('apikey').setLabel('캐릭터를 선택해 등록할 개인 API 키').setPlaceholder('메이플스토리용 API 키 · 채팅에 보내지 마세요').setStyle(TextInputStyle.Short).setRequired(true).setMinLength(20).setMaxLength(512)));
}

export function connectionPanel(status: {configured: boolean; connected: boolean; importedAt: number|null; count: number}): View {
  const text=status.connected?`내 API 키가 연결되어 있어요. 내 등록 캐릭터 ${status.count}개 · 마지막 동기화 ${stamp(status.importedAt)}`:'내 메이플스토리 API 키를 연결해 등록할 캐릭터를 선택하세요.';
  const buttons=[button('mp:apikey',status.connected?'API 키 교체':'API 키 입력',ButtonStyle.Primary,!status.configured)];
  if(status.connected)buttons.push(button('mp:charadd','캐릭터 추가',ButtonStyle.Success),button('mp:accountsync','계정 목록 갱신'));
  buttons.push(button('mp:charremove','캐릭터 삭제',ButtonStyle.Danger));
  return {content:`${text}\n\nAPI 연결 → 캐릭터 여러 개 선택 → 등록 완료 순서로 진행해요. **선택해 등록한 캐릭터만 현재 보스방에 공개**됩니다. 계정 목록 갱신으로 새 캐릭터가 자동 등록되지는 않아요.\n키는 암호화 저장하며 응답에 표시하지 않습니다. 등록한 API 캐릭터만 스펙은 하루 한 번, 본인 전용 스케줄러는 매시간 수집을 시도해요.\n${status.configured?'API 연결 해제 시 저장된 키를 삭제하고 자동 수집을 중단합니다.':'서버 운영자가 API_KEY_ENCRYPTION_KEY를 먼저 설정해야 해요.'}`,embeds:[],components:[row(...buttons),...(status.connected?[row(button('mp:disconnectask','API 연결 해제',ButtonStyle.Danger))]:[]),home()],allowedMentions:{parse:[]}};
}
export function characterSelection(draft: SelectionDraft,page=0): View {
  const list=paginate(draft.items,page,25),removing=draft.mode==='remove',components: ActionRowBuilder<any>[]=[];
  if(list.items.length)components.push(row(new StringSelectMenuBuilder().setCustomId(`mp:charselect:${draft.id}:${list.page}`).setPlaceholder(removing?'삭제할 내 캐릭터 여러 개 선택':'등록할 캐릭터 여러 개 선택').setMinValues(0).setMaxValues(list.items.length).addOptions(list.items.map(c=>({label:truncate(`${c.level!=null?`Lv.${c.level} `:''}${c.name} · 전투력 ${c.combatPower!=null?power(c.combatPower):'조회 불가'}`),description:truncate(`${c.world??'월드 미확인'} · ${c.job??'직업 미확인'}`),value:c.value,default:draft.selected.has(c.value)})))));
  components.push(pager(`mp:charpage:${draft.id}`,list.page,list.pages),row(button(`mp:charcomplete:${draft.id}`,removing?'선택 캐릭터 삭제':'등록 완료',removing?ButtonStyle.Danger:ButtonStyle.Success,draft.selected.size===0),button('mp:register','취소')),home());
  return {content:`${removing?'삭제할 내 캐릭터':'등록할 캐릭터'}를 여러 개 선택한 뒤 **${removing?'선택 캐릭터 삭제':'등록 완료'}**를 눌러 주세요.\n${list.page+1}/${list.pages} 페이지 · 후보 ${list.total}개 · 선택 ${draft.selected.size}개\n전투력 높은 순 · 전투력은 조회 시점 기준이며 1시간 동안 재사용해요.\n페이지를 이동해도 선택은 유지돼요. ${removing?'현재 파티에 편성 중이면 먼저 파티에서 제외해 주세요. 삭제해도 과거 기록은 보존합니다.':'선택 전 계정 목록은 본인에게만 보여요.'}${list.total?'':'\n선택 가능한 캐릭터가 없어요.'}`,embeds:[],components,allowedMentions:{parse:[]}};
}
export function disconnectConfirmation(version: string): View {
  return {content:'이 보스방의 내 API 연결을 해제할까요? 저장된 키와 캐릭터 API 연결 정보를 삭제하고 자동 수집을 중단합니다. 이미 등록한 캐릭터·파티·기록은 유지하며, API 이력에는 보관 기간이 적용됩니다.',embeds:[],components:[row(button(`mp:disconnect:${version}`,'API 연결 해제',ButtonStyle.Danger),button('mp:register','취소')),home()],allowedMentions:{parse:[]}};
}
