import {
  onAuthStateChanged,
  signInWithPopup,
  signOut
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  where
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType
} from './firebase-client.js';

const FOUNDER_EMAIL = 'akshatsingh20032@gmail.com';
const FOUNDER_DEFAULT_PHONE = '7665389839';
const CHUNK_RAW_BYTES = 340 * 1024; // ~453 KB base64 string, safely below 1 MiB Firestore doc limit

const OFFLINE_MIRROR_KEY = 'library_offline_mirror_v2';
const DOWNLOADS_KEY = 'library_downloaded_books_v2';
const TRANS_CACHE_KEY = 'library_trans_cache_v1';
const IDB_NAME = 'library_offline_store_v2';
const IDB_STORE = 'book_files';

const API_BASE = String(import.meta.env.VITE_API_BASE || '').replace(/\/$/, '');
export function apiUrl(pathname) {
  return API_BASE ? `${API_BASE}${pathname}` : pathname;
}

export const SAMPLE_BOOK = {
  id: 'sample-deep-reading',
  ownerId: 'founder',
  title: 'The Art of Deep Reading',
  author: 'Curated Sample Edition',
  category: 'Self-Growth',
  format: 'pdf',
  type: 'pdf',
  pageCount: 5,
  fileSizeBytes: 0,
  chunkCount: 0,
  textBatchCount: 0,
  coverUrl: '/sample/cover.jpg',
  coverDataUrl: '/sample/cover.jpg',
  fileUrl: '/sample/book.pdf',
  imageUrls: [],
  ocrPages: [],
  isSample: true,
  uploadedBy: 'Akshat Singh',
  createdAt: '2026-01-01T00:00:00.000Z'
};

export function normalizePhone(input) {
  const digits = String(input || '').replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

export function isFounderEmail(firebaseUser) {
  return Boolean(
    firebaseUser &&
    firebaseUser.email === FOUNDER_EMAIL &&
    firebaseUser.emailVerified
  );
}

export async function getIdToken() {
  const user = auth.currentUser;
  if (!user) return '';
  try {
    return await user.getIdToken();
  } catch {
    return '';
  }
}

function randomId(prefix) {
  const rand = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  return `${prefix}_${rand}`;
}

function loadMirror() {
  try {
    const raw = localStorage.getItem(OFFLINE_MIRROR_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // ignore
  }
  return { user: null, books: [], progress: {}, preferences: null };
}

function saveMirror(patch) {
  const cur = loadMirror();
  const next = { ...cur, ...patch };
  try {
    localStorage.setItem(OFFLINE_MIRROR_KEY, JSON.stringify(next));
  } catch {
    // ignore quota limits on mirror metadata
  }
}

// ==================== INDEXEDDB OFFLINE BINARY STORE ====================
let idbPromise = null;
function openOfflineDb() {
  if (idbPromise) return idbPromise;
  idbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const idb = req.result;
      if (!idb.objectStoreNames.contains(IDB_STORE)) {
        idb.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return idbPromise;
}

export async function getCachedBinary(key) {
  try {
    const idb = await openOfflineDb();
    return await new Promise((resolve) => {
      const tx = idb.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function setCachedBinary(key, data) {
  try {
    const idb = await openOfflineDb();
    await new Promise((resolve) => {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(data, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
    return true;
  } catch {
    return false;
  }
}

export async function deleteCachedBinary(key) {
  try {
    const idb = await openOfflineDb();
    await new Promise((resolve) => {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
    return true;
  } catch {
    return false;
  }
}

export function getDownloadedBookIds() {
  try {
    const raw = localStorage.getItem(DOWNLOADS_KEY);
    return raw ? new Set(JSON.parse(raw)) : new Set();
  } catch {
    return new Set();
  }
}

function saveDownloadedBookIds(set) {
  localStorage.setItem(DOWNLOADS_KEY, JSON.stringify(Array.from(set)));
}

export function isBookDownloaded(bookId) {
  return getDownloadedBookIds().has(bookId);
}

// ==================== BASE64 & IMAGE HELPERS ====================
function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function blobToCompactDataUrl(blob, maxW = 360, quality = 0.82) {
  return new Promise((resolve) => {
    const img = new Image();
    const objUrl = URL.createObjectURL(blob);
    img.onload = () => {
      const ratio = Math.min(1, maxW / img.width);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * ratio));
      canvas.height = Math.max(1, Math.round(img.height * ratio));
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(objUrl);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      resolve(null);
    };
    img.src = objUrl;
  });
}

async function compressImageForChunk(file, maxW = 1500, quality = 0.84) {
  if (file.size <= 320 * 1024) {
    return {
      mime: file.type || 'image/jpeg',
      bytes: new Uint8Array(await file.arrayBuffer())
    };
  }
  const dataUrl = await blobToCompactDataUrl(file, maxW, quality);
  if (!dataUrl) {
    return {
      mime: file.type || 'image/jpeg',
      bytes: new Uint8Array(await file.arrayBuffer())
    };
  }
  const resp = await fetch(dataUrl);
  return {
    mime: 'image/jpeg',
    bytes: new Uint8Array(await resp.arrayBuffer())
  };
}

// ==================== BOOK CONTENT FETCHING (ONLINE FIRESTORE + OFFLINE IDB) ====================
async function fetchBookChunksFromFirestore(book) {
  const count = Number(book.chunkCount || 0);
  if (count <= 0) return [];
  const chunks = new Array(count);
  const batchSize = 5;
  for (let start = 0; start < count; start += batchSize) {
    const indices = [];
    for (let i = start; i < Math.min(count, start + batchSize); i++) indices.push(i);
    await Promise.all(
      indices.map(async (idx) => {
        const ref = doc(db, 'bookChunks', `${book.id}_${idx}`);
        try {
          const snap = await getDoc(ref);
          if (!snap.exists()) {
            throw new Error(`Missing book chunk ${idx + 1} of ${count}`);
          }
          chunks[idx] = snap.data();
        } catch (err) {
          if (String(err?.message || '').toLowerCase().includes('permission')) {
            handleFirestoreError(err, OperationType.GET, `bookChunks/${book.id}_${idx}`);
          }
          throw err;
        }
      })
    );
  }
  return chunks;
}

export async function fetchBookTexts(book) {
  if (!book || book.isSample) return [];
  const cacheKey = `texts://${book.id}`;
  const cached = await getCachedBinary(cacheKey);
  if (Array.isArray(cached)) return cached;

  const batchCount = Number(book.textBatchCount || 0);
  if (batchCount <= 0) return Array.isArray(book.ocrPages) ? book.ocrPages : [];
  if (!navigator.onLine && !isBookDownloaded(book.id)) return [];

  const allPages = [];
  for (let i = 0; i < batchCount; i++) {
    const ref = doc(db, 'bookTexts', `${book.id}_${i}`);
    try {
      const snap = await getDoc(ref);
      if (snap.exists() && Array.isArray(snap.data().pages)) {
        allPages.push(...snap.data().pages);
      }
    } catch (err) {
      if (String(err?.message || '').toLowerCase().includes('permission')) {
        handleFirestoreError(err, OperationType.GET, `bookTexts/${book.id}_${i}`);
      }
    }
  }
  return allPages;
}

export async function downloadBookOffline(book, onProgress = null) {
  if (!book) throw new Error('Book missing');

  if (book.isSample || book.fileUrl?.startsWith('/sample/')) {
    const resp = await fetch('/sample/book.pdf');
    if (!resp.ok) throw new Error('Unable to download sample book');
    await setCachedBinary(`pdf://${book.id}`, await resp.arrayBuffer());
    const covResp = await fetch('/sample/cover.jpg');
    if (covResp.ok) {
      await setCachedBinary(`cover://${book.id}`, await covResp.arrayBuffer());
    }
  } else if (book.format === 'pdf') {
    const chunks = await fetchBookChunksFromFirestore(book);
    const decodedParts = chunks.map((c) => base64ToUint8Array(c.data));
    const totalLen = decodedParts.reduce((sum, u8) => sum + u8.byteLength, 0);
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const part of decodedParts) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    await setCachedBinary(`pdf://${book.id}`, merged.buffer);
    onProgress?.(0.8);
    const texts = await fetchBookTexts(book);
    await setCachedBinary(`texts://${book.id}`, texts);
  } else {
    const count = Math.max(1, Number(book.chunkCount || book.pageCount || 1));
    for (let i = 0; i < count; i++) {
      const ref = doc(db, 'bookChunks', `${book.id}_${i}`);
      const snap = await getDoc(ref);
      if (snap.exists()) {
        const d = snap.data();
        const bytes = base64ToUint8Array(d.data);
        await setCachedBinary(`img://${book.id}/${i}`, { bytes: bytes.buffer, mime: d.mime || 'image/jpeg' });
      }
      onProgress?.((i + 1) / count * 0.9);
    }
    const texts = await fetchBookTexts(book);
    await setCachedBinary(`texts://${book.id}`, texts);
  }

  const ids = getDownloadedBookIds();
  ids.add(book.id);
  saveDownloadedBookIds(ids);
  onProgress?.(1);
  return true;
}

export async function removeBookOffline(book) {
  if (!book) return;
  await deleteCachedBinary(`pdf://${book.id}`);
  await deleteCachedBinary(`cover://${book.id}`);
  await deleteCachedBinary(`texts://${book.id}`);
  const count = Math.max(Number(book.chunkCount || 0), Number(book.pageCount || 0));
  for (let i = 0; i < count; i++) {
    await deleteCachedBinary(`img://${book.id}/${i}`);
  }
  const ids = getDownloadedBookIds();
  ids.delete(book.id);
  saveDownloadedBookIds(ids);
}

export async function fetchBookBinary(book) {
  if (!book) throw new Error('Book missing');
  const cacheKey = `pdf://${book.id}`;

  if (isBookDownloaded(book.id)) {
    const cached = await getCachedBinary(cacheKey);
    if (cached) return cached;
  }

  if (!navigator.onLine) {
    throw new Error('Internet required — download this book while online to read offline.');
  }

  if (book.isSample || book.fileUrl?.startsWith('/sample/')) {
    const resp = await fetch('/sample/book.pdf');
    if (!resp.ok) throw new Error('Unable to load sample book');
    return resp.arrayBuffer();
  }

  const chunks = await fetchBookChunksFromFirestore(book);
  const decodedParts = chunks.map((c) => base64ToUint8Array(c.data));
  const totalLen = decodedParts.reduce((sum, u8) => sum + u8.byteLength, 0);
  const merged = new Uint8Array(totalLen);
  let offset = 0;
  for (const part of decodedParts) {
    merged.set(part, offset);
    offset += part.byteLength;
  }
  return merged.buffer;
}

const blobUrlMemo = new Map();

export async function resolveImagePageUrl(book, pageIndex) {
  const key = `img://${book.id}/${pageIndex}`;
  if (blobUrlMemo.has(key)) return blobUrlMemo.get(key);

  if (isBookDownloaded(book.id)) {
    const cached = await getCachedBinary(key);
    if (cached) {
      const blob = new Blob([cached.bytes || cached], { type: cached.mime || 'image/jpeg' });
      const url = URL.createObjectURL(blob);
      blobUrlMemo.set(key, url);
      return url;
    }
  }

  if (!navigator.onLine) {
    throw new Error('Internet required — download this book while online to read offline.');
  }

  const ref = doc(db, 'bookChunks', `${book.id}_${pageIndex}`);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return '';
    const d = snap.data();
    const bytes = base64ToUint8Array(d.data);
    const blob = new Blob([bytes], { type: d.mime || 'image/jpeg' });
    const url = URL.createObjectURL(blob);
    blobUrlMemo.set(key, url);
    return url;
  } catch (err) {
    if (String(err?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(err, OperationType.GET, `bookChunks/${book.id}_${pageIndex}`);
    }
    throw err;
  }
}

export async function resolveMediaUrl(url) {
  if (!url || url.startsWith('data:') || url.startsWith('blob:')) return url;
  if (blobUrlMemo.has(url)) return blobUrlMemo.get(url);
  if (url === '/sample/cover.jpg') {
    const cached = await getCachedBinary('cover://sample-deep-reading');
    if (cached) {
      const obj = URL.createObjectURL(new Blob([cached], { type: 'image/jpeg' }));
      blobUrlMemo.set(url, obj);
      return obj;
    }
  }
  return url;
}

// ==================== TRANSLATION CACHE ====================
export function getCachedTranslation(text, targetLang) {
  try {
    const map = JSON.parse(localStorage.getItem(TRANS_CACHE_KEY) || '{}');
    const key = `${targetLang}::${text.slice(0, 120)}::${text.length}`;
    return map[key] || null;
  } catch {
    return null;
  }
}

export function setCachedTranslation(text, targetLang, result) {
  try {
    const map = JSON.parse(localStorage.getItem(TRANS_CACHE_KEY) || '{}');
    const key = `${targetLang}::${text.slice(0, 120)}::${text.length}`;
    const keys = Object.keys(map);
    if (keys.length >= 120) {
      delete map[keys[0]];
    }
    map[key] = { ...result, cachedAt: Date.now() };
    localStorage.setItem(TRANS_CACHE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage limits
  }
}

// ==================== BACKEND HTTP CALLS (TRANSLATE + PODCAST TTS) ====================
async function callAuthedApi(pathname, options = {}) {
  const token = await getIdToken();
  if (!token) throw new Error('Please sign in first.');
  const headers = {
    ...(options.headers || {}),
    Authorization: `Bearer ${token}`
  };
  if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const resp = await fetch(apiUrl(pathname), { ...options, headers });
  if (!resp.ok) {
    const errData = await resp.json().catch(() => ({}));
    const err = new Error(errData.error || `Request failed (${resp.status})`);
    err.status = resp.status;
    throw err;
  }
  return resp;
}

// ==================== PUBLIC API ====================
export const api = {
  watchAuth(callback) {
    return onAuthStateChanged(auth, callback);
  },

  async signInWithGoogle() {
    if (window.location.hostname === '127.0.0.1') {
      const url = new URL(window.location.href);
      url.hostname = 'localhost';
      window.location.replace(url.toString());
      return { redirecting: true };
    }
    const cred = await signInWithPopup(auth, googleProvider);
    return { firebaseUser: cred.user };
  },

  async logout() {
    saveMirror({ user: null });
    await signOut(auth);
    return { ok: true };
  },

  async loadCurrentUserProfile(firebaseUser) {
    if (!firebaseUser) {
      const mirror = loadMirror();
      if (!navigator.onLine && mirror.user) {
        return { user: mirror.user, offline: true, needsProfile: false };
      }
      return { user: null, needsProfile: false };
    }

    const uid = firebaseUser.uid;
    const isFounder = isFounderEmail(firebaseUser);
    const defaultPrefs = {
      theme: localStorage.getItem('library_theme') || 'light',
      textSize: 0,
      pageTurnAnim: true,
      translateLang: 'hi',
      playbackRate: 1.0
    };

    try {
      const pubSnap = await getDoc(doc(db, 'users', uid));
      const privSnap = await getDoc(doc(db, 'users_private', uid));
      const prefSnap = await getDoc(doc(db, 'readerPrefs', uid));

      if (!pubSnap.exists() || !privSnap.exists()) {
        // Auto-provision Founder profile smoothly on first login if not created yet
        if (isFounder) {
          const profile = await this.saveUserProfile(firebaseUser, {
            name: firebaseUser.displayName || 'Akshat Singh',
            phone: FOUNDER_DEFAULT_PHONE
          });
          return { user: profile, needsProfile: false };
        }
        return {
          user: null,
          needsProfile: true,
          pendingUser: {
            uid,
            name: firebaseUser.displayName || '',
            email: firebaseUser.email || '',
            photoURL: firebaseUser.photoURL || '',
            role: 'reader'
          }
        };
      }

      const pubData = pubSnap.data();
      const privData = privSnap.data();
      const prefData = prefSnap.exists() ? prefSnap.data() : {};

      const prefs = {
        theme: prefData.theme || defaultPrefs.theme,
        textSize: typeof prefData.fontSize === 'number' ? prefData.fontSize : defaultPrefs.textSize,
        pageTurnAnim: typeof prefData.pageFlipAnim === 'boolean' ? prefData.pageFlipAnim : true,
        translateLang: prefData.translateLang || 'hi',
        playbackRate: Number(prefData.playbackRate || 1.0)
      };

      const fullUser = {
        id: uid,
        uid,
        name: privData.name || pubData.displayName || firebaseUser.displayName || 'Reader',
        phone: privData.phone || '',
        email: privData.email || firebaseUser.email || '',
        photoURL: pubData.photoURL || firebaseUser.photoURL || '',
        role: isFounder ? 'founder' : (pubData.role || 'reader'),
        preferences: prefs
      };
      saveMirror({ user: fullUser, preferences: prefs });
      return { user: fullUser, needsProfile: false };
    } catch (err) {
      const mirror = loadMirror();
      if (!navigator.onLine && mirror.user && mirror.user.uid === uid) {
        return { user: mirror.user, offline: true, needsProfile: false };
      }
      if (String(err?.message || '').toLowerCase().includes('permission')) {
        handleFirestoreError(err, OperationType.GET, `users/${uid}`);
      }
      throw err;
    }
  },

  async saveUserProfile(firebaseUser, { name, phone }) {
    const u = firebaseUser || auth.currentUser;
    if (!u) throw new Error('Sign in required.');
    const cleanName = String(name || '').trim().slice(0, 100);
    const cleanPhone = normalizePhone(phone);
    if (cleanName.length < 2) throw new Error('Please enter your full name.');
    if (cleanPhone.length < 10) throw new Error('Please enter a valid 10-digit mobile number.');

    const isFounder = isFounderEmail(u);
    const role = isFounder ? 'founder' : 'reader';
    const uid = u.uid;

    const existingPub = await getDoc(doc(db, 'users', uid)).catch(() => null);
    const pubPayload = {
      uid,
      displayName: cleanName,
      photoURL: String(u.photoURL || '').slice(0, 2048),
      role,
      createdAt: existingPub?.exists() ? existingPub.data().createdAt : serverTimestamp(),
      updatedAt: serverTimestamp()
    };

    try {
      await setDoc(doc(db, 'users', uid), pubPayload, { merge: true });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
    }

    const privPayload = {
      uid,
      name: cleanName,
      phone: cleanPhone,
      email: String(u.email || '').slice(0, 320),
      updatedAt: serverTimestamp()
    };
    try {
      await setDoc(doc(db, 'users_private', uid), privPayload, { merge: true });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `users_private/${uid}`);
    }

    const defaultPrefs = {
      ownerId: uid,
      theme: localStorage.getItem('library_theme') || 'light',
      fontSize: 0,
      pageFlipAnim: true,
      translateLang: 'hi',
      playbackRate: 1.0,
      updatedAt: serverTimestamp()
    };
    try {
      await setDoc(doc(db, 'readerPrefs', uid), defaultPrefs, { merge: true });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `readerPrefs/${uid}`);
    }

    const userObj = {
      id: uid,
      uid,
      name: cleanName,
      phone: cleanPhone,
      email: u.email || '',
      photoURL: u.photoURL || '',
      role,
      preferences: {
        theme: defaultPrefs.theme,
        textSize: defaultPrefs.fontSize,
        pageTurnAnim: defaultPrefs.pageFlipAnim,
        translateLang: defaultPrefs.translateLang,
        playbackRate: defaultPrefs.playbackRate
      }
    };
    saveMirror({ user: userObj, preferences: userObj.preferences });
    return userObj;
  },

  async updatePreferences(prefs) {
    const u = auth.currentUser;
    const mirror = loadMirror();
    if (mirror.user) {
      const merged = { ...(mirror.user.preferences || {}), ...prefs };
      saveMirror({ user: { ...mirror.user, preferences: merged }, preferences: merged });
    }
    if (!u) return { preferences: prefs };

    const cur = mirror.user?.preferences || {};
    const flipVal =
      typeof prefs.pageTurnAnim === 'boolean'
        ? prefs.pageTurnAnim
        : (typeof prefs.pageFlipAnim === 'boolean' ? prefs.pageFlipAnim : (cur.pageTurnAnim ?? true));

    const merged = {
      ownerId: u.uid,
      theme: (prefs.theme || cur.theme || 'light') === 'dark' ? 'dark' : 'light',
      fontSize: Math.round(Math.max(-2, Math.min(2, Number(prefs.textSize ?? cur.textSize ?? 0)))),
      pageFlipAnim: Boolean(flipVal),
      translateLang: String(prefs.translateLang || cur.translateLang || 'hi').slice(0, 16),
      playbackRate: Number(prefs.playbackRate ?? cur.playbackRate ?? 1.0),
      updatedAt: serverTimestamp()
    };

    try {
      await setDoc(doc(db, 'readerPrefs', u.uid), merged, { merge: true });
    } catch (err) {
      if (navigator.onLine && String(err?.message || '').toLowerCase().includes('permission')) {
        handleFirestoreError(err, OperationType.WRITE, `readerPrefs/${u.uid}`);
      }
    }
    return { preferences: { ...cur, ...prefs, pageTurnAnim: flipVal } };
  },

  async fetchBooks() {
    const u = auth.currentUser;
    const mirror = loadMirror();
    if (!u) {
      if (!navigator.onLine && mirror.books?.length) {
        return { books: mirror.books, offline: true };
      }
      return { books: [SAMPLE_BOOK] };
    }

    try {
      const booksSnap = await getDocs(collection(db, 'books'));
      const progSnap = await getDocs(
        query(collection(db, 'readingStates'), where('ownerId', '==', u.uid))
      );

      const progMap = new Map();
      progSnap.forEach((d) => {
        const pd = d.data();
        progMap.set(pd.bookId, pd);
      });

      const list = [];
      let hasSample = false;
      booksSnap.forEach((d) => {
        const data = d.data();
        if (data.id === SAMPLE_BOOK.id) hasSample = true;
        const p = progMap.get(data.id);
        list.push({
          ...data,
          format: data.type || data.format || 'pdf',
          coverUrl: data.coverDataUrl || data.coverUrl || '/sample/cover.jpg',
          fileUrl: data.isSample ? '/sample/book.pdf' : '',
          userProgress: p
            ? {
                currentPage: p.currentPage || 1,
                bookmarkCount: Number(p.bookmarkCount ?? (p.bookmarks || []).length ?? 0),
                highlightCount: Number(p.highlightCount ?? (p.highlights || []).length ?? 0),
                noteCount: Number(p.noteCount ?? (p.notes || []).length ?? 0)
              }
            : null
        });
      });

      if (!hasSample) {
        const sampleProg = progMap.get(SAMPLE_BOOK.id);
        list.unshift({
          ...SAMPLE_BOOK,
          userProgress: sampleProg
            ? {
                currentPage: sampleProg.currentPage || 1,
                bookmarkCount: Number(sampleProg.bookmarkCount ?? (sampleProg.bookmarks || []).length ?? 0),
                highlightCount: Number(sampleProg.highlightCount ?? (sampleProg.highlights || []).length ?? 0),
                noteCount: Number(sampleProg.noteCount ?? (sampleProg.notes || []).length ?? 0)
              }
            : null
        });

        // Founder auto-publishes Sample Book entry on first visit
        if (isFounderEmail(u)) {
          const sampleDoc = {
            id: SAMPLE_BOOK.id,
            ownerId: u.uid,
            title: SAMPLE_BOOK.title,
            author: SAMPLE_BOOK.author,
            category: SAMPLE_BOOK.category,
            type: 'pdf',
            pageCount: SAMPLE_BOOK.pageCount,
            fileSizeBytes: 0,
            chunkCount: 0,
            textBatchCount: 0,
            coverDataUrl: '/sample/cover.jpg',
            isSample: true,
            toc: [
              { title: 'Front Cover', page: 1 },
              { title: 'Ch. 1 · The Quiet Architecture of a Page', page: 2 },
              { title: 'Ch. 2 · Why Slow Attention Beats Scrolling', page: 3 },
              { title: 'Ch. 3 · Reading with Ears & Languages', page: 4 },
              { title: 'Ch. 4 · Building a Personal Shelf', page: 5 }
            ],
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          };
          setDoc(doc(db, 'books', SAMPLE_BOOK.id), sampleDoc, { merge: true }).catch(() => {});
        }
      }

      // Sort non-sample newest first, or preserve createdAt order
      list.sort((a, b) => {
        const ta = a.createdAt?.toMillis ? a.createdAt.toMillis() : Date.parse(a.createdAt || 0) || 0;
        const tb = b.createdAt?.toMillis ? b.createdAt.toMillis() : Date.parse(b.createdAt || 0) || 0;
        return tb - ta;
      });

      saveMirror({ books: list });
      return { books: list };
    } catch (err) {
      if (!navigator.onLine && mirror.books?.length) {
        return { books: mirror.books, offline: true };
      }
      if (String(err?.message || '').toLowerCase().includes('permission')) {
        handleFirestoreError(err, OperationType.LIST, 'books');
      }
      throw err;
    }
  },

  async uploadBook({
    title,
    author,
    category,
    format,
    pageCount,
    coverBlob,
    pdfFile,
    imageFiles,
    pageTexts = [],
    toc = [],
    onStatus
  }) {
    const u = auth.currentUser;
    if (!u || !isFounderEmail(u)) {
      throw new Error('Only the app founder (Akshat Singh) can publish books.');
    }

    const bookId = randomId('book');
    const cleanTitle = String(title || 'Untitled Book').trim().slice(0, 200);
    const cleanAuthor = String(author || 'Akshat Singh').trim().slice(0, 150) || 'Founder Edition';
    const cleanCategory = String(category || 'General').trim().slice(0, 60) || 'General';
    const bookType = format === 'images' ? 'images' : 'pdf';

    let coverDataUrl = '/sample/cover.jpg';
    if (coverBlob instanceof Blob) {
      const compact = await blobToCompactDataUrl(coverBlob, 360, 0.8);
      if (compact) coverDataUrl = compact;
    } else if (bookType === 'images' && imageFiles?.length > 0) {
      const compact = await blobToCompactDataUrl(imageFiles[0], 360, 0.8);
      if (compact) coverDataUrl = compact;
    }

    let chunkCount = 0;
    let totalBytes = 0;
    let finalPageCount = Math.max(1, Number(pageCount || 1));

    if (bookType === 'pdf') {
      if (!(pdfFile instanceof Blob)) throw new Error('Please choose a PDF file.');
      const buf = await pdfFile.arrayBuffer();
      totalBytes = buf.byteLength;
      chunkCount = Math.max(1, Math.ceil(totalBytes / CHUNK_RAW_BYTES));

      for (let i = 0; i < chunkCount; i++) {
        onStatus?.(`Uploading PDF part ${i + 1} of ${chunkCount}...`);
        const slice = buf.slice(i * CHUNK_RAW_BYTES, Math.min(totalBytes, (i + 1) * CHUNK_RAW_BYTES));
        const b64 = arrayBufferToBase64(slice);
        try {
          await setDoc(doc(db, 'bookChunks', `${bookId}_${i}`), {
            bookId,
            ownerId: u.uid,
            chunkIndex: i,
            mime: 'application/pdf',
            data: b64
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `bookChunks/${bookId}_${i}`);
        }
      }
    } else {
      const files = Array.from(imageFiles || []);
      if (files.length === 0) throw new Error('Please select one or more JPEG/image files.');
      finalPageCount = files.length;
      chunkCount = files.length;

      for (let i = 0; i < files.length; i++) {
        onStatus?.(`Uploading page ${i + 1} of ${files.length}...`);
        const { mime, bytes } = await compressImageForChunk(files[i]);
        totalBytes += bytes.byteLength;
        const b64 = arrayBufferToBase64(bytes.buffer);
        try {
          await setDoc(doc(db, 'bookChunks', `${bookId}_${i}`), {
            bookId,
            ownerId: u.uid,
            chunkIndex: i,
            mime,
            data: b64
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `bookChunks/${bookId}_${i}`);
        }
      }
    }

    // Store extracted / OCR text in compact batches (15 pages per doc)
    const cleanTexts = Array.isArray(pageTexts)
      ? pageTexts.map((t) => String(t || '').slice(0, 12000))
      : [];
    const PAGES_PER_BATCH = 15;
    const textBatchCount = cleanTexts.length > 0 ? Math.ceil(cleanTexts.length / PAGES_PER_BATCH) : 0;

    for (let b = 0; b < textBatchCount; b++) {
      onStatus?.(`Saving text index ${b + 1} of ${textBatchCount}...`);
      const batchPages = cleanTexts.slice(b * PAGES_PER_BATCH, (b + 1) * PAGES_PER_BATCH);
      try {
        await setDoc(doc(db, 'bookTexts', `${bookId}_${b}`), {
          bookId,
          ownerId: u.uid,
          batchIndex: b,
          pages: batchPages
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `bookTexts/${bookId}_${b}`);
      }
    }

    onStatus?.('Publishing to shelf...');
    const cleanToc = Array.isArray(toc)
      ? toc.slice(0, 150).map((item) => ({
          title: String(item.title || 'Section').slice(0, 160),
          page: Math.max(1, Math.round(Number(item.page || 1)))
        }))
      : [];

    const bookDoc = {
      id: bookId,
      ownerId: u.uid,
      title: cleanTitle,
      author: cleanAuthor,
      category: cleanCategory,
      type: bookType,
      pageCount: Math.max(1, Math.round(Number(finalPageCount || 1))),
      fileSizeBytes: Math.max(0, Math.round(Number(totalBytes || 0))),
      chunkCount: Math.max(0, Math.round(Number(chunkCount || 0))),
      textBatchCount: Math.max(0, Math.round(Number(textBatchCount || 0))),
      coverDataUrl,
      isSample: false,
      toc: cleanToc,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };

    try {
      await setDoc(doc(db, 'books', bookId), bookDoc);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `books/${bookId}`);
    }

    return { book: bookDoc };
  },

  async deleteBook(bookId, bookMeta = null) {
    const u = auth.currentUser;
    if (!u || !isFounderEmail(u)) {
      throw new Error('Only the app founder can remove books.');
    }

    const chunkCount = Number(bookMeta?.chunkCount || 0);
    const textBatchCount = Number(bookMeta?.textBatchCount || 0);

    for (let i = 0; i < chunkCount; i++) {
      await deleteDoc(doc(db, 'bookChunks', `${bookId}_${i}`)).catch(() => {});
    }
    for (let b = 0; b < textBatchCount; b++) {
      await deleteDoc(doc(db, 'bookTexts', `${bookId}_${b}`)).catch(() => {});
    }
    try {
      await deleteDoc(doc(db, 'books', bookId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `books/${bookId}`);
    }
    return { ok: true };
  },

  async getProgress(bookId) {
    const u = auth.currentUser;
    const mirror = loadMirror();
    const fallback = {
      currentPage: 1,
      totalPages: 1,
      zoom: 1,
      bookmarks: [],
      highlights: [],
      notes: []
    };
    if (!u) return { progress: mirror.progress?.[bookId] || fallback };

    const stateId = `${u.uid}__${bookId}`;
    try {
      const snap = await getDoc(doc(db, 'readingStates', stateId));
      if (!snap.exists()) {
        return { progress: mirror.progress?.[bookId] || fallback };
      }
      const d = snap.data();

      const [bmSnap, hlSnap, noteSnap] = await Promise.all([
        getDocs(query(collection(db, 'readingStates', stateId, 'bookmarks'), where('ownerId', '==', u.uid))),
        getDocs(query(collection(db, 'readingStates', stateId, 'highlights'), where('ownerId', '==', u.uid))),
        getDocs(query(collection(db, 'readingStates', stateId, 'notes'), where('ownerId', '==', u.uid)))
      ]);

      const bookmarks = [];
      bmSnap.forEach((docSnap) => {
        const p = Number(docSnap.data()?.page);
        if (Number.isInteger(p) && p >= 1) bookmarks.push(p);
      });
      bookmarks.sort((a, b) => a - b);

      const highlights = [];
      hlSnap.forEach((docSnap) => {
        const item = docSnap.data();
        if (item?.id && item?.text) {
          highlights.push({ id: item.id, page: Number(item.page || 1), text: item.text });
        }
      });

      const notes = [];
      noteSnap.forEach((docSnap) => {
        const item = docSnap.data();
        if (item?.id && item?.text) {
          notes.push({
            id: item.id,
            page: Number(item.page || 1),
            quote: item.quote || '',
            text: item.text,
            createdAt: item.createdAt || new Date().toISOString()
          });
        }
      });
      notes.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

      if (!this._syncedProgress) this._syncedProgress = new Map();
      this._syncedProgress.set(bookId, {
        bookmarks: new Set(bookmarks.map((p) => `page_${p}`)),
        highlights: new Set(highlights.map((h) => String(h.id))),
        notes: new Set(notes.map((n) => String(n.id)))
      });

      const progress = {
        currentPage: Number(d.currentPage || 1),
        totalPages: Number(d.totalPages || 1),
        zoom: Number(d.zoom || 1),
        bookmarks,
        highlights,
        notes
      };
      mirror.progress[bookId] = progress;
      saveMirror({ progress: mirror.progress });
      return { progress };
    } catch (err) {
      if (mirror.progress?.[bookId]) {
        return { progress: mirror.progress[bookId] };
      }
      if (String(err?.message || '').toLowerCase().includes('permission')) {
        handleFirestoreError(err, OperationType.GET, `readingStates/${stateId}`);
      }
      return { progress: fallback };
    }
  },

  async saveProgress(bookId, progress) {
    const u = auth.currentUser;
    const mirror = loadMirror();
    const cleanBookmarks = Array.isArray(progress.bookmarks)
      ? Array.from(new Set(progress.bookmarks.map((p) => Math.max(1, Math.round(Number(p || 1)))))).slice(0, 200)
      : [];
    const cleanHighlights = Array.isArray(progress.highlights)
      ? progress.highlights.slice(0, 300).map((h) => ({
          id: String(h.id || `hl_${Date.now()}`).slice(0, 80),
          page: Math.max(1, Math.round(Number(h.page || 1))),
          text: String(h.text || '').slice(0, 1000)
        })).filter((h) => h.text.length > 0)
      : [];
    const cleanNotes = Array.isArray(progress.notes)
      ? progress.notes.slice(0, 300).map((n) => ({
          id: String(n.id || `note_${Date.now()}`).slice(0, 80),
          page: Math.max(1, Math.round(Number(n.page || 1))),
          quote: String(n.quote || '').slice(0, 1000),
          text: String(n.text || '').slice(0, 4000),
          createdAt: String(n.createdAt || new Date().toISOString()).slice(0, 64)
        })).filter((n) => n.text.length > 0)
      : [];

    const clean = {
      currentPage: Math.max(1, Math.round(Number(progress.currentPage || 1))),
      totalPages: Math.max(1, Math.round(Number(progress.totalPages || 1))),
      zoom: Math.max(0.5, Math.min(3.0, Number(progress.zoom || 1))),
      bookmarks: cleanBookmarks,
      highlights: cleanHighlights,
      notes: cleanNotes
    };
    mirror.progress[bookId] = clean;
    saveMirror({ progress: mirror.progress });
    if (!u) return { progress: clean };

    const stateId = `${u.uid}__${bookId}`;
    const statePayload = {
      ownerId: u.uid,
      bookId: String(bookId).slice(0, 120),
      currentPage: clean.currentPage,
      totalPages: clean.totalPages,
      zoom: clean.zoom,
      bookmarkCount: cleanBookmarks.length,
      highlightCount: cleanHighlights.length,
      noteCount: cleanNotes.length,
      updatedAt: serverTimestamp()
    };

    try {
      await setDoc(doc(db, 'readingStates', stateId), statePayload, { merge: true });

      if (!this._syncedProgress) this._syncedProgress = new Map();
      const prev = this._syncedProgress.get(bookId) || {
        bookmarks: new Set(),
        highlights: new Set(),
        notes: new Set()
      };

      const nextBmIds = new Set(cleanBookmarks.map((p) => `page_${p}`));
      for (const p of cleanBookmarks) {
        const bmId = `page_${p}`;
        if (!prev.bookmarks.has(bmId)) {
          await setDoc(doc(db, 'readingStates', stateId, 'bookmarks', bmId), {
            ownerId: u.uid,
            page: p,
            updatedAt: serverTimestamp()
          });
        }
      }
      for (const oldBm of prev.bookmarks) {
        if (!nextBmIds.has(oldBm)) {
          await deleteDoc(doc(db, 'readingStates', stateId, 'bookmarks', oldBm)).catch(() => {});
        }
      }

      const nextHlIds = new Set(cleanHighlights.map((h) => h.id));
      for (const h of cleanHighlights) {
        if (!prev.highlights.has(h.id)) {
          await setDoc(doc(db, 'readingStates', stateId, 'highlights', h.id), {
            ownerId: u.uid,
            id: h.id,
            page: h.page,
            text: h.text,
            updatedAt: serverTimestamp()
          });
        }
      }
      for (const oldHl of prev.highlights) {
        if (!nextHlIds.has(oldHl)) {
          await deleteDoc(doc(db, 'readingStates', stateId, 'highlights', oldHl)).catch(() => {});
        }
      }

      const nextNoteIds = new Set(cleanNotes.map((n) => n.id));
      for (const n of cleanNotes) {
        if (!prev.notes.has(n.id)) {
          await setDoc(doc(db, 'readingStates', stateId, 'notes', n.id), {
            ownerId: u.uid,
            id: n.id,
            page: n.page,
            quote: n.quote,
            text: n.text,
            createdAt: n.createdAt,
            updatedAt: serverTimestamp()
          });
        }
      }
      for (const oldNote of prev.notes) {
        if (!nextNoteIds.has(oldNote)) {
          await deleteDoc(doc(db, 'readingStates', stateId, 'notes', oldNote)).catch(() => {});
        }
      }

      this._syncedProgress.set(bookId, {
        bookmarks: nextBmIds,
        highlights: nextHlIds,
        notes: nextNoteIds
      });
    } catch (err) {
      if (navigator.onLine && String(err?.message || '').toLowerCase().includes('permission')) {
        handleFirestoreError(err, OperationType.WRITE, `readingStates/${stateId}`);
      }
    }
    return { progress: clean };
  },

  async translate(text, targetLang) {
    const cached = getCachedTranslation(text, targetLang);
    if (cached) return cached;

    if (!navigator.onLine) {
      throw new Error('Translation requires internet for new pages (previously translated passages work offline).');
    }

    const resp = await callAuthedApi('/api/translate', {
      method: 'POST',
      body: JSON.stringify({ text, targetLang })
    });
    const data = await resp.json();
    setCachedTranslation(text, targetLang, data);
    return data;
  },

  async ttsAudio(text, voice = 'en-IN-NeerjaNeural', lang = '') {
    if (!navigator.onLine) {
      throw new Error('Cloud narrator is offline — falling back to device voice.');
    }
    const resp = await callAuthedApi('/api/tts', {
      method: 'POST',
      body: JSON.stringify({ text, voice, lang })
    });
    return resp.arrayBuffer();
  }
};
