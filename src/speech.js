export function createSpeech(synthesis, Utterance) {
  const available = !!synthesis && typeof Utterance === 'function';
  let reading;

  function clear() {
    const { button, label } = reading;
    reading = undefined;
    button.removeAttribute('data-reading');
    button.setAttribute('aria-label', label + 'を読み上げる');
  }

  function stop() {
    if (!reading) return;
    clear();
    synthesis.cancel();
  }

  function toggle(button, text, label) {
    if (!available) return;
    const sameButton = reading?.button === button;
    stop();
    if (sameButton) return;

    const utterance = new Utterance(text);
    utterance.lang = 'en-US';
    utterance.rate = 1;
    function finish() {
      if (reading?.utterance === utterance) clear();
    }
    utterance.onend = utterance.onerror = finish;
    reading = { utterance, button, label };
    button.setAttribute('data-reading', '');
    button.setAttribute('aria-label', label + 'の読み上げを停止する');
    try {
      synthesis.speak(utterance);
    } catch (error) {
      finish();
      throw error;
    }
  }

  return { available, stop, toggle };
}
