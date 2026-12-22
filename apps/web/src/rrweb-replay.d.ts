declare module '@rrweb/replay' {
  export class Replayer {
    constructor(events: unknown[], config?: Record<string, unknown>);
    iframe: HTMLIFrameElement;
    setConfig(config: Record<string, unknown>): void;
    play(timeOffset?: number): void;
    pause(timeOffset?: number): void;
    destroy(): void;
    getCurrentTime(): number;
    on(event: string, callback: () => void): void;
  }
}
