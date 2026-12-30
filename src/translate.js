import { api, getCachedTranslation } from './db-client.js';
import { speakSnippetWithBestVoice } from './podcast.js';

export class TranslateController {
  constructor({ onApplyTranslation } = {}) {
    this.sheet = document.getElementById('translate-sheet');
    this.closeBtn = document.getElementById('close-translate-btn');
    this.langSelect = document.getElementById('translate-lang-select');
    this.runBtn = document.getElementById('run-translate-btn');
    this.sourceEl = document.getElementById('translate-source-text');
    this.outputEl = document.getElementById('translate-output-text');
    this.noteEl = document.getElementById('translate-engine-note');
    this.speakBtn = document.getElementById('speak-translation-btn');
    this.applyBtn = document.getElementById('apply-translation-btn');

    this.onApplyTranslation = onApplyTranslation;
    this.currentText = '';
    this.lastTranslation = '';
    this.activeAudio = null;

    this.closeBtn.addEventListener('click', () => this.close());
    this.sheet.addEventListener('click', (e) => {
      if (e.target === this.sheet) this.close();
    });
    this.runBtn.addEventListener('click', () => this.translate());
    this.langSelect.addEventListener('change', () => {
      if (this.currentText) this.translate();
    });
    this.speakBtn.addEventListener('click', () => this.speakTranslation());
    if (this.applyBtn) {
      this.applyBtn.addEventListener('click', () => {
        if (this.lastTranslation && this.onApplyTranslation) {
          this.onApplyTranslation(this.lastTranslation, this.langSelect.value || 'hi');
          this.close();
        }
      });
    }
  }

  open(text) {
    this.currentText = String(text || '').trim();
    this.lastTranslation = '';
    this.sourceEl.textContent =
      this.currentText || 'No selectable text detected on this page. Switch to Text View or select a passage.';
    this.outputEl.textContent = this.currentText ? 'Translating...' : '';
    this.noteEl.hidden = true;
    if (this.applyBtn) this.applyBtn.disabled = true;
    this.sheet.hidden = false;
    if (this.currentText) {
      this.translate();
    }
  }

  close() {
    this.sheet.hidden = true;
    this.stopAudio();
  }

  stopAudio() {
    if (this.activeAudio) {
      try {
        this.activeAudio.pause();
      } catch {
        // ignore
      }
      this.activeAudio = null;
    }
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  async translate() {
    if (!this.currentText) return;
    const targetLang = this.langSelect.value || 'hi';
    this.runBtn.disabled = true;
    this.outputEl.textContent = 'Translating...';
    this.noteEl.hidden = true;
    if (this.applyBtn) this.applyBtn.disabled = true;

    try {
      // 1. Offline/local translation cache first
      const cached = getCachedTranslation(this.currentText, targetLang);
      if (cached?.translatedText) {
        this.lastTranslation = cached.translatedText;
        this.outputEl.textContent = this.lastTranslation;
        this.noteEl.textContent = cached.note || 'Loaded from saved translations.';
        this.noteEl.hidden = false;
        if (this.applyBtn) this.applyBtn.disabled = false;
        return;
      }

      // 2. Free full neural backend cascade (Google / Microsoft / MyMemory) when online
      if (navigator.onLine) {
        const data = await api.translate(this.currentText, targetLang);
        this.lastTranslation = data.translatedText || '';
        this.outputEl.textContent = this.lastTranslation;
        if (data.note) {
          this.noteEl.textContent = data.note;
          this.noteEl.hidden = false;
        }
        if (this.applyBtn && this.lastTranslation) {
          this.applyBtn.disabled = false;
        }
        return;
      }

      // 3. Offline fallback: Chrome on-device Translator API if installed
      if ('Translator' in self && typeof self.Translator.availability === 'function') {
        const status = await Promise.race([
          self.Translator.availability({ sourceLanguage: 'en', targetLanguage: targetLang }),
          new Promise((resolve) => setTimeout(() => resolve('unavailable'), 800))
        ]);
        if (status === 'available' && typeof self.Translator.create === 'function') {
          const translator = await self.Translator.create({ sourceLanguage: 'en', targetLanguage: targetLang });
          const res = await translator.translate(this.currentText);
          if (res) {
            this.lastTranslation = res;
            this.outputEl.textContent = res;
            this.noteEl.textContent = 'Translated on-device (offline).';
            this.noteEl.hidden = false;
            if (this.applyBtn) this.applyBtn.disabled = false;
            return;
          }
        }
      }

      throw new Error('Connect to internet to translate new pages (previously translated pages work offline).');
    } catch (err) {
      this.outputEl.textContent = err.message || 'Translation failed.';
    } finally {
      this.runBtn.disabled = false;
    }
  }

  async speakTranslation() {
    if (!this.lastTranslation) return;
    this.stopAudio();
    this.speakBtn.textContent = '🔊 Playing...';
    try {
      this.activeAudio = await speakSnippetWithBestVoice(this.lastTranslation, this.langSelect.value || 'hi');
    } finally {
      setTimeout(() => {
        this.speakBtn.textContent = '🔊 Listen';
      }, 1200);
    }
  }
}
