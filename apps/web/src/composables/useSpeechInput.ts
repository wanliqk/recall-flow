import { onBeforeUnmount, ref } from 'vue';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function useSpeechInput(lang = 'zh-CN') {
  const isSupported = ref(Boolean(getSpeechRecognitionCtor()));
  const isListening = ref(false);
  const interimText = ref('');
  const notice = ref('');
  let recognition: SpeechRecognitionLike | null = null;

  function stop() {
    if (recognition) {
      try {
        recognition.stop();
      } catch {
        // Ignore stop errors
      }
    }
    isListening.value = false;
    interimText.value = '';
  }

  function start(onFinalText: (text: string) => void) {
    notice.value = '';
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      isSupported.value = false;
      notice.value = '当前浏览器不支持原生语音识别，请直接使用键盘输入。';
      return;
    }

    if (isListening.value) {
      stop();
      return;
    }

    try {
      const instance = new Ctor();
      instance.lang = lang;
      instance.continuous = true;
      instance.interimResults = true;

      instance.onresult = (event) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const transcript = result?.[0]?.transcript ?? '';
          if (!transcript) continue;
          if (result?.isFinal) {
            onFinalText(transcript);
          } else {
            interim += transcript;
          }
        }
        interimText.value = interim;
      };

      instance.onerror = (event) => {
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          notice.value = '未授予麦克风权限，已回退键盘输入（不会记错）。';
        } else if (event.error !== 'aborted' && event.error !== 'no-speech') {
          notice.value = '语音识别暂时不可用，请继续使用键盘输入（不会记错）。';
        }
        isListening.value = false;
        interimText.value = '';
      };

      instance.onend = () => {
        isListening.value = false;
        interimText.value = '';
      };

      recognition = instance;
      isListening.value = true;
      instance.start();
    } catch {
      isListening.value = false;
      notice.value = '无法启动语音识别，请继续使用键盘输入。';
    }
  }

  onBeforeUnmount(() => {
    if (recognition) {
      try {
        recognition.abort();
      } catch {
        // Ignore
      }
      recognition = null;
    }
  });

  return {
    isSupported,
    isListening,
    interimText,
    notice,
    start,
    stop,
  };
}
