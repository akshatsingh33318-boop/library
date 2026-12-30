import * as pdfjsLib from 'pdfjs-dist';
import {
  api,
  fetchBookBinary,
  fetchBookTexts,
  resolveImagePageUrl
} from './db-client.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

export async function extractPdfMetaAndCover(file) {
  const buf = await file.arrayBuffer();
  const task = pdfjsLib.getDocument({
    data: new Uint8Array(buf),
    standardFontDataUrl: '/standard_fonts/',
    cMapUrl: '/cmaps/',
    cMapPacked: true,
    wasmUrl: '/wasm/'
  });
  const doc = await task.promise;

  const page = await doc.getPage(1);
  const vp = page.getViewport({ scale: 1.25 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  const ctx = canvas.getContext('2d');
  await page.render({ canvasContext: ctx, viewport: vp }).promise;

  const coverDataUrl = canvas.toDataURL('image/jpeg', 0.88);
  const coverBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
  const numPages = doc.numPages;
  await task.destroy().catch(() => {});

  return { pageCount: numPages, coverDataUrl, coverBlob };
}

function splitIntoSentences(text) {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  const parts = cleaned.match(/[^.!?\u0964]+[.!?\u0964]+|[^.!?\u0964]+$/g) || [cleaned];
  return parts.map((s) => s.trim()).filter((s) => s.length > 0);
}

function reconstructParagraphs(items) {
  if (!items || items.length === 0) return [];
  const lines = [];
  let currentLine = [];
  let lastY = null;

  for (const item of items) {
    const str = item.str;
    if (!str) continue;
    const y = item.transform ? item.transform[5] : 0;
    const h = item.height || Math.abs(item.transform?.[3] || 12);

    if (lastY !== null && Math.abs(y - lastY) > Math.max(6, h * 0.65)) {
      if (currentLine.length) {
        lines.push({ y: lastY, h, text: currentLine.join(' ').replace(/\s+/g, ' ').trim() });
      }
      currentLine = [str];
    } else {
      currentLine.push(str);
    }
    lastY = y;
  }
  if (currentLine.length) {
    lines.push({ y: lastY || 0, h: 12, text: currentLine.join(' ').replace(/\s+/g, ' ').trim() });
  }

  const filtered = lines.filter((l) => l.text && !/^Page\s+\d+$/i.test(l.text));
  if (filtered.length === 0) return [];

  const paragraphs = [];
  let buf = [];
  let prevY = filtered[0].y;

  for (let i = 0; i < filtered.length; i++) {
    const line = filtered[i];
    const dy = Math.abs(prevY - line.y);
    const isHeading =
      line.h >= 16 || (line.text.length < 55 && line.text === line.text.toUpperCase() && /[A-Z]/.test(line.text));

    if (i > 0 && (dy > 26 || isHeading || (buf.length > 0 && buf[buf.length - 1].isHeading))) {
      paragraphs.push({
        isHeading: buf.every((b) => b.isHeading),
        text: buf.map((b) => b.text).join(' ')
      });
      buf = [];
    }
    buf.push({ text: line.text, isHeading });
    prevY = line.y;
  }
  if (buf.length) {
    paragraphs.push({
      isHeading: buf.every((b) => b.isHeading),
      text: buf.map((b) => b.text).join(' ')
    });
  }
  return paragraphs;
}

export class ReaderController {
  constructor({ podcast, translator, onClose, onPreferencesChange, showToast }) {
    this.podcast = podcast;
    this.translator = translator;
    this.onClose = onClose;
    this.onPreferencesChange = onPreferencesChange;
    this.showToast = showToast;

    this.view = document.getElementById('reader-view');
    this.titleEl = document.getElementById('reader-book-title');
    this.subtitleEl = document.getElementById('reader-page-subtitle');
    this.immersiveHint = document.getElementById('immersive-page-hint');
    this.backBtn = document.getElementById('back-to-shelf-btn');
    this.tocBtn = document.getElementById('reader-toc-btn');
    this.bookmarkBtn = document.getElementById('reader-bookmark-btn');
    this.translateBtn = document.getElementById('reader-translate-btn');
    this.podcastBtn = document.getElementById('reader-podcast-btn');
    this.settingsBtn = document.getElementById('reader-settings-btn');

    this.zoomOutBtn = document.getElementById('zoom-out-btn');
    this.zoomInBtn = document.getElementById('zoom-in-btn');
    this.zoomResetBtn = document.getElementById('zoom-reset-btn');
    this.zoomReadout = this.zoomResetBtn;
    this.zoomScroll = document.getElementById('page-zoom-scroll');
    this.pageFrame = document.getElementById('page-book-frame');
    this.activeSurface = document.getElementById('active-page-surface');
    this.textContainer = document.getElementById('text-page-content');
    this.visualContainer = document.getElementById('visual-page-content');
    this.pdfCanvas = document.getElementById('pdf-page-canvas');
    this.jpegImg = document.getElementById('jpeg-page-img');

    this.turnLeaf = document.getElementById('page-turn-leaf');
    this.turnLeafFront = document.getElementById('turn-leaf-front');
    this.turnLeafBack = document.getElementById('turn-leaf-back');

    this.scrubber = document.getElementById('page-scrubber');
    this.footerPageLabel = document.getElementById('footer-page-label');
    this.footerPercentLabel = document.getElementById('footer-percent-label');
    this.prevPageBtn = document.getElementById('prev-page-btn');
    this.nextPageBtn = document.getElementById('next-page-btn');
    this.navPrevZone = document.getElementById('nav-prev-zone');
    this.navNextZone = document.getElementById('nav-next-zone');

    // Selection toolbar
    this.selToolbar = document.getElementById('selection-toolbar');
    this.selHighlightBtn = document.getElementById('sel-highlight-btn');
    this.selNoteBtn = document.getElementById('sel-note-btn');
    this.selTranslateBtn = document.getElementById('sel-translate-btn');
    this.selListenBtn = document.getElementById('sel-listen-btn');

    // TOC, Notes & Bookmarks Drawer
    this.tocSheet = document.getElementById('toc-sheet');
    this.closeTocBtn = document.getElementById('close-toc-btn');
    this.tabToc = document.getElementById('tab-toc');
    this.tabNotes = document.getElementById('tab-notes');
    this.tabMarks = document.getElementById('tab-marks');
    this.tocPanel = document.getElementById('toc-panel');
    this.notesPanel = document.getElementById('notes-panel');
    this.marksPanel = document.getElementById('marks-panel');
    this.tocList = document.getElementById('toc-list');
    this.addNoteForm = document.getElementById('add-note-form');
    this.noteQuotePreview = document.getElementById('note-quote-preview');
    this.noteTextInput = document.getElementById('note-text-input');
    this.notesList = document.getElementById('notes-list');
    this.drawerMarksList = document.getElementById('drawer-marks-list');

    // Settings sheet
    this.settingsSheet = document.getElementById('settings-sheet');
    this.closeSettingsBtn = document.getElementById('close-settings-btn');
    this.setThemeLightBtn = document.getElementById('set-theme-light');
    this.setThemeDarkBtn = document.getElementById('set-theme-dark');
    this.textSizeReadout = document.getElementById('text-size-readout');
    this.sizeButtons = Array.from(document.querySelectorAll('.size-step-btn'));
    this.modeTextBtn = document.getElementById('mode-text-btn');
    this.modeOriginalBtn = document.getElementById('mode-original-btn');
    this.pageTurnToggle = document.getElementById('page-turn-toggle');

    this.book = null;
    this.pdfDoc = null;
    this.pdfTask = null;
    this.currentPage = 1;
    this.totalPages = 1;
    this.zoom = 1.0;
    this.preferredViewMode = 'text';
    this.viewMode = 'text';
    this.controlsVisible = false;
    this.pageTexts = new Map();
    this.tocItems = [];
    this.progress = { currentPage: 1, bookmarks: [], highlights: [], notes: [] };
    this.preferences = { theme: 'light', textSize: 0, pageTurnAnim: true };
    this.isAnimatingTurn = false;
    this.selectedText = '';
    this.pendingNoteQuote = '';

    this.bindEvents();
  }

  setControlsVisible(visible) {
    this.controlsVisible = Boolean(visible);
    this.view.classList.toggle('controls-visible', this.controlsVisible);
  }

  bindEvents() {
    this.backBtn.addEventListener('click', () => this.close());
    this.prevPageBtn.addEventListener('click', () => this.goToPage(this.currentPage - 1, 'backward'));
    this.nextPageBtn.addEventListener('click', () => this.goToPage(this.currentPage + 1, 'forward'));
    this.navPrevZone.addEventListener('click', () => this.goToPage(this.currentPage - 1, 'backward'));
    this.navNextZone.addEventListener('click', () => this.goToPage(this.currentPage + 1, 'forward'));

    // Center tap toggles immersive full-screen controls
    let downPos = null;
    this.zoomScroll.addEventListener('pointerdown', (e) => {
      downPos = { x: e.clientX, y: e.clientY };
    });
    this.zoomScroll.addEventListener('click', (e) => {
      if (e.target.closest('button, a, input, select, textarea, .selection-toolbar')) return;
      const sel = window.getSelection()?.toString().trim();
      if (sel) return;
      if (downPos) {
        const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
        if (moved > 10) return;
      }
      this.setControlsVisible(!this.controlsVisible);
    });

    this.scrubber.addEventListener('input', () => {
      const target = Number(this.scrubber.value);
      this.footerPageLabel.textContent = `Page ${target} of ${this.totalPages}`;
    });
    this.scrubber.addEventListener('change', () => {
      const target = Number(this.scrubber.value);
      const dir = target >= this.currentPage ? 'forward' : 'backward';
      this.goToPage(target, dir);
    });

    // Zoom controls
    this.zoomOutBtn.addEventListener('click', () => this.setZoom(this.zoom - 0.15));
    this.zoomInBtn.addEventListener('click', () => this.setZoom(this.zoom + 0.15));
    this.zoomResetBtn.addEventListener('click', () => this.setZoom(1.0));

    this.zoomScroll.addEventListener(
      'wheel',
      (e) => {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          const delta = e.deltaY < 0 ? 0.1 : -0.1;
          this.setZoom(this.zoom + delta);
        }
      },
      { passive: false }
    );

    // Touch swipe & pinch zoom
    let touchStartX = 0;
    let touchStartY = 0;
    let pinchStartDist = 0;
    let pinchStartZoom = 1;

    this.zoomScroll.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2) {
        pinchStartDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        pinchStartZoom = this.zoom;
      } else if (e.touches.length === 1) {
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
      }
    });

    this.zoomScroll.addEventListener('touchmove', (e) => {
      if (e.touches.length === 2 && pinchStartDist > 0) {
        const dist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        this.setZoom(pinchStartZoom * (dist / pinchStartDist));
      }
    });

    this.zoomScroll.addEventListener('touchend', (e) => {
      if (e.changedTouches.length === 1 && pinchStartDist === 0 && this.zoom <= 1.05) {
        const dx = e.changedTouches[0].clientX - touchStartX;
        const dy = e.changedTouches[0].clientY - touchStartY;
        if (Math.abs(dx) > 58 && Math.abs(dy) < 48) {
          if (dx < 0) this.goToPage(this.currentPage + 1, 'forward');
          else this.goToPage(this.currentPage - 1, 'backward');
        }
      }
      if (e.touches.length < 2) pinchStartDist = 0;
    });

    window.addEventListener('keydown', (e) => {
      if (
        this.view.hidden ||
        !this.settingsSheet.hidden ||
        !this.tocSheet.hidden ||
        !document.getElementById('translate-sheet').hidden
      ) {
        return;
      }
      if (e.key === 'ArrowRight') this.goToPage(this.currentPage + 1, 'forward');
      else if (e.key === 'ArrowLeft') this.goToPage(this.currentPage - 1, 'backward');
      else if (e.key === 'Escape' && this.controlsVisible) this.setControlsVisible(false);
    });

    // TOC / Notes / Bookmarks Drawer
    this.tocBtn.addEventListener('click', () => this.openTocDrawer('toc'));
    this.closeTocBtn.addEventListener('click', () => (this.tocSheet.hidden = true));
    this.tocSheet.addEventListener('click', (e) => {
      if (e.target === this.tocSheet) this.tocSheet.hidden = true;
    });
    this.tabToc.addEventListener('click', () => this.switchDrawerTab('toc'));
    this.tabNotes.addEventListener('click', () => this.switchDrawerTab('notes'));
    this.tabMarks.addEventListener('click', () => this.switchDrawerTab('marks'));

    this.addNoteForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.noteTextInput.value.trim();
      if (!text) return;
      const notes = this.progress.notes || [];
      notes.unshift({
        id: `note_${Date.now()}`,
        page: this.currentPage,
        quote: this.pendingNoteQuote || '',
        text,
        createdAt: new Date().toISOString()
      });
      this.progress.notes = notes;
      this.noteTextInput.value = '';
      this.pendingNoteQuote = '';
      this.noteQuotePreview.hidden = true;
      this.saveProgressDebounced();
      this.renderNotesList();
      this.showToast(`Note saved on Page ${this.currentPage}`);
    });

    // Bookmarks
    this.bookmarkBtn.addEventListener('click', () => this.toggleBookmark());

    // Translate
    this.translateBtn.addEventListener('click', () => {
      const pageData = this.pageTexts.get(this.currentPage);
      const text = this.selectedText || pageData?.plainText || '';
      this.translator.open(text);
    });

    // Podcast
    this.podcastBtn.addEventListener('click', () => {
      if (this.podcast.isOpen) {
        this.podcast.close();
      } else {
        const pageData = this.pageTexts.get(this.currentPage) || { sentences: [] };
        this.podcast.open({
          book: this.book,
          page: this.currentPage,
          sentences: pageData.sentences
        });
      }
    });

    // Settings sheet
    this.settingsBtn.addEventListener('click', () => this.openSettings());
    this.closeSettingsBtn.addEventListener('click', () => (this.settingsSheet.hidden = true));
    this.settingsSheet.addEventListener('click', (e) => {
      if (e.target === this.settingsSheet) this.settingsSheet.hidden = true;
    });

    this.setThemeLightBtn.addEventListener('click', () => this.updatePrefs({ theme: 'light' }));
    this.setThemeDarkBtn.addEventListener('click', () => this.updatePrefs({ theme: 'dark' }));

    this.sizeButtons.forEach((btn) => {
      btn.addEventListener('click', () => this.updatePrefs({ textSize: Number(btn.dataset.size) }));
    });

    this.modeTextBtn.addEventListener('click', async () => {
      this.preferredViewMode = 'text';
      this.viewMode = 'text';
      this.syncSettingsUI();
      await this.renderCurrentPage();
    });
    this.modeOriginalBtn.addEventListener('click', async () => {
      this.preferredViewMode = 'original';
      this.viewMode = 'original';
      this.syncSettingsUI();
      await this.renderCurrentPage();
    });

    this.pageTurnToggle.addEventListener('change', () => {
      this.updatePrefs({ pageTurnAnim: this.pageTurnToggle.checked });
    });

    // Text selection toolbar
    document.addEventListener('selectionchange', () => {
      if (this.view.hidden || this.viewMode !== 'text') {
        this.selToolbar.hidden = true;
        return;
      }
      const sel = window.getSelection();
      const text = sel ? sel.toString().trim() : '';
      if (!text || !this.textContainer.contains(sel.anchorNode)) {
        this.selToolbar.hidden = true;
        this.selectedText = '';
        return;
      }
      this.selectedText = text;
      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      this.selToolbar.hidden = false;
      const top = Math.max(58, rect.top - 44);
      const left = Math.max(12, Math.min(window.innerWidth - 270, rect.left + rect.width / 2 - 130));
      this.selToolbar.style.top = `${top}px`;
      this.selToolbar.style.left = `${left}px`;
    });

    this.selHighlightBtn.addEventListener('click', () => this.addHighlight());
    this.selNoteBtn.addEventListener('click', () => {
      const quote = this.selectedText.slice(0, 220);
      this.selToolbar.hidden = true;
      window.getSelection()?.removeAllRanges();
      this.pendingNoteQuote = quote;
      this.openTocDrawer('notes');
    });
    this.selTranslateBtn.addEventListener('click', () => {
      const txt = this.selectedText;
      this.selToolbar.hidden = true;
      this.translator.open(txt);
    });
    this.selListenBtn.addEventListener('click', () => {
      const txt = this.selectedText;
      this.selToolbar.hidden = true;
      if (txt && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(txt));
      }
    });
  }

  async openBook(book, preferences) {
    this.book = book;
    this.preferences = { ...preferences };
    this.zoom = 1.0;
    this.pageTexts.clear();
    this.tocItems = [];
    this.pdfDoc = null;
    this.pendingNoteQuote = '';
    this.setControlsVisible(false);

    this.titleEl.textContent = book.title;
    this.applyTextSize();

    try {
      const res = await api.getProgress(book.id);
      this.progress = {
        currentPage: 1,
        bookmarks: [],
        highlights: [],
        notes: [],
        ...(res.progress || {})
      };
    } catch {
      this.progress = { currentPage: 1, bookmarks: [], highlights: [], notes: [] };
    }

    if (book.format === 'pdf') {
      const buf = await fetchBookBinary(book);
      this.pdfTask = pdfjsLib.getDocument({
        data: new Uint8Array(buf),
        standardFontDataUrl: '/standard_fonts/',
        cMapUrl: '/cmaps/',
        cMapPacked: true,
        wasmUrl: '/wasm/'
      });
      this.pdfDoc = await this.pdfTask.promise;
      this.totalPages = this.pdfDoc.numPages;
      this.preferredViewMode = 'text';
      const startPage = Math.min(Math.max(1, this.progress.currentPage || 1), this.totalPages);
      this.currentPage = startPage;
      const pageData = await this.getPageTextData(startPage);
      this.viewMode = pageData.plainText.length > 20 ? 'text' : 'original';
      this.buildTableOfContents();
    } else {
      this.totalPages = Math.max(1, book.pageCount || book.chunkCount || 1);
      this.currentPage = Math.min(Math.max(1, this.progress.currentPage || 1), this.totalPages);
      let ocrList = Array.isArray(book.ocrPages) ? book.ocrPages : [];
      if (ocrList.length === 0) {
        try {
          ocrList = await fetchBookTexts(book);
        } catch {
          ocrList = [];
        }
      }
      ocrList.forEach((ocrText, idx) => {
        const pNum = idx + 1;
        const paragraphs = String(ocrText || '')
          .split(/\n{2,}/)
          .map((p) => p.replace(/\s+/g, ' ').trim())
          .filter(Boolean)
          .map((p) => ({ isHeading: false, text: p }));
        const plainText = paragraphs.map((p) => p.text).join('\n\n');
        this.pageTexts.set(pNum, {
          paragraphs,
          plainText,
          sentences: splitIntoSentences(plainText)
        });
      });
      this.preferredViewMode = 'original';
      this.viewMode = 'original';
      this.tocItems = Array.isArray(book.toc) && book.toc.length > 0
        ? book.toc
        : Array.from({ length: this.totalPages }, (_, i) => ({
            title: i === 0 ? 'Cover / Page 1' : `Page ${i + 1}`,
            page: i + 1
          }));
    }

    this.scrubber.min = 1;
    this.scrubber.max = this.totalPages;
    this.scrubber.value = this.currentPage;

    this.view.hidden = false;
    this.setZoom(1.0);
    await this.renderCurrentPage();
    this.syncSettingsUI();
  }

  async buildTableOfContents() {
    if (!this.pdfDoc) return;
    const entries = [];
    try {
      const outline = await this.pdfDoc.getOutline();
      if (Array.isArray(outline) && outline.length > 0) {
        const walk = async (items, depth = 0) => {
          for (const item of items) {
            let pageNum = null;
            if (item.dest) {
              try {
                const dest = typeof item.dest === 'string' ? await this.pdfDoc.getDestination(item.dest) : item.dest;
                if (Array.isArray(dest) && dest[0]) {
                  const idx = await this.pdfDoc.getPageIndex(dest[0]);
                  pageNum = idx + 1;
                }
              } catch {
                // ignore unresolvable dest
              }
            }
            if (pageNum) {
              entries.push({ title: `${'  '.repeat(depth)}${item.title}`, page: pageNum });
            }
            if (item.items?.length) await walk(item.items, depth + 1);
          }
        };
        await walk(outline);
      }
    } catch {
      // ignore outline error
    }

    if (entries.length === 0) {
      const scanLimit = Math.min(this.totalPages, 40);
      for (let p = 1; p <= scanLimit; p++) {
        try {
          const data = await this.getPageTextData(p);
          const headings = data.paragraphs.filter((x) => x.isHeading).map((x) => x.text);
          if (headings.length > 0) {
            entries.push({ title: headings.slice(0, 2).join(' — '), page: p });
          } else if (p === 1) {
            entries.push({ title: 'Cover / Start', page: 1 });
          }
        } catch {
          // ignore
        }
      }
    }

    if (entries.length === 0) {
      for (let p = 1; p <= this.totalPages; p++) {
        entries.push({ title: `Page ${p}`, page: p });
      }
    }
    this.tocItems = entries;
  }

  close() {
    this.podcast.close();
    if (this.pdfTask) {
      this.pdfTask.destroy().catch(() => {});
      this.pdfTask = null;
    }
    this.pdfDoc = null;
    this.setControlsVisible(false);
    this.view.hidden = true;
    this.settingsSheet.hidden = true;
    this.tocSheet.hidden = true;
    this.selToolbar.hidden = true;
    this.onClose?.();
  }

  async getPageTextData(pageNum) {
    if (this.pageTexts.has(pageNum)) {
      return this.pageTexts.get(pageNum);
    }
    if (this.book.format === 'pdf' && this.pdfDoc) {
      const page = await this.pdfDoc.getPage(pageNum);
      const tc = await page.getTextContent();
      const paragraphs = reconstructParagraphs(tc.items);
      const plainText = paragraphs.map((p) => p.text).join('\n\n');
      const data = {
        paragraphs,
        plainText,
        sentences: splitIntoSentences(plainText)
      };
      this.pageTexts.set(pageNum, data);
      return data;
    }
    return { paragraphs: [], plainText: '', sentences: [] };
  }

  setZoom(nextZoom) {
    const clamped = Math.max(0.5, Math.min(2.6, Math.round(nextZoom * 20) / 20));
    this.zoom = clamped;
    this.zoomReadout.textContent = `${Math.round(clamped * 100)}%`;

    if (clamped === 1) {
      this.pageFrame.style.transform = '';
      this.pageFrame.style.width = '';
      this.pageFrame.style.marginBottom = '';
      this.zoomScroll.style.justifyContent = 'center';
    } else if (clamped < 1) {
      this.pageFrame.style.transform = `scale(${clamped})`;
      this.pageFrame.style.transformOrigin = 'top center';
      this.pageFrame.style.width = '';
      this.zoomScroll.style.justifyContent = 'center';
    } else {
      this.pageFrame.style.transform = `scale(${clamped})`;
      this.pageFrame.style.transformOrigin = 'top left';
      this.zoomScroll.style.justifyContent = 'flex-start';
      const extraH = this.pageFrame.offsetHeight * (clamped - 1);
      this.pageFrame.style.marginBottom = `${Math.round(extraH)}px`;
    }
  }

  updatePrefs(partial) {
    this.preferences = { ...this.preferences, ...partial };
    if (partial.textSize !== undefined) {
      this.applyTextSize();
    }
    this.syncSettingsUI();
    this.onPreferencesChange?.(this.preferences);
  }

  applyTextSize() {
    const size = this.preferences.textSize ?? 0;
    this.textContainer.dataset.size = String(size);
    const labels = {
      '-2': 'Extra Small (-2)',
      '-1': 'Small (-1)',
      '0': 'Default (0)',
      '1': 'Large (+1)',
      '2': 'Extra Large (+2)'
    };
    this.textSizeReadout.textContent = labels[String(size)] || 'Default (0)';
  }

  syncSettingsUI() {
    const isDark = this.preferences.theme === 'dark';
    this.setThemeLightBtn.classList.toggle('active', !isDark);
    this.setThemeDarkBtn.classList.toggle('active', isDark);

    const curSize = String(this.preferences.textSize ?? 0);
    this.sizeButtons.forEach((b) => b.classList.toggle('active', b.dataset.size === curSize));

    this.modeTextBtn.classList.toggle('active', this.viewMode === 'text');
    this.modeOriginalBtn.classList.toggle('active', this.viewMode === 'original');
    this.pageTurnToggle.checked = this.preferences.pageTurnAnim !== false;
  }

  openSettings() {
    this.syncSettingsUI();
    this.settingsSheet.hidden = false;
  }

  openTocDrawer(tab = 'toc') {
    this.switchDrawerTab(tab);
    this.tocSheet.hidden = false;
  }

  switchDrawerTab(tab) {
    this.tabToc.classList.toggle('active', tab === 'toc');
    this.tabNotes.classList.toggle('active', tab === 'notes');
    this.tabMarks.classList.toggle('active', tab === 'marks');

    this.tocPanel.hidden = tab !== 'toc';
    this.notesPanel.hidden = tab !== 'notes';
    this.marksPanel.hidden = tab !== 'marks';

    if (tab === 'toc') this.renderTocList();
    else if (tab === 'notes') this.renderNotesList();
    else this.renderMarksList();
  }

  renderTocList() {
    this.tocList.innerHTML = '';
    if (this.tocItems.length === 0) {
      const p = document.createElement('p');
      p.className = 'setting-hint';
      p.textContent = 'Scanning chapters...';
      this.tocList.appendChild(p);
      return;
    }
    this.tocItems.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'mark-item';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mark-item-btn';
      btn.textContent = item.title;
      const pg = document.createElement('span');
      pg.className = 'muted-text';
      pg.textContent = `P.${item.page}`;
      btn.addEventListener('click', () => {
        this.tocSheet.hidden = true;
        this.goToPage(item.page, item.page >= this.currentPage ? 'forward' : 'backward');
      });
      row.append(btn, pg);
      this.tocList.appendChild(row);
    });
  }

  renderNotesList() {
    if (this.pendingNoteQuote) {
      this.noteQuotePreview.textContent = `"${this.pendingNoteQuote}"`;
      this.noteQuotePreview.hidden = false;
    } else {
      this.noteQuotePreview.hidden = true;
    }

    const notes = this.progress.notes || [];
    this.notesList.innerHTML = '';
    if (notes.length === 0) {
      const p = document.createElement('p');
      p.className = 'setting-hint';
      p.textContent = 'No personal notes yet. Select text and tap Note, or write one above.';
      this.notesList.appendChild(p);
      return;
    }

    notes.forEach((note) => {
      const card = document.createElement('div');
      card.className = 'note-card';
      const head = document.createElement('div');
      head.className = 'note-card-head';

      const jumpBtn = document.createElement('button');
      jumpBtn.type = 'button';
      jumpBtn.className = 'ghost-btn tiny-btn';
      jumpBtn.textContent = `Page ${note.page}`;
      jumpBtn.addEventListener('click', () => {
        this.tocSheet.hidden = true;
        this.goToPage(note.page, note.page >= this.currentPage ? 'forward' : 'backward');
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'ghost-btn tiny-btn';
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', () => {
        this.progress.notes = this.progress.notes.filter((n) => n.id !== note.id);
        this.saveProgressDebounced();
        this.renderNotesList();
      });

      head.append(jumpBtn, delBtn);
      card.appendChild(head);

      if (note.quote) {
        const q = document.createElement('p');
        q.className = 'note-quote-preview';
        q.textContent = `"${note.quote}"`;
        card.appendChild(q);
      }

      const body = document.createElement('p');
      body.className = 'note-card-body';
      body.textContent = note.text;
      card.appendChild(body);
      this.notesList.appendChild(card);
    });
  }

  async goToPage(targetPage, direction = 'forward', fromPodcast = false) {
    const next = Math.max(1, Math.min(this.totalPages, targetPage));
    if (next === this.currentPage || this.isAnimatingTurn) return;

    const animate = this.preferences.pageTurnAnim !== false;
    let snapshotHtml = '';

    if (animate) {
      if (this.viewMode === 'text') {
        snapshotHtml = `<div class="text-page-content" data-size="${this.preferences.textSize ?? 0}">${this.textContainer.innerHTML}</div>`;
      } else if (this.book.format === 'pdf') {
        const snap = this.pdfCanvas.toDataURL('image/jpeg', 0.8);
        snapshotHtml = `<div class="visual-page-content"><img src="${snap}" style="max-width:100%;border-radius:4px;" /></div>`;
      } else {
        snapshotHtml = `<div class="visual-page-content"><img src="${this.jpegImg.src}" style="max-width:100%;border-radius:4px;" /></div>`;
      }
    }

    this.currentPage = next;
    this.progress.currentPage = next;
    this.saveProgressDebounced();

    const pageData = await this.getPageTextData(next);
    this.viewMode = this.preferredViewMode === 'text' && pageData.plainText.length > 20 ? 'text' : 'original';

    if (animate) {
      this.isAnimatingTurn = true;
      this.turnLeafFront.innerHTML = snapshotHtml;
      this.turnLeafBack.innerHTML = '';
      this.turnLeaf.hidden = false;
      this.turnLeaf.classList.remove('anim-forward', 'anim-backward');
      void this.turnLeaf.offsetWidth;
      this.turnLeaf.classList.add(direction === 'backward' ? 'anim-backward' : 'anim-forward');

      await this.renderCurrentPage();
      this.syncSettingsUI();

      setTimeout(() => {
        this.turnLeaf.hidden = true;
        this.turnLeaf.classList.remove('anim-forward', 'anim-backward');
        this.isAnimatingTurn = false;
      }, 530);
    } else {
      await this.renderCurrentPage();
      this.syncSettingsUI();
    }

    if (this.podcast.isOpen) {
      this.podcast.loadPage(next, this.totalPages, pageData.sentences, fromPodcast);
    }
  }

  async renderCurrentPage() {
    this.zoomScroll.scrollTop = 0;
    this.selToolbar.hidden = true;

    const pageNum = this.currentPage;
    const pct = this.totalPages > 1 ? Math.round(((pageNum - 1) / (this.totalPages - 1)) * 100) : 100;
    this.subtitleEl.textContent = `Page ${pageNum} of ${this.totalPages}`;
    this.footerPageLabel.textContent = `Page ${pageNum} of ${this.totalPages}`;
    this.footerPercentLabel.textContent = `${pct}%`;
    this.immersiveHint.textContent = `Page ${pageNum} of ${this.totalPages} · ${pct}%`;
    this.scrubber.value = pageNum;
    this.prevPageBtn.disabled = pageNum <= 1;
    this.nextPageBtn.disabled = pageNum >= this.totalPages;

    const isBookmarked = (this.progress.bookmarks || []).includes(pageNum);
    this.bookmarkBtn.classList.toggle('active', isBookmarked);

    const pageData = await this.getPageTextData(pageNum);
    const hasText = pageData.paragraphs.length > 0;

    if (this.viewMode === 'text' && hasText) {
      this.textContainer.hidden = false;
      this.visualContainer.hidden = true;
      this.renderTextContent(pageData, pageNum);
    } else {
      this.textContainer.hidden = true;
      this.visualContainer.hidden = false;
      if (this.book.format === 'pdf' && this.pdfDoc) {
        this.pdfCanvas.hidden = false;
        this.jpegImg.hidden = true;
        const page = await this.pdfDoc.getPage(pageNum);
        const containerW = Math.min(720, Math.max(300, this.pageFrame.clientWidth - 48));
        const unscaled = page.getViewport({ scale: 1 });
        const scale = (containerW / unscaled.width) * Math.min(2, window.devicePixelRatio || 1);
        const vp = page.getViewport({ scale });
        this.pdfCanvas.width = Math.round(vp.width);
        this.pdfCanvas.height = Math.round(vp.height);
        this.pdfCanvas.style.width = `${Math.round(containerW)}px`;
        this.pdfCanvas.style.height = `${Math.round((containerW / unscaled.width) * unscaled.height)}px`;
        const ctx = this.pdfCanvas.getContext('2d');
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
      } else {
        this.pdfCanvas.hidden = true;
        this.jpegImg.hidden = false;
        const resolved = await resolveImagePageUrl(this.book, pageNum - 1);
        this.jpegImg.src = resolved || this.book.coverUrl || '';
      }
    }

    if (this.podcast.isOpen && !this.podcast.isPlaying) {
      this.podcast.loadPage(pageNum, this.totalPages, pageData.sentences, false);
    }
  }

  applyTranslatedText(translatedText, lang) {
    const clean = String(translatedText || '').trim();
    if (!clean) return;
    const paragraphs = clean
      .split(/\n{2,}/)
      .map((p) => p.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .map((p) => ({ isHeading: false, text: p }));
    const data = {
      paragraphs,
      plainText: clean,
      sentences: splitIntoSentences(clean)
    };
    this.viewMode = 'text';
    this.textContainer.hidden = false;
    this.visualContainer.hidden = true;
    this.renderTextContent(data, this.currentPage);
    if (this.podcast.isOpen) {
      this.podcast.loadPage(this.currentPage, this.totalPages, data.sentences, this.podcast.isPlaying);
    }
    this.syncSettingsUI();
    this.showToast(`Showing ${lang.toUpperCase()} translation on Page ${this.currentPage}`);
  }

  renderTextContent(pageData, pageNum) {
    this.textContainer.innerHTML = '';
    const pageHighlights = (this.progress.highlights || [])
      .filter((h) => h.page === pageNum)
      .map((h) => h.text.toLowerCase());

    let sentenceCounter = 0;
    for (const para of pageData.paragraphs) {
      const el = document.createElement(para.isHeading ? 'h3' : 'p');
      if (para.isHeading) el.className = 'text-page-heading';

      const sents = splitIntoSentences(para.text);
      for (const sent of sents) {
        const span = document.createElement('span');
        span.className = 'sentence-span';
        span.dataset.sentenceIdx = String(sentenceCounter++);
        span.textContent = sent + ' ';
        const lower = sent.toLowerCase();
        if (pageHighlights.some((hl) => lower.includes(hl) || hl.includes(lower))) {
          span.classList.add('highlighted');
        }
        el.appendChild(span);
      }
      this.textContainer.appendChild(el);
    }
  }

  highlightSpokenSentence(idx) {
    const spans = this.textContainer.querySelectorAll('.sentence-span');
    spans.forEach((sp) => {
      const match = Number(sp.dataset.sentenceIdx) === idx;
      sp.classList.toggle('speaking', match);
      if (match) {
        sp.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  }

  toggleBookmark() {
    const marks = new Set(this.progress.bookmarks || []);
    if (marks.has(this.currentPage)) {
      marks.delete(this.currentPage);
      this.showToast(`Removed bookmark from Page ${this.currentPage}`);
    } else {
      marks.add(this.currentPage);
      this.showToast(`Bookmarked Page ${this.currentPage}`);
    }
    this.progress.bookmarks = Array.from(marks).sort((a, b) => a - b);
    this.bookmarkBtn.classList.toggle('active', marks.has(this.currentPage));
    this.saveProgressDebounced();
  }

  addHighlight() {
    if (!this.selectedText) return;
    const list = this.progress.highlights || [];
    list.unshift({
      id: `hl_${Date.now()}`,
      page: this.currentPage,
      text: this.selectedText.slice(0, 240)
    });
    this.progress.highlights = list;
    this.selToolbar.hidden = true;
    window.getSelection()?.removeAllRanges();
    this.saveProgressDebounced();
    this.renderCurrentPage();
    this.showToast('Passage highlighted');
  }

  renderMarksList() {
    const bookmarks = this.progress.bookmarks || [];
    const highlights = this.progress.highlights || [];
    this.drawerMarksList.innerHTML = '';

    if (bookmarks.length === 0 && highlights.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'setting-hint';
      empty.textContent = 'No bookmarks or highlights yet.';
      this.drawerMarksList.appendChild(empty);
      return;
    }

    bookmarks.forEach((p) => {
      const row = document.createElement('div');
      row.className = 'mark-item';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mark-item-btn';
      btn.textContent = `🔖 Bookmark — Page ${p}`;
      btn.addEventListener('click', () => {
        this.tocSheet.hidden = true;
        this.goToPage(p, p >= this.currentPage ? 'forward' : 'backward');
      });
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'ghost-btn tiny-btn';
      del.textContent = '✕';
      del.addEventListener('click', () => {
        this.progress.bookmarks = this.progress.bookmarks.filter((x) => x !== p);
        this.saveProgressDebounced();
        this.renderMarksList();
        this.bookmarkBtn.classList.toggle('active', this.progress.bookmarks.includes(this.currentPage));
      });
      row.append(btn, del);
      this.drawerMarksList.appendChild(row);
    });

    highlights.forEach((hl) => {
      const row = document.createElement('div');
      row.className = 'mark-item';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mark-item-btn';
      btn.textContent = `🖍 P.${hl.page}: "${hl.text.slice(0, 56)}${hl.text.length > 56 ? '…' : ''}"`;
      btn.addEventListener('click', () => {
        this.tocSheet.hidden = true;
        this.goToPage(hl.page, hl.page >= this.currentPage ? 'forward' : 'backward');
      });
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'ghost-btn tiny-btn';
      del.textContent = '✕';
      del.addEventListener('click', () => {
        this.progress.highlights = this.progress.highlights.filter((x) => x.id !== hl.id);
        this.saveProgressDebounced();
        this.renderMarksList();
        this.renderCurrentPage();
      });
      row.append(btn, del);
      this.drawerMarksList.appendChild(row);
    });
  }

  saveProgressDebounced() {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      if (!this.book) return;
      api.saveProgress(this.book.id, this.progress).catch(() => {});
    }, 250);
  }
}
