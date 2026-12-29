import type { GameView } from '@botc/contracts';

/** 界面文案集中在此，口径与设计稿 §9 一致；改文案不改组件。 */

export const PHASE_LABEL: Record<GameView['phase'], string> = {
  lobby: '大厅',
  setup: '配板',
  night: '夜晚',
  dawn: '黎明',
  day: '白天',
  nomination: '提名',
  voting: '投票',
  execution: '处决',
  ended: '已结束',
};

/** 阶段条只表达位置：7 段，不含大厅/配板。 */
export const PHASE_TRACK: Array<{ phase: GameView['phase']; label: string }> = [
  { phase: 'night', label: '夜晚' },
  { phase: 'dawn', label: '黎明' },
  { phase: 'day', label: '白天' },
  { phase: 'nomination', label: '提名' },
  { phase: 'voting', label: '投票' },
  { phase: 'execution', label: '处决' },
  { phase: 'ended', label: '结束' },
];

export const TEAM_LABEL: Record<string, string> = {
  townsfolk: '镇民',
  outsider: '外来者',
  minion: '爪牙',
  demon: '恶魔',
  traveler: '旅行者',
  fabled: '传奇',
};

export const TOKEN_LABEL: Record<string, string> = {
  poisoned: '中毒',
  drunk: '醉酒',
  mad: '疯狂',
  protected: '保护',
  custom: '自定义',
};

export const VIEW_LABEL: Record<GameView['me']['view'], string> = {
  st: '说书人',
  player: '玩家',
  spectator: '旁观',
};

export type ChannelTone = 'public' | 'announce' | 'direct' | 'whisper' | 'evil' | 'spectator';

/**
 * 频道配色只按 `id` 的白名单前缀取，不做权限与语义判断（§5.3）。
 * 未命中的一律用 public 色，保证新增频道也不会塌。
 */
export function channelToneOf(id: string): ChannelTone {
  if (id === 'st-announce') return 'announce';
  if (id === 'evil') return 'evil';
  if (id === 'spectator') return 'spectator';
  if (id === 'public') return 'public';
  if (id.startsWith('dm:st:')) return 'direct';
  if (id.startsWith('dm:')) return 'whisper';
  return 'public';
}

export const COPY = {
  nicknameRequired: '请先输入昵称',
  roomCodeRequired: '请输入房间码',
  authRequired: '建房需要先登录或注册账号（游客可加入别人的房间）。',
  guestHint: '当前是游客：可入座打完一整局，但不能建房或当说书人。',
  anonymousHint: '未登录：可加入别人的房间；建房需要账号。',
  createRoom: '创建房间（说书人）',
  joinRoom: '加入房间',
  startDeal: '发牌并进入夜晚',
  dealConfirm: '确认发牌？发牌后剧本与设置将锁定，玩家按座位就座。',
  chatEmpty: '这个频道还没有消息',
  chatEmptyHint: {
    public: '公共频道：全员可见，白天讨论用；夜间会被锁定。',
    'st-announce': '说书人公告：只读，重要信息由说书人发布。',
    evil: '邪恶密谈：仅邪恶阵营可见。',
    spectator: '旁观频道：旁观者之间的讨论，玩家不可见。',
    direct: '与说书人私聊：只有你与说书人可见。',
    whisper: '耳语频道：只有耳语双方与说书人可见。',
  } as Record<string, string>,
  noNomination: '当前没有进行中的投票',
  nightEmpty: '本夜无角色需要唤醒',
  noWhisper: '当前没有进行中的耳语',
  whisperHidden: '本局耳语关系已隐藏',
  composerDisabled: '当前频道只读',
  composerNight: '夜间公共频道已锁定，可直接与说书人私聊',
  offlineDraft: '未送达：网络恢复后可重试',
  reconnecting: '连接中断，正在重连…',
  connectionRestored: '连接已恢复',
  readOnly: '只读：当前操作不可用',
  voteHint: '投票即时公开：你点下后立刻出现在所有人的计票板上，且不可撤回。',
  stVoteHint: '投票即时公开，票型实时累计；阈值由服务端按存活人数计算。',
  nightPlayerHint: '被唤醒时信息会出现在说书人私聊；本夜进度与唤醒顺序不会显示。',
  customScriptNote: '自定义剧本（未经官方质保）：夜序、配比与图标可用性由提供者负责。',
  derivedNote: '配比由系统推算，可能与作者意图不同',
  scriptSource: '配比来源：剧本科表',
  importHint: '拖拽或选择官方格式 JSON（≤1 MB，5–200 个角色）',
  seatRingHint: '环上相邻座位按就座顺序判定，与线下座位一致。',
} as const;
