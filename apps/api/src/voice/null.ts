import type { VoiceProvider } from './provider';

/** 空实现：本期不产生任何副作用，也不暴露任何语音端点（§2.10 / D16）。 */
export class NullVoiceProvider implements VoiceProvider {
  async ensureRoom(): Promise<void> {}

  /** 不签发真实 token，返回空串；调用方本期不会走到这里。 */
  async issueToken(): Promise<string> {
    return '';
  }

  async move(): Promise<void> {}

  async setPublish(): Promise<void> {}
}
