(() => {
  'use strict';

  let speech;
  const ogg = (url) => /\.ogg(?:[?#]|$)/i.test(url);

  function stop() {
    if (!speech) return;
    speech.onend = speech.onerror = null;
    speech = null;
    window.speechSynthesis.cancel();
  }

  window.TifoAudioFallback = {
    needsSpeech(player, url) {
      return ogg(url) && !player.canPlayType('audio/ogg; codecs="opus"');
    },
    speak(url, text, finish, notify) {
      if (!ogg(url)) return false;
      if (!text || !window.speechSynthesis || !window.SpeechSynthesisUtterance) {
        finish();
        notify('此浏览器无法播放这段音频。可以在较新的浏览器中收听原音。');
        return true;
      }
      stop();
      const utterance = new SpeechSynthesisUtterance(text);
      speech = utterance;
      utterance.lang = 'en-GB';
      utterance.rate = .9;
      utterance.onend = () => {
        speech = null;
        finish();
      };
      utterance.onerror = () => {
        speech = null;
        finish();
        notify('英式语音暂未播放，请点一下重播。');
      };
      try {
        window.speechSynthesis.speak(utterance);
        notify('原音暂不可用，已切换到英式语音。若未听到，请点重播。');
      } catch {
        utterance.onerror();
      }
      return true;
    },
    stop,
  };
})();
