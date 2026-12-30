import './styles.css';
import {
  api,
  downloadBookOffline,
  removeBookOffline,
  isBookDownloaded,
  resolveMediaUrl
} from './db-client.js';
import { TranslateController } from './translate.js';
import { PodcastPlayer } from './podcast.js';
import { ReaderController, extractPdfMetaAndCover } from './reader.js';

class LibraryApp {
  constructor() {
    this.user = null;
    this.pendingFirebaseUser = null;
    this.books = [];
    this.activeCategory = 'All';
    this.preferences = {
      theme: localStorage.getItem('library_theme') || 'light',
      textSize: 0,
      pageTurnAnim: true
    };
    this.deferredInstallPrompt = null;
    this.uploadFormat = 'pdf';
    this.pendingCoverBlob = null;
    this.pendingPageCount = 1;

    // Views
    this.authView = document.getElementById('auth-view');
    this.shelfView = document.getElementById('shelf-view');
    this.offlineStatusPill = document.getElementById('offline-status-pill');

    // Auth elements
    this.signinPanel = document.getElementById('signin-panel');
    this.googleSigninBtn = document.getElementById('google-signin-btn');
    this.openBrowserSigninLink = document.getElementById('open-browser-signin-link');
    this.signinError = document.getElementById('signin-error');
    this.offlineAuthHint = document.getElementById('offline-auth-hint');
    this.profileSetupForm = document.getElementById('profile-setup-form');
    this.profileNameInput = document.getElementById('profile-name-input');
    this.profilePhoneInput = document.getElementById('profile-phone-input');
    this.profileError = document.getElementById('profile-error');
    this.profileSubmitBtn = document.getElementById('profile-submit-btn');
    this.profileSignoutBtn = document.getElementById('profile-signout-btn');

    // Shelf elements
    this.roleLabel = document.getElementById('shelf-role-label');
    this.addBookBtn = document.getElementById('open-add-book-btn');
    this.accountMenuBtn = document.getElementById('account-menu-btn');
    this.accountPopover = document.getElementById('account-popover');
    this.accountAvatar = document.getElementById('account-avatar');
    this.accountNameLabel = document.getElementById('account-name-label');
    this.popUserName = document.getElementById('pop-user-name');
    this.popUserPhone = document.getElementById('pop-user-phone');
    this.popUserBadge = document.getElementById('pop-user-badge');
    this.installPwaBtn = document.getElementById('install-pwa-btn');
    this.logoutBtn = document.getElementById('logout-btn');
    this.shelfSearch = document.getElementById('shelf-search');
    this.shelfCount = document.getElementById('shelf-count');
    this.categoryPills = document.getElementById('category-pills');
    this.shelfEmpty = document.getElementById('shelf-empty');
    this.booksGrid = document.getElementById('books-grid');

    // 3D Opening stage
    this.openStage = document.getElementById('book-open-stage');
    this.openingCoverImg = document.getElementById('opening-cover-img');
    this.openingTitle = document.getElementById('opening-page-title');
    this.openingExcerpt = document.getElementById('opening-page-excerpt');
    this.flyleafTitle = document.getElementById('flyleaf-title');
    this.flyleafAuthor = document.getElementById('flyleaf-author');

    // Add book modal (Founder only)
    this.addModal = document.getElementById('add-book-modal');
    this.closeAddModalBtn = document.getElementById('close-add-book-btn');
    this.addBookForm = document.getElementById('add-book-form');
    this.fmtPdfBtn = document.getElementById('fmt-pdf-btn');
    this.fmtJpegBtn = document.getElementById('fmt-jpeg-btn');
    this.pdfGroup = document.getElementById('pdf-input-group');
    this.jpegGroup = document.getElementById('jpeg-input-group');
    this.pdfInput = document.getElementById('pdf-file-input');
    this.jpegInput = document.getElementById('jpeg-files-input');
    this.pdfStatus = document.getElementById('pdf-file-status');
    this.jpegStatus = document.getElementById('jpeg-file-status');
    this.coverPreviewImg = document.getElementById('upload-cover-preview');
    this.coverPlaceholder = document.getElementById('upload-cover-placeholder');
    this.titleInput = document.getElementById('book-title-input');
    this.authorInput = document.getElementById('book-author-input');
    this.categoryInput = document.getElementById('book-category-input');
    this.uploadError = document.getElementById('upload-error');
    this.uploadSubmitBtn = document.getElementById('upload-submit-btn');

    this.toastEl = document.getElementById('toast');

    this.translator = new TranslateController({
      onApplyTranslation: (txt, lang) => this.reader.applyTranslatedText(txt, lang)
    });
    this.podcast = new PodcastPlayer({
      onSentenceHighlight: (idx) => this.reader.highlightSpokenSentence(idx),
      onRequestNextPage: () => this.reader.goToPage(this.reader.currentPage + 1, 'forward', true),
      onRequestPrevPage: () => this.reader.goToPage(this.reader.currentPage - 1, 'backward', true),
      onVisibilityChange: (open) => {
        document.getElementById('reader-view').classList.toggle('podcast-open', open);
        document.getElementById('reader-podcast-btn').classList.toggle('active', open);
      }
    });
    this.reader = new ReaderController({
      podcast: this.podcast,
      translator: this.translator,
      showToast: (msg) => this.showToast(msg),
      onClose: () => {
        this.shelfView.hidden = false;
        this.loadBooks();
      },
      onPreferencesChange: (prefs) => {
        this.preferences = { ...prefs };
        this.applyTheme(prefs.theme);
        if (this.user) {
          api.updatePreferences(prefs).catch(() => {});
        }
      }
    });

    this.applyTheme(this.preferences.theme);
    this.syncOfflineIndicator();
    this.registerServiceWorker();
    this.bindEvents();
    this.bootstrap();
  }

  syncOfflineIndicator() {
    const update = () => {
      if (this.offlineStatusPill) {
        this.offlineStatusPill.hidden = navigator.onLine;
      }
    };
    update();
    window.addEventListener('online', () => {
      update();
      this.showToast('Back online');
      if (this.user) this.loadBooks();
    });
    window.addEventListener('offline', () => {
      update();
      this.showToast('Offline mode — downloaded books remain readable');
      if (this.user) this.renderShelf();
    });
  }

  registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.deferredInstallPrompt = e;
      this.installPwaBtn.hidden = false;
    });
  }

  bindEvents() {
    document.getElementById('auth-theme-btn').addEventListener('click', () => this.toggleTheme());
    document.getElementById('shelf-theme-btn').addEventListener('click', () => this.toggleTheme());

    const liveWebUrl = 'https://library-839998914966.asia-east1.run.app';
    const ua = navigator.userAgent || '';
    const isNative = Boolean(window.Capacitor?.isNativePlatform?.());
    const isAndroid = /Android/i.test(ua);
    const isRestrictedBrowser = /\bwv\b|DuckDuckGo|FBAN|FBAV|Instagram|WhatsApp|Snapchat|Line/i.test(ua);

    const standaloneUrl = new URL(isNative ? liveWebUrl : window.location.href);
    if (standaloneUrl.hostname === '127.0.0.1') standaloneUrl.hostname = 'localhost';

    const chromeIntentUrl = `intent://${standaloneUrl.host}${standaloneUrl.pathname}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(liveWebUrl)};end`;

    this.webviewNotice = document.getElementById('webview-signin-notice');
    this.copyAppLinkBtn = document.getElementById('copy-app-link-btn');

    if (this.openBrowserSigninLink) {
      this.openBrowserSigninLink.href = isAndroid && !isNative ? chromeIntentUrl : standaloneUrl.toString();
      if (isAndroid) {
        this.openBrowserSigninLink.textContent = 'Open in Google Chrome to Sign In';
      } else {
        this.openBrowserSigninLink.textContent = 'Open in Browser to Sign In';
      }
      if (window.self !== window.top || isNative || isRestrictedBrowser) {
        this.openBrowserSigninLink.hidden = false;
        if (this.webviewNotice) this.webviewNotice.hidden = false;
        if (this.copyAppLinkBtn) this.copyAppLinkBtn.hidden = false;
      }
    }

    if (this.copyAppLinkBtn) {
      this.copyAppLinkBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(liveWebUrl);
          this.showToast('Copied link — paste into Chrome or Safari');
        } catch {
          this.showToast(`Open in Chrome: ${liveWebUrl}`);
        }
      });
    }

    this.googleSigninBtn.addEventListener('click', () => this.handleGoogleSignin());
    this.profileSetupForm.addEventListener('submit', (e) => this.handleProfileSubmit(e));
    this.profileSignoutBtn.addEventListener('click', () => this.handleLogout());

    this.accountMenuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = this.accountPopover.hidden;
      this.accountPopover.hidden = !open;
      this.accountMenuBtn.setAttribute('aria-expanded', String(open));
    });
    document.addEventListener('click', (e) => {
      if (!this.accountPopover.hidden && !this.accountPopover.contains(e.target)) {
        this.accountPopover.hidden = true;
      }
    });

    this.installPwaBtn.addEventListener('click', async () => {
      if (!this.deferredInstallPrompt) return;
      this.deferredInstallPrompt.prompt();
      await this.deferredInstallPrompt.userChoice;
      this.deferredInstallPrompt = null;
      this.installPwaBtn.hidden = true;
    });

    this.logoutBtn.addEventListener('click', () => this.handleLogout());
    this.shelfSearch.addEventListener('input', () => this.renderShelf());

    this.addBookBtn.addEventListener('click', () => this.openAddModal());
    this.closeAddModalBtn.addEventListener('click', () => (this.addModal.hidden = true));
    this.addModal.addEventListener('click', (e) => {
      if (e.target === this.addModal) this.addModal.hidden = true;
    });

    this.fmtPdfBtn.addEventListener('click', () => this.setUploadFormat('pdf'));
    this.fmtJpegBtn.addEventListener('click', () => this.setUploadFormat('images'));

    this.pdfInput.addEventListener('change', () => this.handlePdfFileSelected());
    this.jpegInput.addEventListener('change', () => this.handleJpegFilesSelected());
    this.addBookForm.addEventListener('submit', (e) => this.handleUploadSubmit(e));
  }

  bootstrap() {
    if (window.location.hostname === '127.0.0.1') {
      const url = new URL(window.location.href);
      url.hostname = 'localhost';
      window.location.replace(url.toString());
      return;
    }

    if (this.offlineAuthHint) {
      this.offlineAuthHint.hidden = navigator.onLine;
    }

    this._unsubAuth = api.watchAuth(async (firebaseUser) => {
      this.pendingFirebaseUser = firebaseUser || null;
      try {
        const res = await api.loadCurrentUserProfile(firebaseUser);
        if (res.user) {
          this.onAuthenticated(res.user);
        } else if (res.needsProfile && res.pendingUser) {
          this.showProfileSetup(res.pendingUser);
        } else {
          this.showAuth();
        }
      } catch (err) {
        this.showAuth();
        if (err?.message) {
          this.signinError.textContent = err.message;
          this.signinError.hidden = false;
        }
      }
    });
  }

  async handleGoogleSignin() {
    this.signinError.hidden = true;
    this.googleSigninBtn.disabled = true;
    try {
      await Promise.race([
        api.signInWithGoogle(),
        new Promise((_, reject) =>
          setTimeout(() => reject(Object.assign(new Error('Sign-in popup did not open in this browser.'), { code: 'auth/popup-blocked' })), 18000)
        )
      ]);
    } catch (err) {
      const code = String(err?.code || '');
      const ua = navigator.userAgent || '';
      const isRestricted = /\bwv\b|DuckDuckGo|FBAN|FBAV|Instagram|WhatsApp/i.test(ua) || Boolean(window.Capacitor?.isNativePlatform?.());
      if (
        isRestricted ||
        code === 'auth/popup-blocked' ||
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/unauthorized-domain' ||
        code === 'auth/operation-not-supported-in-this-environment'
      ) {
        if (this.openBrowserSigninLink) this.openBrowserSigninLink.hidden = false;
        if (this.webviewNotice) this.webviewNotice.hidden = false;
        if (this.copyAppLinkBtn) this.copyAppLinkBtn.hidden = false;
      }
      this.signinError.textContent = isRestricted
        ? 'This in-app browser / DuckDuckGo blocks Google Sign-In popups. Tap "Open in Google Chrome to Sign In" below.'
        : (err?.message || 'Unable to sign in with Google.');
      this.signinError.hidden = false;
    } finally {
      this.googleSigninBtn.disabled = false;
    }
  }

  showProfileSetup(pending) {
    this.shelfView.hidden = true;
    this.reader.view.hidden = true;
    this.authView.hidden = false;
    this.signinPanel.hidden = true;
    this.profileSetupForm.hidden = false;
    this.profileError.hidden = true;
    this.profileNameInput.value = pending.name || '';
    this.profilePhoneInput.value = '';
  }

  async handleProfileSubmit(e) {
    e.preventDefault();
    this.profileError.hidden = true;
    const name = this.profileNameInput.value.trim();
    const phone = this.profilePhoneInput.value.trim();
    this.profileSubmitBtn.disabled = true;
    try {
      const user = await api.saveUserProfile(this.pendingFirebaseUser, { name, phone });
      this.onAuthenticated(user);
      this.showToast(
        user.role === 'founder' ? 'Welcome, Founder Akshat Singh!' : `Welcome to library, ${user.name}!`
      );
    } catch (err) {
      this.profileError.textContent = err?.message || 'Could not save reader profile.';
      this.profileError.hidden = false;
    } finally {
      this.profileSubmitBtn.disabled = false;
    }
  }

  async handleLogout() {
    this.accountPopover.hidden = true;
    try {
      await api.logout();
    } catch {
      // ignore
    }
    this.user = null;
    this.pendingFirebaseUser = null;
    this.books = [];
    this.showAuth();
  }

  onAuthenticated(user) {
    this.user = user;
    if (user.preferences) {
      this.preferences = { ...this.preferences, ...user.preferences };
      this.applyTheme(this.preferences.theme);
    }

    const isFounder = user.role === 'founder';
    this.addBookBtn.hidden = !isFounder;
    this.roleLabel.textContent = isFounder ? 'Founder' : 'Reader';
    this.accountAvatar.textContent = (user.name || 'U').charAt(0).toUpperCase();
    this.accountNameLabel.textContent = user.name;
    this.popUserName.textContent = user.name;
    this.popUserPhone.textContent = user.phone || user.email || '';
    this.popUserBadge.textContent = isFounder ? 'Founder (Can Add Books)' : 'Reader';

    this.authView.hidden = true;
    this.shelfView.hidden = false;
    this.loadBooks();
  }

  showAuth() {
    this.shelfView.hidden = true;
    this.reader.view.hidden = true;
    this.profileSetupForm.hidden = true;
    this.signinPanel.hidden = false;
    this.signinError.hidden = true;
    if (this.offlineAuthHint) {
      this.offlineAuthHint.hidden = navigator.onLine;
    }
    this.authView.hidden = false;
  }

  applyTheme(theme) {
    const val = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', val);
    localStorage.setItem('library_theme', val);
  }

  toggleTheme() {
    const next = this.preferences.theme === 'dark' ? 'light' : 'dark';
    this.preferences.theme = next;
    this.applyTheme(next);
    if (this.user) {
      api.updatePreferences({ theme: next }).catch(() => {});
    }
  }

  async loadBooks() {
    try {
      const data = await api.fetchBooks();
      this.books = data.books || [];
      this.renderCategoryPills();
      this.renderShelf();
    } catch (err) {
      this.showToast(err.message);
    }
  }

  renderCategoryPills() {
    const categories = ['All', 'Downloaded'];
    for (const b of this.books) {
      const cat = b.category || 'General';
      if (!categories.includes(cat)) categories.push(cat);
    }
    if (!categories.includes(this.activeCategory)) {
      this.activeCategory = 'All';
    }
    this.categoryPills.innerHTML = '';
    this.categoryPills.hidden = this.books.length === 0;

    for (const cat of categories) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `cat-pill${cat === this.activeCategory ? ' active' : ''}`;
      btn.textContent = cat;
      btn.addEventListener('click', () => {
        this.activeCategory = cat;
        this.renderCategoryPills();
        this.renderShelf();
      });
      this.categoryPills.appendChild(btn);
    }
  }

  renderShelf() {
    const q = this.shelfSearch.value.trim().toLowerCase();
    const filtered = this.books.filter((b) => {
      const matchCat =
        this.activeCategory === 'All' ||
        (this.activeCategory === 'Downloaded' && isBookDownloaded(b.id)) ||
        (b.category || 'General') === this.activeCategory;
      const matchQuery = !q || b.title.toLowerCase().includes(q) || (b.author || '').toLowerCase().includes(q);
      return matchCat && matchQuery;
    });

    this.shelfCount.textContent = `${filtered.length} ${filtered.length === 1 ? 'book' : 'books'}`;
    this.booksGrid.innerHTML = '';

    if (filtered.length === 0) {
      this.shelfEmpty.hidden = false;
      return;
    }
    this.shelfEmpty.hidden = true;

    const isFounder = this.user?.role === 'founder';

    for (const book of filtered) {
      const card = document.createElement('article');
      card.className = 'book-card';
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      card.setAttribute('aria-label', `Open ${book.title}`);

      const coverWrap = document.createElement('div');
      coverWrap.className = 'book-cover-wrap';

      if (book.coverUrl) {
        const img = document.createElement('img');
        img.alt = `${book.title} front cover`;
        img.loading = 'lazy';
        resolveMediaUrl(book.coverUrl).then((resolved) => {
          img.src = resolved || book.coverUrl;
        });
        coverWrap.appendChild(img);
      } else {
        const fallback = document.createElement('div');
        fallback.className = 'fallback-cover';
        fallback.innerHTML = `
          <span class="fallback-cover-title"></span>
          <span class="muted-text" style="color:#c7bba8"></span>
        `;
        fallback.querySelector('.fallback-cover-title').textContent = book.title;
        fallback.querySelector('.muted-text').textContent = book.author || '';
        coverWrap.appendChild(fallback);
      }

      const pill = document.createElement('span');
      pill.className = 'book-format-pill';
      pill.textContent = book.format === 'images' ? 'JPEG' : 'PDF';
      coverWrap.appendChild(pill);

      if (isFounder) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'book-delete-btn';
        delBtn.title = 'Remove book';
        delBtn.setAttribute('aria-label', `Delete ${book.title}`);
        delBtn.textContent = '✕';
        delBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          if (!confirm(`Remove "${book.title}" from library?`)) return;
          try {
            await api.deleteBook(book.id, book);
            await removeBookOffline(book);
            this.showToast('Book removed');
            this.loadBooks();
          } catch (err) {
            this.showToast(err.message);
          }
        });
        coverWrap.appendChild(delBtn);
      }

      const meta = document.createElement('div');
      meta.className = 'book-meta';

      const titleEl = document.createElement('h3');
      titleEl.className = 'book-card-title';
      titleEl.textContent = book.title;

      const authorEl = document.createElement('p');
      authorEl.className = 'book-card-author';
      const curPage = book.userProgress?.currentPage || 0;
      const pct = curPage > 0 && book.pageCount > 1 ? Math.round(((curPage - 1) / (book.pageCount - 1)) * 100) : 0;
      const catTag = book.category ? `${book.category} · ` : '';
      authorEl.textContent =
        curPage > 0
          ? `${catTag}P.${curPage}/${book.pageCount}`
          : `${catTag}${book.pageCount} ${book.pageCount === 1 ? 'page' : 'pages'}`;

      meta.append(titleEl, authorEl);

      if (curPage > 0) {
        const track = document.createElement('div');
        track.className = 'book-progress-track';
        const fill = document.createElement('div');
        fill.className = 'book-progress-fill';
        fill.style.width = `${Math.max(6, pct)}%`;
        track.appendChild(fill);
        meta.appendChild(track);
      }

      const downloaded = isBookDownloaded(book.id);
      const isLocalOnly = (book.fileUrl || '').startsWith('local-book://') || (book.imageUrls?.[0] || '').startsWith('local-img://');
      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = `offline-dl-btn${downloaded || isLocalOnly ? ' downloaded' : ''}`;
      dlBtn.textContent = downloaded || isLocalOnly ? '✓ Offline Ready' : (!navigator.onLine ? 'Needs Internet' : '↓ Save Offline');
      dlBtn.setAttribute('aria-label', downloaded ? `Remove offline copy of ${book.title}` : `Download ${book.title} for offline reading`);
      dlBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (isLocalOnly) {
          this.showToast('Already stored locally on this device');
          return;
        }
        if (isBookDownloaded(book.id)) {
          await removeBookOffline(book);
          dlBtn.classList.remove('downloaded');
          dlBtn.textContent = navigator.onLine ? '↓ Save Offline' : 'Needs Internet';
          this.showToast(`Removed "${book.title}" from offline downloads`);
          if (this.activeCategory === 'Downloaded') this.renderShelf();
          return;
        }
        if (!navigator.onLine) {
          this.showToast('Connect to the internet to download this book');
          return;
        }
        dlBtn.disabled = true;
        dlBtn.textContent = 'Downloading...';
        try {
          await downloadBookOffline(book);
          dlBtn.classList.add('downloaded');
          dlBtn.textContent = '✓ Offline Ready';
          this.showToast(`"${book.title}" saved for offline reading`);
        } catch {
          dlBtn.textContent = '↓ Save Offline';
          this.showToast('Download failed — check connection');
        } finally {
          dlBtn.disabled = false;
        }
      });
      meta.appendChild(dlBtn);

      card.append(coverWrap, meta);

      const handleOpen = () => this.openBookWithRealisticAnimation(book);
      card.addEventListener('click', handleOpen);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleOpen();
        }
      });

      this.booksGrid.appendChild(card);
    }
  }

  async openBookWithRealisticAnimation(book) {
    const isLocalOnly = (book.fileUrl || '').startsWith('local-book://') || (book.imageUrls?.[0] || '').startsWith('local-img://');
    if (!navigator.onLine && !isBookDownloaded(book.id) && !isLocalOnly) {
      this.showToast('Internet required — download this book while online to read offline.');
      return;
    }

    const resolvedCover = book.coverUrl ? await resolveMediaUrl(book.coverUrl) : '';
    this.openingCoverImg.src = resolvedCover || '/icons/icon-512.png';
    this.openingTitle.textContent = book.title;
    this.openingExcerpt.textContent = `${book.author || 'library Edition'} · ${book.pageCount} pages`;
    this.flyleafTitle.textContent = book.title;
    this.flyleafAuthor.textContent = book.author || '';

    this.openStage.classList.remove('active', 'opening', 'zooming');
    this.openStage.hidden = false;

    void this.openStage.offsetWidth;
    this.openStage.classList.add('active');

    setTimeout(() => {
      this.openStage.classList.add('opening');
    }, 110);

    try {
      const openPromise = this.reader.openBook(book, this.preferences);

      await Promise.all([
        openPromise,
        new Promise((r) => setTimeout(r, 820))
      ]);

      this.openStage.classList.add('zooming');
      this.shelfView.hidden = true;

      await new Promise((r) => setTimeout(r, 340));
      this.showToast('Tap center of page for reading tools');
    } catch (err) {
      console.error('Failed to open book:', err);
      this.showToast(
        !navigator.onLine
          ? 'You are offline. Download this book while online to read without internet.'
          : err?.message || 'Unable to open book.'
      );
      this.reader.view.hidden = true;
      this.shelfView.hidden = false;
    } finally {
      this.openStage.hidden = true;
      this.openStage.classList.remove('active', 'opening', 'zooming');
    }
  }

  // ==================== FOUNDER ADD BOOK ====================
  openAddModal() {
    this.addBookForm.reset();
    this.pendingCoverBlob = null;
    this.pendingPageCount = 1;
    this.coverPreviewImg.hidden = true;
    this.coverPlaceholder.hidden = false;
    this.uploadError.hidden = true;
    this.pdfStatus.textContent = 'Page 1 of the PDF will automatically become the shelf cover.';
    this.jpegStatus.textContent = 'First image becomes the book cover; select multiple images for multi-page books.';
    this.setUploadFormat('pdf');
    this.addModal.hidden = false;
  }

  setUploadFormat(fmt) {
    this.uploadFormat = fmt;
    const isPdf = fmt === 'pdf';
    this.fmtPdfBtn.classList.toggle('active', isPdf);
    this.fmtJpegBtn.classList.toggle('active', !isPdf);
    this.pdfGroup.hidden = !isPdf;
    this.jpegGroup.hidden = isPdf;
    this.pendingCoverBlob = null;
    this.coverPreviewImg.hidden = true;
    this.coverPlaceholder.hidden = false;
  }

  async handlePdfFileSelected() {
    const file = this.pdfInput.files?.[0];
    if (!file) return;
    this.uploadError.hidden = true;
    if (!this.titleInput.value.trim()) {
      this.titleInput.value = file.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ');
    }
    this.pdfStatus.textContent = 'Extracting front cover & page count...';
    try {
      const meta = await extractPdfMetaAndCover(file);
      this.pendingCoverBlob = meta.coverBlob;
      this.pendingPageCount = meta.pageCount;
      this.coverPreviewImg.src = meta.coverDataUrl;
      this.coverPreviewImg.hidden = false;
      this.coverPlaceholder.hidden = true;
      this.pdfStatus.textContent = `Ready: ${meta.pageCount} pages · Front cover extracted from Page 1.`;
    } catch (err) {
      this.pdfStatus.textContent = 'PDF selected (cover will render when opened).';
      console.warn(err);
    }
  }

  handleJpegFilesSelected() {
    const files = Array.from(this.jpegInput.files || []);
    if (files.length === 0) return;
    this.uploadError.hidden = true;
    if (!this.titleInput.value.trim()) {
      this.titleInput.value = files[0].name.replace(/\.(jpe?g|png|webp)$/i, '').replace(/[_-]+/g, ' ');
    }
    const reader = new FileReader();
    reader.onload = () => {
      this.coverPreviewImg.src = reader.result;
      this.coverPreviewImg.hidden = false;
      this.coverPlaceholder.hidden = true;
    };
    reader.readAsDataURL(files[0]);
    this.pendingPageCount = files.length;
    this.jpegStatus.textContent = `${files.length} ${files.length === 1 ? 'image' : 'images'} selected. Image 1 will be the front cover.`;
  }

  async extractJpegOcrPages(files) {
    if (!navigator.onLine || files.length === 0) return [];
    const maxOcrPages = Math.min(files.length, 15);
    const out = new Array(files.length).fill('');
    let worker = null;
    try {
      const { createWorker } = await import('tesseract.js');
      worker = await Promise.race([
        createWorker('eng'),
        new Promise((_, reject) => setTimeout(() => reject(new Error('OCR init timeout')), 12000))
      ]);
      for (let i = 0; i < maxOcrPages; i++) {
        this.uploadSubmitBtn.textContent = `Reading text from page ${i + 1} of ${maxOcrPages}...`;
        const url = URL.createObjectURL(files[i]);
        try {
          const res = await worker.recognize(url);
          out[i] = res?.data?.text?.trim() || '';
        } finally {
          URL.revokeObjectURL(url);
        }
      }
    } catch {
      // OCR enhancement is optional; image book still publishes cleanly
    } finally {
      await worker?.terminate().catch(() => {});
    }
    return out;
  }

  async handleUploadSubmit(e) {
    e.preventDefault();
    this.uploadError.hidden = true;

    const title = this.titleInput.value.trim();
    const author = this.authorInput.value.trim();
    const category = this.categoryInput.value || 'General';
    if (!title) {
      this.uploadError.textContent = 'Please enter a book title.';
      this.uploadError.hidden = false;
      return;
    }

    let pdfFile = null;
    let imageFiles = [];
    if (this.uploadFormat === 'pdf') {
      pdfFile = this.pdfInput.files?.[0] || null;
      if (!pdfFile) {
        this.uploadError.textContent = 'Please select a PDF file.';
        this.uploadError.hidden = false;
        return;
      }
    } else {
      imageFiles = Array.from(this.jpegInput.files || []);
      if (imageFiles.length === 0) {
        this.uploadError.textContent = 'Please select one or more JPEG/image files.';
        this.uploadError.hidden = false;
        return;
      }
    }

    this.uploadSubmitBtn.disabled = true;
    this.uploadSubmitBtn.textContent =
      this.uploadFormat === 'images' ? 'Preparing image pages...' : 'Preparing PDF book...';

    try {
      const pageTexts =
        this.uploadFormat === 'images' ? await this.extractJpegOcrPages(imageFiles) : [];

      await api.uploadBook({
        title,
        author,
        category,
        format: this.uploadFormat,
        pageCount: this.pendingPageCount,
        coverBlob: this.pendingCoverBlob,
        pdfFile,
        imageFiles,
        pageTexts,
        onStatus: (msg) => {
          this.uploadSubmitBtn.textContent = msg;
        }
      });

      this.addModal.hidden = true;
      this.showToast(`"${title}" published to library`);
      await this.loadBooks();
    } catch (err) {
      this.uploadError.textContent = err.message || 'Unable to publish book.';
      this.uploadError.hidden = false;
    } finally {
      this.uploadSubmitBtn.disabled = false;
      this.uploadSubmitBtn.textContent = 'Publish Book to library';
    }
  }

  showToast(msg) {
    this.toastEl.textContent = msg;
    this.toastEl.hidden = false;
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      this.toastEl.hidden = true;
    }, 2800);
  }
}

new LibraryApp();
