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
  authRequired: '建房需要先登录或注册账号（游客可加入别人的房间）。',
  guestHint: '当前是游客：可入座打完一整局，但不能建房或当说书人。',
  anonymousHint: '未登录：可加入别人的房间；建房需要账号。',
  createRoom: '创建房间（说书人）',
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
  composerWhisperBusy: (peer: number) => `你正在与 ${peer} 号私聊，先退出才能与说书人私聊`,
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

/** 账号三页（设计 §15.6 / §15.7）：口径集中在这里，页面不内联长句。 */
export const AUTH_COPY = {
  loginTitle: '登录',
  loginSubtitle: '用邮箱登录。游客仍可直接进房游玩，账号用于建房、私有剧本与跨设备回座。',
  registerTitle: '注册账号',
  registerSubtitle: '昵称用于桌面显示，邮箱用于登录；邮箱注册后不可修改。',
  recoverTitle: '用恢复码恢复访问',
  recoverSubtitle: 'R1 不发送邮件：恢复码是唯一的自助找回方式，注册时只显示一次。',
  emailLoginHint: '旧版用户名账号可直接输入用户名登录，登录后到玩家主页补邮箱。',
  emailReadonly: '邮箱用于登录，不可修改。如需更换，请注销后重新注册。',
  passwordHint: '至少 10 位，建议混合字母与数字。',
  recoveryOnce: '恢复码只完整显示这一次，请复制并保存到安全位置。',
  recoverySaved: '我已将恢复码保存在安全位置',
  onlyCurrentDevice: '当前只有本机登录',
  logoutOthersConfirm: '确认退出其他所有设备？其他设备上的对局页面会断开，需要重新登录。',
  profileSaved: '昵称已更新。',
  passwordSaved: (revoked: number) =>
    revoked > 0 ? `密码已更新，其他 ${revoked} 个设备已退出。` : '密码已更新。',
  emailBound: '邮箱已绑定，之后不可修改。',
  guestUpgradeHint: '升级为账号不会丢失当前座位或历史对局。',
  nicknameRule: '昵称需 2–16 个字符',
  emailRule: '请输入有效的邮箱地址',
  passwordRule: '密码至少 10 位',
  confirmRule: '两次输入的密码不一致',
  required: '请填写全部必填项',
} as const;

/** 对局日志（§2.18 / 设计 §16.6）：文案集中在这里，组件不内联长句。 */
export const LOG_COPY = {
  scopePlayer: '仅显示：公聊、公共系统信息、与你有关的行动，以及你参与的私聊。',
  scopeSt: '可见全量：真实角色、夜间行动、全部私聊与标记变更。',
  retention: '事件只有文本摘要；聊天保留 30 天、事件保留 90 天，超期条目会缺失。',
  offline: '连接中断，日志可能不是最新；恢复后可查看新记录或加载更早。',
  loadEarlier: '加载更早',
  loadError: '加载更早失败，请检查连接后重试。',
  loadedAll: (total: number) => `已到对局开始 · 共 ${total} 条`,
  noEarlierFiltered: '当前筛选下没有更早的记录',
  emptyTitle: '本局还没有可显示的记录',
  emptyHintEmpty: '对局开始后，公聊、公共系统事件，以及与你有关的行动与私聊会出现在这里。',
  filterEmpty: '当前筛选下没有记录',
  emptyHint: '日志只包含文本摘要；试试切换记录类型、天数或频道。',
  forbiddenTitle: '无法查看该对局日志',
  forbiddenHint: '只有该局的玩家、旁观者与说书人可以查看。日志是只读视图，不提供任何对局操作。',
} as const;

/** 首次安装（§2.19 / 设计 §19）：口令与数据库口令都不回显、不落前端存储。 */
export const SETUP_COPY = {
  eyebrow: '首次安装',
  title: '初始化钟楼',
  subtitle: '安装口令来自服务器启动横幅。完成后入口永久关闭，进程会退出并由 systemd 拉起。',
  security: '请务必经 HTTPS 或 SSH 隧道访问：口令在明文链路上会被窃取。',
  tokenPlaceholder: '粘贴服务器控制台打印的口令',
  tokenInvalid: '口令不正确或已过期。请回服务器控制台确认最新口令。',
  dbTestHint: '先测试连接，通过后才能建库并迁移。',
  dbTestDisabled: '请先通过「测试连接」',
  dbUnreachable: '数据库不可达：确认主机/端口、网络与 pg_hba.conf。',
  dbAuthFailed: '用户名或密码不正确。',
  dbPermission: '该数据库用户没有建库权限，请授权或改用其他账号。',
  dbVersion: '需要 PostgreSQL 14 及以上版本。',
  migrationFailed: '迁移未完成：已执行的步骤会保留，修复后可重试；不会产生半个管理员账号。',
  migrating: '正在建库并迁移，请勿关闭页面；迁移中不支持取消。',
  adminHint: '超级管理员可以禁用用户、强制下线；本期不支持授予其他账号管理员权限。',
  doneTitle: '安装完成',
  closed: '安装入口已关闭。本实例已完成初始化，/setup 不再可用。',
  noStore: '口令只用于本次请求，不写入浏览器存储；刷新后需要重新粘贴。',
} as const;

/** 用户管理（§2.20 / 设计 §20）。 */
export const ADMIN_COPY = {
  title: '用户管理',
  subtitle: '禁用会立即失效登录与在线连接，但保留座位；强制下线只让会话失效。',
  forbiddenTitle: '没有访问权限',
  forbiddenHint: '用户管理只对管理员开放。若你认为这是误判，请联系实例管理员。',
  emptyTitle: '还没有其他用户',
  emptyHint: '注册用户会出现在这里。',
  emptyFilter: '没有匹配的用户',
  disableImpact: (sessions: number) =>
    `禁用后该账号无法登录，当前 ${sessions} 个会话立即失效；座位按断线处理，由说书人决定去留。`,
  enableImpact: '启用后该账号可以重新登录；不会自动恢复已失效的会话与原有座位。',
  logoutImpact: (sessions: number) =>
    `该账号当前 ${sessions} 个会话立即失效，需要重新登录；账号状态与座位不变。`,
  reasonLabel: '禁用原因',
  reasonPlaceholder: '2–100 字，写入审计，不对被禁用用户展示',
  reasonRule: '请填写 2–100 字的禁用原因',
  self: '不能操作自己',
  lastAdmin: '至少保留一名可用管理员，请先授予其他账号管理员权限。',
} as const;
