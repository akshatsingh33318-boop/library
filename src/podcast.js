import { api } from './db-client.js';

const SPEEDS = [0.75, 1.0, 1.25, 1.5, 2.0];

const CLOUD_VOICES = [
  { id: 'cloud:en-IN-NeerjaNeural', label: 'Neerja · English (India) HD' },
  { id: 'cloud:en-IN-PrabhatNeural', label: 'Prabhat · English (India) HD' },
  { id: 'cloud:hi-IN-SwaraNeural', label: 'Swara · Hindi (हिंदी) HD' },
  { id: 'cloud:hi-IN-MadhurNeural', label: 'Madhur · Hindi (हिंदी) HD' },
  { id: 'cloud:en-US-AriaNeural', label: 'Aria · English (US) HD' },
  { id: 'cloud:en-GB-SoniaNeural', label: 'Sonia · English (UK) HD' }
];

export class PodcastPlayer {
  constructor({ onSentenceHighlight, onRequestNextPage, onRequestPrevPage, onStatusChange, onVisibilityChange }) {
    this.bar = document.getElementById('podcast-bar');
    this.thumb = document.getElementById('podcast-cover-thumb');
    this.bookNameEl = document.getElementById('podcast-book-name');
    this.statusEl = document.getElementById('podcast-status-text');
    this.playBtn = document.getElementById('podcast-play-btn');
    this.prevBtn = document.getElementById('podcast-prev-btn');
    this.nextBtn = document.getElementById('podcast-next-btn');
    this.speedBtn = document.getElementById('podcast-speed-btn');
    this.voiceSelect = document.getElementById('podcast-voice-select');
    this.closeBtn = document.getElementById('podcast-close-btn');

    this.onSentenceHighlight = onSentenceHighlight;
    this.onRequestNextPage = onRequestNextPage;
    this.onRequestPrevPage = onRequestPrevPage;
    this.onStatusChange = onStatusChange;
    this.onVisibilityChange = onVisibilityChange;

    this.isOpen = false;
    this.isPlaying = false;
    this.speedIdx = 1; // 1.0x
    this.sentences = [];
    this.sentenceIndex = 0;
    this.systemVoices = [];
    this.selectedVoiceId = CLOUD_VOICES[0].id;
    this.bookTitle = '';
    this.currentPage = 1;
    this.totalPages = 1;
    this.utteranceToken = 0;
    this.audio = new Audio();
    this.audioCache = new Map();
    this.prefetchInFlight = new Set();

    this.initVoices();
    this.bindEvents();
  }

  initVoices() {
    const populate = () => {
      this.systemVoices = ('speechSynthesis' in window ? window.speechSynthesis.getVoices() : []) || [];
      this.voiceSelect.innerHTML = '';

      const cloudGroup = document.createElement('optgroup');
      cloudGroup.label = 'Free Neural Voices (Online)';
      for (const cv of CLOUD_VOICES) {
        const opt = document.createElement('option');
        opt.value = cv.id;
        opt.textContent = cv.label;
        cloudGroup.appendChild(opt);
      }
      this.voiceSelect.appendChild(cloudGroup);

      if (this.systemVoices.length > 0) {
        const sysGroup = document.createElement('optgroup');
        sysGroup.label = 'Device Offline Voices';
        const preferred = this.systemVoices.filter((v) => v.lang.startsWith('en') || v.lang.startsWith('hi')).concat(
          this.systemVoices.filter((v) => !v.lang.startsWith('en') && !v.lang.startsWith('hi'))
        );
        preferred.slice(0, 20).forEach((v) => {
          const opt = document.createElement('option');
          opt.value = `sys:${v.voiceURI}`;
          opt.textContent = `${v.name.slice(0, 22)} (${v.lang})`;
          sysGroup.appendChild(opt);
        });
        this.voiceSelect.appendChild(sysGroup);
      }

      this.voiceSelect.value = this.selectedVoiceId;
      if (!this.voiceSelect.value) {
        this.selectedVoiceId = CLOUD_VOICES[0].id;
        this.voiceSelect.value = this.selectedVoiceId;
      }
    };

    populate();
    if ('speechSynthesis' in window) {
      window.speechSynthesis.addEventListener('voiceschanged', populate);
    }
  }

  bindEvents() {
    this.playBtn.addEventListener('click', () => this.togglePlay());
    this.prevBtn.addEventListener('click', () => this.skip(-1));
    this.nextBtn.addEventListener('click', () => this.skip(1));
    this.speedBtn.addEventListener('click', () => this.cycleSpeed());
    this.voiceSelect.addEventListener('change', () => {
      this.selectedVoiceId = this.voiceSelect.value;
      if (this.isPlaying) {
        this.speakCurrent();
      }
    });
    this.closeBtn.addEventListener('click', () => this.close());
  }

  open({ book, page, sentences }) {
    this.isOpen = true;
    this.bar.hidden = false;
    this.bookTitle = book.title;
    this.thumb.src = book.coverUrl || '/icons/icon-192.png';
    this.bookNameEl.textContent = book.title;
    this.onVisibilityChange?.(true);
    this.loadPage(page, book.pageCount, sentences, false);
  }

  close() {
    this.stop();
    this.isOpen = false;
    this.bar.hidden = true;
    this.onSentenceHighlight(-1);
    this.onStatusChange?.(false);
    this.onVisibilityChange?.(false);
  }

  loadPage(page, totalPages, sentences, autoContinue = false) {
    this.currentPage = page;
    this.totalPages = totalPages;
    this.sentences = Array.isArray(sentences) ? sentences : [];
    this.sentenceIndex = 0;
    this.updateStatus();

    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: this.bookTitle,
          artist: `Page ${page} of ${totalPages}`,
          album: 'library Podcast Mode',
          artwork: [{ src: this.thumb.src || '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }]
        });
        navigator.mediaSession.setActionHandler('play', () => this.play());
        navigator.mediaSession.setActionHandler('pause', () => this.pause());
        navigator.mediaSession.setActionHandler('previoustrack', () => this.skip(-1));
        navigator.mediaSession.setActionHandler('nexttrack', () => this.skip(1));
      } catch {
        // Ignore if MediaSession restricted
      }
    }

    if (autoContinue && this.isPlaying) {
      if (this.sentences.length > 0) {
        this.speakCurrent();
      } else if (this.currentPage < this.totalPages) {
        this.onRequestNextPage?.();
      } else {
        this.pause();
      }
    }
  }

  togglePlay() {
    if (this.isPlaying) this.pause();
    else this.play();
  }

  play(startFromSentence = null) {
    if (typeof startFromSentence === 'number') {
      this.sentenceIndex = Math.max(0, Math.min(startFromSentence, this.sentences.length - 1));
    }
    if (this.sentences.length === 0) {
      if (this.currentPage < this.totalPages) {
        this.isPlaying = true;
        this.playBtn.textContent = '⏸';
        this.onRequestNextPage?.();
      } else {
        this.statusEl.textContent = `Page ${this.currentPage} has no readable text.`;
      }
      return;
    }
    this.isPlaying = true;
    this.playBtn.textContent = '⏸';
    this.onStatusChange?.(true);
    this.speakCurrent();
  }

  stopAudioOnly() {
    try {
      this.audio.onended = null;
      this.audio.onerror = null;
      this.audio.pause();
      this.audio.removeAttribute('src');
    } catch {
      // ignore
    }
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  pause() {
    this.utteranceToken++;
    this.isPlaying = false;
    this.playBtn.textContent = '▶';
    this.stopAudioOnly();
    this.updateStatus();
    this.onStatusChange?.(false);
  }

  stop() {
    this.pause();
    this.sentenceIndex = 0;
    this.onSentenceHighlight(-1);
  }

  skip(delta) {
    const nextIdx = this.sentenceIndex + delta;
    if (nextIdx < 0) {
      if (this.currentPage > 1) {
        this.onRequestPrevPage?.();
      } else {
        this.sentenceIndex = 0;
        if (this.isPlaying) this.speakCurrent();
      }
      return;
    }
    if (nextIdx >= this.sentences.length) {
      if (this.currentPage < this.totalPages) {
        this.onRequestNextPage?.();
      } else {
        this.pause();
      }
      return;
    }
    this.sentenceIndex = nextIdx;
    if (this.isPlaying) {
      this.speakCurrent();
    } else {
      this.onSentenceHighlight(this.sentenceIndex);
      this.updateStatus();
    }
  }

  cycleSpeed() {
    this.speedIdx = (this.speedIdx + 1) % SPEEDS.length;
    const rate = SPEEDS[this.speedIdx];
    this.speedBtn.textContent = `${rate.toFixed(rate % 1 === 0 ? 1 : 2).replace(/\.00$/, '.0')}×`;
    if (this.audio && !this.audio.paused) {
      this.audio.playbackRate = rate;
    } else if (this.isPlaying && this.selectedVoiceId.startsWith('sys:')) {
      this.speakCurrent();
    }
  }

  resolveCloudVoiceForText(text) {
    const rawVoice = this.selectedVoiceId.startsWith('cloud:')
      ? this.selectedVoiceId.slice(6)
      : CLOUD_VOICES[0].id.slice(6);
    if (/[\u0900-\u097F]/.test(text) && !rawVoice.startsWith('hi-')) {
      return rawVoice.includes('Prabhat') || rawVoice.includes('Madhur')
        ? 'hi-IN-MadhurNeural'
        : 'hi-IN-SwaraNeural';
    }
    return rawVoice;
  }

  async getOrFetchAudioUrl(text, voice) {
    const key = `${voice}::${text}`;
    if (this.audioCache.has(key)) return this.audioCache.get(key);
    const buf = await api.ttsAudio(text, voice);
    const blobUrl = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' }));
    if (this.audioCache.size > 40) {
      const oldestKey = this.audioCache.keys().next().value;
      const oldUrl = this.audioCache.get(oldestKey);
      this.audioCache.delete(oldestKey);
      if (oldUrl) URL.revokeObjectURL(oldUrl);
    }
    this.audioCache.set(key, blobUrl);
    return blobUrl;
  }

  prefetchNext() {
    if (!navigator.onLine || !this.selectedVoiceId.startsWith('cloud:')) return;
    const nextText = this.sentences[this.sentenceIndex + 1];
    if (!nextText) return;
    const voice = this.resolveCloudVoiceForText(nextText);
    const key = `${voice}::${nextText}`;
    if (this.audioCache.has(key) || this.prefetchInFlight.has(key)) return;
    this.prefetchInFlight.add(key);
    this.getOrFetchAudioUrl(nextText, voice)
      .catch(() => {})
      .finally(() => this.prefetchInFlight.delete(key));
  }

  advanceAfterSentence(token) {
    if (token !== this.utteranceToken || !this.isPlaying) return;
    if (this.sentenceIndex + 1 < this.sentences.length) {
      this.sentenceIndex++;
      this.speakCurrent();
    } else if (this.currentPage < this.totalPages) {
      this.onRequestNextPage?.();
    } else {
      this.pause();
      this.statusEl.textContent = 'Finished book';
    }
  }

  async speakCurrent() {
    this.stopAudioOnly();
    const text = this.sentences[this.sentenceIndex];
    if (!text) return;

    const token = ++this.utteranceToken;
    this.onSentenceHighlight(this.sentenceIndex);
    this.updateStatus();

    const useCloud = this.selectedVoiceId.startsWith('cloud:') && navigator.onLine;
    if (useCloud) {
      try {
        this.statusEl.textContent = `Loading audio · Page ${this.currentPage} of ${this.totalPages}`;
        const voice = this.resolveCloudVoiceForText(text);
        const blobUrl = await this.getOrFetchAudioUrl(text, voice);
        if (token !== this.utteranceToken || !this.isPlaying) return;

        this.updateStatus();
        this.audio.src = blobUrl;
        this.audio.playbackRate = SPEEDS[this.speedIdx];
        this.audio.onended = () => this.advanceAfterSentence(token);
        this.audio.onerror = () => {
          if (token !== this.utteranceToken) return;
          this.speakViaSpeechSynthesis(text, token);
        };
        await this.audio.play();
        this.prefetchNext();
        return;
      } catch {
        if (token !== this.utteranceToken || !this.isPlaying) return;
        // Fall through cleanly to device speechSynthesis
      }
    }

    this.speakViaSpeechSynthesis(text, token);
  }

  speakViaSpeechSynthesis(text, token) {
    if (!('speechSynthesis' in window) || this.systemVoices.length === 0) {
      this.isPlaying = false;
      this.playBtn.textContent = '▶';
      this.statusEl.textContent = navigator.onLine
        ? 'Tap Play again to retry audio narrator.'
        : 'Offline narration requires a device system voice.';
      this.onStatusChange?.(false);
      return;
    }

    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = SPEEDS[this.speedIdx];
    const targetURI = this.selectedVoiceId.startsWith('sys:') ? this.selectedVoiceId.slice(4) : '';
    const isHindi = /[\u0900-\u097F]/.test(text);
    const voice =
      this.systemVoices.find((v) => v.voiceURI === targetURI) ||
      (isHindi ? this.systemVoices.find((v) => v.lang.startsWith('hi')) : null) ||
      this.systemVoices[0];
    if (voice) utter.voice = voice;

    utter.onend = () => this.advanceAfterSentence(token);
    utter.onerror = () => {
      if (token !== this.utteranceToken) return;
      this.isPlaying = false;
      this.playBtn.textContent = '▶';
      this.onStatusChange?.(false);
    };

    window.speechSynthesis.speak(utter);
  }

  updateStatus() {
    const total = this.sentences.length;
    const part = total > 0 ? ` · Line ${Math.min(this.sentenceIndex + 1, total)}/${total}` : '';
    this.statusEl.textContent = `${this.isPlaying ? 'Playing' : 'Paused'} · Page ${this.currentPage} of ${this.totalPages}${part}`;
  }
}

export async function speakSnippetWithBestVoice(text, lang = 'hi') {
  const clean = String(text || '').trim();
  if (!clean) return;
  if (navigator.onLine) {
    try {
      const voice = lang === 'hi' ? 'hi-IN-SwaraNeural' : '';
      const buf = await api.ttsAudio(clean.slice(0, 1450), voice, lang);
      const url = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' }));
      const audio = new Audio(url);
      audio.onended = () => URL.revokeObjectURL(url);
      await audio.play();
      return audio;
    } catch {
      // Fallback to device synthesis
    }
  }
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(clean);
    const langMap = {
      hi: 'hi-IN', mr: 'mr-IN', bn: 'bn-IN', ta: 'ta-IN', te: 'te-IN',
      gu: 'gu-IN', pa: 'pa-IN', ur: 'ur-PK', es: 'es-ES', fr: 'fr-FR',
      de: 'de-DE', ar: 'ar-SA', pt: 'pt-BR', ja: 'ja-JP', en: 'en-US'
    };
    utter.lang = langMap[lang] || 'en-US';
    window.speechSynthesis.speak(utter);
  }
  return null;
}
