declare module "speech-synthesis-recorder" {
  interface SpeechSynthesisRecorderOptions {
    text: string;
    utteranceOptions?: {
      voice?: string;
      lang?: string;
      rate?: number;
      pitch?: number;
      volume?: number;
    };
    recorderOptions?: MediaRecorderOptions;
    dataType?: string;
  }

  interface SpeechSynthesisRecorderResult<T> {
    tts: SpeechSynthesisRecorder;
    data: T;
  }

  export default class SpeechSynthesisRecorder {
    constructor(options: SpeechSynthesisRecorderOptions);
    readonly mimeType: string;
    readonly utterance: SpeechSynthesisUtterance;
    readonly audioNode: HTMLAudioElement;
    readonly audioContext: AudioContext;
    start(text?: string): Promise<SpeechSynthesisRecorder>;
    blob(): Promise<SpeechSynthesisRecorderResult<Blob>>;
    arrayBuffer(blob?: Blob): Promise<SpeechSynthesisRecorderResult<ArrayBuffer>>;
    audioBuffer(): Promise<SpeechSynthesisRecorderResult<AudioBuffer>>;
  }
}
