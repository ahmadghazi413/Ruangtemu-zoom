import * as pdfjsLib from 'pdfjs-dist';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { isLowSpecDevice, isUltraLowRamDevice } from './deviceTier';

function ensurePdfBrowserPolyfills(): void {
  const promiseAny = Promise as unknown as {
    withResolvers?: <T>() => {
      promise: Promise<T>;
      resolve: (value: T | PromiseLike<T>) => void;
      reject: (reason?: unknown) => void;
    };
  };
  if (typeof promiseAny.withResolvers !== 'function') {
    promiseAny.withResolvers = function <T>() {
      let resolve!: (value: T | PromiseLike<T>) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };
  }

  const urlAny = URL as unknown as { parse?: (url: string, base?: string | URL) => URL | null };
  if (typeof urlAny.parse !== 'function') {
    urlAny.parse = (url: string, base?: string | URL) => {
      try {
        return base !== undefined ? new URL(url, base) : new URL(url);
      } catch {
        return null;
      }
    };
  }

  const mapProto = Map.prototype as unknown as {
    getOrInsertComputed?: <K, V>(this: Map<K, V>, key: K, callbackFn: (key: K) => V) => V;
  };
  if (typeof mapProto.getOrInsertComputed !== 'function') {
    mapProto.getOrInsertComputed = function <K, V>(
      this: Map<K, V>,
      key: K,
      callbackFn: (key: K) => V,
    ): V {
      if (this.has(key)) return this.get(key) as V;
      const val = callbackFn(key);
      this.set(key, val);
      return val;
    };
  }
}

ensurePdfBrowserPolyfills();
pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

export interface ParsedDocumentResult {
  title: string;
  fileType: 'pdf' | 'docx' | 'pptx';
  aspectRatio: number;
  pages: string[];
}

const MAX_PAGES = 50;
const MAX_FILE_BYTES = 25 * 1024 * 1024;

let cachedWebpSupport: boolean | null = null;

function canvasToCompactDataUrl(canvas: HTMLCanvasElement, quality = 0.84): string {
  if (cachedWebpSupport === null) {
    try {
      const test = canvas.toDataURL('image/webp', quality);
      cachedWebpSupport = test.startsWith('data:image/webp');
    } catch {
      cachedWebpSupport = false;
    }
  }
  if (cachedWebpSupport) {
    return canvas.toDataURL('image/webp', quality);
  }
  return canvas.toDataURL('image/jpeg', quality);
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Gagal memuat gambar internal dokumen.'));
    img.src = src;
  });
}

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (ctx.measureText(word).width > maxWidth) {
        let chunk = '';
        for (const ch of word) {
          if (ctx.measureText(chunk + ch).width <= maxWidth) {
            chunk += ch;
          } else {
            if (chunk) lines.push(chunk);
            chunk = ch;
          }
        }
        current = chunk;
      } else {
        current = word;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

async function parsePdfToPages(
  arrayBuffer: ArrayBuffer,
  title: string,
  onProgress?: (status: string) => void,
): Promise<ParsedDocumentResult> {
  onProgress?.('Membuka file PDF...');
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) });
  const pdf = await loadingTask.promise;

  try {
    const total = Math.min(pdf.numPages, MAX_PAGES);
    if (total === 0) {
      throw new Error('File PDF tidak memiliki halaman.');
    }

    const pages: string[] = [];
    let aspectRatio = 16 / 9;
    const lowSpec = isLowSpecDevice();
    const targetWidth = lowSpec || total > 20 ? 1080 : 1280;
    const quality = total > 25 ? 0.76 : 0.82;

    for (let i = 1; i <= total; i++) {
      onProgress?.(`Merender halaman PDF ${i} / ${total}...`);
      const page = await pdf.getPage(i);
      const baseViewport = page.getViewport({ scale: 1 });
      if (i === 1 && baseViewport.width > 0 && baseViewport.height > 0) {
        aspectRatio = baseViewport.width / baseViewport.height;
      }
      const scale = Math.min(2.0, Math.max(0.7, targetWidth / Math.max(1, baseViewport.width)));
      const viewport = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(2, Math.round(viewport.width));
      canvas.height = Math.max(2, Math.round(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Gagal menyiapkan kanvas PDF.');

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvas, canvasContext: ctx, viewport }).promise;
      pages.push(canvasToCompactDataUrl(canvas, quality));
      releaseCanvas(canvas);
      page.cleanup?.();
      await yieldToMain();
    }

    return { title, fileType: 'pdf', aspectRatio, pages };
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}

type DocBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'listItem'; prefix: string; text: string }
  | { kind: 'table'; rows: string[][] }
  | { kind: 'image'; src: string };

async function parseDocxToPages(
  arrayBuffer: ArrayBuffer,
  title: string,
  onProgress?: (status: string) => void,
): Promise<ParsedDocumentResult> {
  onProgress?.('Membaca isi dokumen Word...');
  const result = await mammoth.convertToHtml(
    { arrayBuffer },
    { convertImage: mammoth.images.dataUri },
  );

  const parsed = new DOMParser().parseFromString(result.value || '', 'text/html');
  const blocks: DocBlock[] = [];

  const extractInlineImages = (el: Element) => {
    const imgs = el.querySelectorAll('img');
    imgs.forEach((img) => {
      const src = img.getAttribute('src');
      if (src && src.startsWith('data:image/')) {
        blocks.push({ kind: 'image', src });
      }
    });
  };

  const walkNode = (node: Element) => {
    const tag = node.tagName.toLowerCase();
    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
      const text = (node.textContent || '').trim();
      if (text) blocks.push({ kind: 'heading', level: Number(tag.slice(1)), text });
      extractInlineImages(node);
      return;
    }
    if (tag === 'p') {
      const text = (node.textContent || '').trim();
      if (text) blocks.push({ kind: 'paragraph', text });
      extractInlineImages(node);
      return;
    }
    if (tag === 'ul' || tag === 'ol') {
      let idx = 1;
      Array.from(node.children).forEach((child) => {
        if (child.tagName.toLowerCase() === 'li') {
          const text = (child.textContent || '').trim();
          const prefix = tag === 'ol' ? `${idx++}.` : '•';
          if (text) blocks.push({ kind: 'listItem', prefix, text });
          extractInlineImages(child);
        }
      });
      return;
    }
    if (tag === 'table') {
      const rows: string[][] = [];
      node.querySelectorAll('tr').forEach((tr) => {
        const cells = Array.from(tr.querySelectorAll('th, td')).map((c) =>
          (c.textContent || '').replace(/\s+/g, ' ').trim(),
        );
        if (cells.length > 0) rows.push(cells);
      });
      if (rows.length > 0) blocks.push({ kind: 'table', rows });
      return;
    }
    if (tag === 'img') {
      const src = node.getAttribute('src');
      if (src && src.startsWith('data:image/')) {
        blocks.push({ kind: 'image', src });
      }
      return;
    }
    Array.from(node.children).forEach(walkNode);
  };

  Array.from(parsed.body.children).forEach(walkNode);

  if (blocks.length === 0) {
    const fallbackText = (parsed.body.textContent || '').trim();
    if (!fallbackText) {
      throw new Error('Dokumen Word tidak memiliki isi teks atau gambar yang dapat ditampilkan.');
    }
    blocks.push({ kind: 'paragraph', text: fallbackText });
  }

  onProgress?.('Menyusun halaman dokumen Word...');
  const pageW = 1160;
  const pageH = 1500;
  const padX = 88;
  const topY = 96;
  const bottomY = pageH - 88;
  const contentW = pageW - padX * 2;

  const canvases: HTMLCanvasElement[] = [];

  const createPage = () => {
    const canvas = document.createElement('canvas');
    canvas.width = pageW;
    canvas.height = pageH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Gagal membuat halaman Word.');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, pageW, pageH);

    // Subtle header rule
    ctx.fillStyle = '#64748B';
    ctx.font = '500 18px "Plus Jakarta Sans", sans-serif';
    ctx.textBaseline = 'top';
    ctx.fillText(title.slice(0, 70), padX, 40);
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(padX, 72);
    ctx.lineTo(pageW - padX, 72);
    ctx.stroke();

    canvases.push(canvas);
    return { canvas, ctx, y: topY };
  };

  let page = createPage();

  const ensureSpace = (needed: number) => {
    if (page.y + needed > bottomY && page.y > topY + 20) {
      if (canvases.length >= MAX_PAGES) return false;
      page = createPage();
    }
    return true;
  };

  try {
    for (const block of blocks) {
      if (canvases.length >= MAX_PAGES && page.y >= bottomY - 40) break;

      if (block.kind === 'heading') {
        const fontSize = block.level === 1 ? 36 : block.level === 2 ? 29 : 24;
        const lineHeight = Math.round(fontSize * 1.38);
        page.ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
        const lines = wrapTextLines(page.ctx, block.text, contentW);
        if (!ensureSpace(lines.length * lineHeight + 18)) break;
        page.y += 10;
        page.ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
        page.ctx.fillStyle = '#0F172A';
        for (const line of lines) {
          page.ctx.fillText(line, padX, page.y);
          page.y += lineHeight;
        }
        page.y += 12;
      } else if (block.kind === 'paragraph') {
        const fontSize = 22;
        const lineHeight = 33;
        page.ctx.font = `400 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
        const lines = wrapTextLines(page.ctx, block.text, contentW);
        for (const line of lines) {
          if (!ensureSpace(lineHeight)) break;
          page.ctx.font = `400 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
          page.ctx.fillStyle = '#1E293B';
          page.ctx.fillText(line, padX, page.y);
          page.y += lineHeight;
        }
        page.y += 14;
      } else if (block.kind === 'listItem') {
        const fontSize = 22;
        const lineHeight = 32;
        const indent = 32;
        page.ctx.font = `400 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
        const lines = wrapTextLines(page.ctx, block.text, contentW - indent);
        for (let idx = 0; idx < lines.length; idx++) {
          if (!ensureSpace(lineHeight)) break;
          page.ctx.font = `500 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
          page.ctx.fillStyle = '#1E293B';
          if (idx === 0) {
            page.ctx.fillText(block.prefix, padX + 4, page.y);
          }
          page.ctx.font = `400 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
          page.ctx.fillText(lines[idx], padX + indent, page.y);
          page.y += lineHeight;
        }
        page.y += 8;
      } else if (block.kind === 'image') {
        try {
          const img = await loadImage(block.src);
          const maxH = bottomY - topY - 40;
          const scale = Math.min(1, contentW / Math.max(1, img.width), maxH / Math.max(1, img.height));
          const drawW = Math.round(img.width * scale);
          const drawH = Math.round(img.height * scale);
          if (!ensureSpace(drawH + 20)) break;
          const drawX = padX + Math.round((contentW - drawW) / 2);
          page.ctx.drawImage(img, drawX, page.y, drawW, drawH);
          page.y += drawH + 20;
        } catch {
          // skip unreadable embedded image
        }
      } else if (block.kind === 'table') {
        const colCount = Math.max(1, ...block.rows.map((r) => r.length));
        const colW = contentW / colCount;
        const fontSize = 18;
        const cellPad = 10;
        const lineH = 25;

        for (let rIdx = 0; rIdx < block.rows.length; rIdx++) {
          const row = block.rows[rIdx];
          page.ctx.font = `${rIdx === 0 ? '600' : '400'} ${fontSize}px "Plus Jakarta Sans", sans-serif`;
          const wrappedCells = row.map((cell) => wrapTextLines(page.ctx, cell, colW - cellPad * 2));
          const maxLines = Math.max(1, ...wrappedCells.map((l) => l.length));
          const rowH = maxLines * lineH + cellPad * 2;
          if (!ensureSpace(rowH)) break;

          for (let cIdx = 0; cIdx < colCount; cIdx++) {
            const x = padX + cIdx * colW;
            page.ctx.fillStyle = rIdx === 0 ? '#F1F5F9' : '#FFFFFF';
            page.ctx.fillRect(x, page.y, colW, rowH);
            page.ctx.strokeStyle = '#CBD5E1';
            page.ctx.lineWidth = 1;
            page.ctx.strokeRect(x, page.y, colW, rowH);

            page.ctx.fillStyle = '#0F172A';
            page.ctx.font = `${rIdx === 0 ? '600' : '400'} ${fontSize}px "Plus Jakarta Sans", sans-serif`;
            const lines = wrappedCells[cIdx] || [];
            lines.forEach((line, lIdx) => {
              page.ctx.fillText(line, x + cellPad, page.y + cellPad + lIdx * lineH);
            });
          }
          page.y += rowH;
        }
        page.y += 18;
      }
    }

    const totalPages = canvases.length;
    const pages = canvases.map((canvas, idx) => {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#64748B';
        ctx.font = '500 18px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(`Halaman ${idx + 1} / ${totalPages}`, pageW / 2, pageH - 36);
        ctx.textAlign = 'left';
      }
      const dataUrl = canvasToCompactDataUrl(canvas, 0.82);
      releaseCanvas(canvas);
      return dataUrl;
    });

    return {
      title,
      fileType: 'docx',
      aspectRatio: pageW / pageH,
      pages,
    };
  } finally {
    canvases.forEach(releaseCanvas);
  }
}

function resolveZipTarget(baseFolder: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = `${baseFolder}/${target}`.split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  return stack.join('/');
}

function findZipEntry(zip: JSZip, targetPath: string): JSZip.JSZipObject | null {
  const direct = zip.file(targetPath);
  if (direct) return direct;
  const lower = targetPath.toLowerCase();
  const matchedKey = Object.keys(zip.files).find((k) => k.toLowerCase() === lower);
  return matchedKey ? zip.file(matchedKey) : null;
}

function parseHexColor(val: string | null | undefined, fallback = '#0F172A'): string {
  if (!val) return fallback;
  const clean = val.trim().replace(/^#/, '');
  if (/^[0-9A-Fa-f]{6}$/.test(clean)) return `#${clean}`;
  return fallback;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  if (!Number.isFinite(n)) return { r: 15, g: 23, b: 42 };
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function isDarkHex(hex: string): boolean {
  const { r, g, b } = hexToRgb(hex);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum < 0.52;
}

function rgbToHex(r: number, g: number, b: number, alpha = 1): string {
  const cr = Math.max(0, Math.min(255, Math.round(r)));
  const cg = Math.max(0, Math.min(255, Math.round(g)));
  const cb = Math.max(0, Math.min(255, Math.round(b)));
  if (alpha < 0.999) {
    return `rgba(${cr}, ${cg}, ${cb}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
  }
  return `#${((1 << 24) + (cr << 16) + (cg << 8) + cb).toString(16).slice(1)}`;
}

const PRESET_COLOR_MAP: Record<string, string> = {
  black: '#000000',
  white: '#FFFFFF',
  red: '#EF4444',
  green: '#22C55E',
  blue: '#3B82F6',
  yellow: '#EAB308',
  cyan: '#06B6D4',
  magenta: '#EC4899',
  gray: '#64748B',
  grey: '#64748B',
  dkgray: '#334155',
  ltgray: '#CBD5E1',
  orange: '#F97316',
  purple: '#8B5CF6',
  navy: '#1E3A8A',
  teal: '#0D9488',
};

function findFirstByLocalName(parent: Element | Document, localName: string): Element | null {
  const all = parent.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    if (all[i].localName === localName) return all[i];
  }
  return null;
}

function findDirectChildrenByLocalName(parent: Element, localName: string): Element[] {
  const out: Element[] = [];
  for (let i = 0; i < parent.children.length; i++) {
    if (parent.children[i].localName === localName) out.push(parent.children[i]);
  }
  return out;
}

function applyColorModifiers(baseHex: string, colorEl: Element): string {
  let { r, g, b } = hexToRgb(baseHex);
  let alpha = 1;

  for (const mod of Array.from(colorEl.children)) {
    const valNum = Number(mod.getAttribute('val'));
    if (!Number.isFinite(valNum)) continue;
    const frac = valNum / 100000;
    const name = mod.localName;
    if (name === 'tint') {
      r = r + (255 - r) * (1 - frac);
      g = g + (255 - g) * (1 - frac);
      b = b + (255 - b) * (1 - frac);
    } else if (name === 'shade') {
      r = r * frac;
      g = g * frac;
      b = b * frac;
    } else if (name === 'lumMod') {
      r = r * frac;
      g = g * frac;
      b = b * frac;
    } else if (name === 'lumOff') {
      r = r + 255 * frac;
      g = g + 255 * frac;
      b = b + 255 * frac;
    } else if (name === 'alpha') {
      alpha = frac;
    }
  }

  return rgbToHex(r, g, b, alpha);
}

function resolveColorNode(
  node: Element | null,
  themeColors: Record<string, string>,
  clrMap: Record<string, string>,
  fallback: string | null = null,
): string | null {
  if (!node) return fallback;
  const srgb = findFirstByLocalName(node, 'srgbClr');
  if (srgb) {
    const base = parseHexColor(srgb.getAttribute('val'), fallback ?? '#0F172A');
    return applyColorModifiers(base, srgb);
  }
  const scheme = findFirstByLocalName(node, 'schemeClr');
  if (scheme) {
    const rawVal = scheme.getAttribute('val') || '';
    const mapped =
      clrMap[rawVal] ||
      (rawVal === 'tx1'
        ? clrMap.tx1 || 'dk1'
        : rawVal === 'tx2'
          ? clrMap.tx2 || 'dk2'
          : rawVal === 'bg1'
            ? clrMap.bg1 || 'lt1'
            : rawVal === 'bg2'
              ? clrMap.bg2 || 'lt2'
              : rawVal);
    const base = themeColors[mapped] || themeColors[rawVal];
    if (!base) return fallback;
    return applyColorModifiers(base, scheme);
  }
  const prst = findFirstByLocalName(node, 'prstClr');
  if (prst) {
    const val = (prst.getAttribute('val') || '').toLowerCase();
    const base = PRESET_COLOR_MAP[val];
    if (base) return applyColorModifiers(base, prst);
  }
  const sys = findFirstByLocalName(node, 'sysClr');
  if (sys) {
    const base = parseHexColor(sys.getAttribute('lastClr'), fallback ?? '#0F172A');
    return applyColorModifiers(base, sys);
  }
  return fallback;
}

interface ParsedRels {
  byId: Map<string, string>;
  byType: Map<string, string>;
}

async function parseZipRels(
  zip: JSZip,
  xmlParser: DOMParser,
  relsPath: string,
  baseFolder: string,
): Promise<ParsedRels> {
  const byId = new Map<string, string>();
  const byType = new Map<string, string>();
  const relFile = findZipEntry(zip, relsPath);
  if (!relFile) return { byId, byType };
  try {
    const relDoc = xmlParser.parseFromString(await relFile.async('text'), 'application/xml');
    const relNodes = relDoc.getElementsByTagName('*');
    for (let i = 0; i < relNodes.length; i++) {
      if (relNodes[i].localName === 'Relationship') {
        const id = relNodes[i].getAttribute('Id');
        const target = relNodes[i].getAttribute('Target');
        const type = relNodes[i].getAttribute('Type') || '';
        if (id && target) {
          const resolved = resolveZipTarget(baseFolder, target);
          byId.set(id, resolved);
          if (type) byType.set(type, resolved);
        }
      }
    }
  } catch {
    // ignore malformed rels
  }
  return { byId, byType };
}

async function loadZipImageCached(
  zip: JSZip,
  path: string,
  cache: Map<string, HTMLImageElement | null>,
): Promise<HTMLImageElement | null> {
  if (cache.has(path)) return cache.get(path) ?? null;
  const file = findZipEntry(zip, path);
  if (!file) {
    cache.set(path, null);
    return null;
  }
  const ext = path.split('.').pop()?.toLowerCase() || 'png';
  if (ext === 'emf' || ext === 'wmf') {
    cache.set(path, null);
    return null;
  }
  const mime =
    ext === 'jpg' || ext === 'jpeg'
      ? 'image/jpeg'
      : ext === 'webp'
        ? 'image/webp'
        : ext === 'gif'
          ? 'image/gif'
          : ext === 'svg'
            ? 'image/svg+xml'
            : 'image/png';
  try {
    const blob = await file.async('blob');
    const typedBlob = new Blob([blob], { type: mime });
    const objectUrl = URL.createObjectURL(typedBlob);
    try {
      const img = await loadImage(objectUrl);
      const maxCacheEntries = isUltraLowRamDevice() ? 12 : 35;
      if (cache.size > maxCacheEntries) {
        const firstKey = cache.keys().next().value;
        if (firstKey !== undefined) cache.delete(firstKey);
      }
      cache.set(path, img);
      return img;
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    cache.set(path, null);
    return null;
  }
}

function getEmbedRelId(el: Element | null): string | null {
  if (!el) return null;
  return (
    el.getAttribute('r:embed') ||
    el.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'embed') ||
    el.getAttribute('r:link') ||
    null
  );
}

function buildCanvasGradient(
  ctx: CanvasRenderingContext2D,
  gradEl: Element,
  box: { x: number; y: number; w: number; h: number },
  themeColors: Record<string, string>,
  clrMap: Record<string, string>,
): CanvasGradient | null {
  const gsLst = findFirstByLocalName(gradEl, 'gsLst');
  if (!gsLst) return null;
  const stops = findDirectChildrenByLocalName(gsLst, 'gs');
  if (stops.length === 0) return null;

  const lin = findFirstByLocalName(gradEl, 'lin');
  const angRaw = Number(lin?.getAttribute('ang') ?? 5400000); // default 90deg top->bottom
  const rad = ((Number.isFinite(angRaw) ? angRaw / 60000 : 90) * Math.PI) / 180;
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const dx = Math.cos(rad) * (box.w / 2);
  const dy = Math.sin(rad) * (box.h / 2);
  const gradient = ctx.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);

  const parsedStops = stops
    .map((gs) => {
      const pos = Math.max(0, Math.min(1, Number(gs.getAttribute('pos') || 0) / 100000));
      const color = resolveColorNode(gs, themeColors, clrMap, null);
      return color ? { pos, color } : null;
    })
    .filter((s): s is { pos: number; color: string } => Boolean(s))
    .sort((a, b) => a.pos - b.pos);

  if (parsedStops.length === 0) return null;
  for (const s of parsedStops) {
    gradient.addColorStop(s.pos, s.color);
  }
  return gradient;
}

function unwrapSpTreeChildren(container: Element): Element[] {
  const result: Element[] = [];
  for (const child of Array.from(container.children)) {
    if (child.localName === 'AlternateContent') {
      const choice = findDirectChildrenByLocalName(child, 'Choice')[0];
      const fallback = findDirectChildrenByLocalName(child, 'Fallback')[0];
      const picked = choice || fallback;
      if (picked) {
        result.push(...unwrapSpTreeChildren(picked));
      }
    } else {
      result.push(child);
    }
  }
  return result;
}

interface ParsedSlideLayer {
  doc: Document;
  rels: ParsedRels;
}

async function parsePptxToPages(
  arrayBuffer: ArrayBuffer,
  title: string,
  onProgress?: (status: string) => void,
): Promise<ParsedDocumentResult> {
  onProgress?.('Membuka presentasi PowerPoint...');
  const zip = await JSZip.loadAsync(arrayBuffer);
  const xmlParser = new DOMParser();
  const imageCache = new Map<string, HTMLImageElement | null>();

  const defaultThemeColors: Record<string, string> = {
    dk1: '#0F172A',
    lt1: '#FFFFFF',
    dk2: '#334155',
    lt2: '#F1F5F9',
    accent1: '#0E72ED',
    accent2: '#EA580C',
    accent3: '#16A34A',
    accent4: '#EAB308',
    accent5: '#06B6D4',
    accent6: '#8B5CF6',
  };

  const readThemeColors = async (themePath: string): Promise<Record<string, string>> => {
    const colors = { ...defaultThemeColors };
    const themeFile = findZipEntry(zip, themePath);
    if (!themeFile) return colors;
    try {
      const themeDoc = xmlParser.parseFromString(await themeFile.async('text'), 'application/xml');
      const clrScheme = findFirstByLocalName(themeDoc, 'clrScheme');
      if (clrScheme) {
        for (const child of Array.from(clrScheme.children)) {
          const srgb = findFirstByLocalName(child, 'srgbClr');
          const sys = findFirstByLocalName(child, 'sysClr');
          if (srgb) {
            colors[child.localName] = parseHexColor(srgb.getAttribute('val'), colors[child.localName] || '#0F172A');
          } else if (sys) {
            colors[child.localName] = parseHexColor(sys.getAttribute('lastClr'), colors[child.localName] || '#0F172A');
          }
        }
      }
    } catch {
      // keep defaults
    }
    return colors;
  };

  const baseThemeColors = await readThemeColors('ppt/theme/theme1.xml');

  let slideCx = 12192000;
  let slideCy = 6858000;
  let slidePaths: string[] = [];

  const presXmlFile = findZipEntry(zip, 'ppt/presentation.xml');
  const presRels = await parseZipRels(zip, xmlParser, 'ppt/_rels/presentation.xml.rels', 'ppt');

  if (presXmlFile) {
    const presDoc = xmlParser.parseFromString(await presXmlFile.async('text'), 'application/xml');
    const sldSz = findFirstByLocalName(presDoc, 'sldSz');
    if (sldSz) {
      const cx = Number(sldSz.getAttribute('cx'));
      const cy = Number(sldSz.getAttribute('cy'));
      if (Number.isFinite(cx) && cx > 0 && Number.isFinite(cy) && cy > 0) {
        slideCx = cx;
        slideCy = cy;
      }
    }

    const sldIds = presDoc.getElementsByTagName('*');
    for (let i = 0; i < sldIds.length; i++) {
      if (sldIds[i].localName === 'sldId') {
        const rId =
          sldIds[i].getAttribute('r:id') ||
          sldIds[i].getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
        const resolved = rId ? presRels.byId.get(rId) : null;
        if (resolved && findZipEntry(zip, resolved)) {
          slidePaths.push(resolved);
        }
      }
    }
  }

  if (slidePaths.length === 0) {
    slidePaths = Object.keys(zip.files)
      .filter((p) => /^ppt\/slides\/slide\d+\.xml$/i.test(p))
      .sort((a, b) => {
        const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] || 0);
        const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] || 0);
        return na - nb;
      });
  }

  if (slidePaths.length === 0) {
    throw new Error('Tidak ditemukan slide pada file PPTX ini.');
  }

  const aspectRatio = slideCx / slideCy;
  const total = Math.min(slidePaths.length, MAX_PAGES);
  const ultraLowRam = isUltraLowRamDevice();
  const lowSpec = isLowSpecDevice();
  const canvasW = ultraLowRam
    ? 760
    : lowSpec
      ? total > 20
        ? 860
        : 960
      : total > 18
        ? 1080
        : 1240;
  const canvasH = Math.max(200, Math.round(canvasW / aspectRatio));
  const outputQuality = ultraLowRam ? 0.68 : lowSpec ? 0.72 : total > 24 ? 0.75 : 0.82;
  const pages: string[] = [];

  const layerCache = new Map<string, ParsedSlideLayer | null>();
  const themeCache = new Map<string, Record<string, string>>();

  const loadLayer = async (layerPath: string | null): Promise<ParsedSlideLayer | null> => {
    if (!layerPath) return null;
    if (layerCache.has(layerPath)) return layerCache.get(layerPath) ?? null;
    const f = findZipEntry(zip, layerPath);
    if (!f) {
      layerCache.set(layerPath, null);
      return null;
    }
    try {
      const doc = xmlParser.parseFromString(await f.async('text'), 'application/xml');
      const parts = layerPath.split('/');
      const fileName = parts.pop() || '';
      const folder = parts.join('/');
      const relsPath = `${folder}/_rels/${fileName}.rels`;
      const rels = await parseZipRels(zip, xmlParser, relsPath, folder);
      const layer = { doc, rels };
      layerCache.set(layerPath, layer);
      return layer;
    } catch {
      layerCache.set(layerPath, null);
      return null;
    }
  };

  const findRelBySuffix = (rels: ParsedRels, suffix: string): string | null => {
    for (const [type, target] of rels.byType.entries()) {
      if (type.toLowerCase().endsWith(suffix.toLowerCase())) return target;
    }
    return null;
  };

  try {
    for (let sIdx = 0; sIdx < total; sIdx++) {
      onProgress?.(`Merender slide PPT ${sIdx + 1} / ${total}...`);
      const slidePath = slidePaths[sIdx];
      const slideLayer = await loadLayer(slidePath);
      if (!slideLayer) continue;

      const layoutPath = findRelBySuffix(slideLayer.rels, '/slideLayout');
      const layoutLayer = await loadLayer(layoutPath);
      const masterPath = layoutLayer ? findRelBySuffix(layoutLayer.rels, '/slideMaster') : null;
      const masterLayer = await loadLayer(masterPath);

      // Theme per master if linked
      let themeColors = baseThemeColors;
      if (masterLayer) {
        const masterThemePath = findRelBySuffix(masterLayer.rels, '/theme');
        if (masterThemePath) {
          if (!themeCache.has(masterThemePath)) {
            themeCache.set(masterThemePath, await readThemeColors(masterThemePath));
          }
          themeColors = themeCache.get(masterThemePath) ?? baseThemeColors;
        }
      }

      // Read clrMap from slideMaster (fallback standard mapping)
      const clrMap: Record<string, string> = {
        bg1: 'lt1',
        tx1: 'dk1',
        bg2: 'lt2',
        tx2: 'dk2',
        accent1: 'accent1',
        accent2: 'accent2',
        accent3: 'accent3',
        accent4: 'accent4',
        accent5: 'accent5',
        accent6: 'accent6',
      };
      if (masterLayer) {
        const clrMapEl = findFirstByLocalName(masterLayer.doc, 'clrMap');
        if (clrMapEl) {
          for (const attr of Array.from(clrMapEl.attributes)) {
            clrMap[attr.name] = attr.value;
          }
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = canvasW;
      canvas.height = canvasH;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Gagal membuat kanvas slide.');

      try {
        // 1. Background resolution: slide -> layout -> master
        let slideBgColor = themeColors[clrMap.bg1] || '#FFFFFF';
        ctx.fillStyle = slideBgColor;
        ctx.fillRect(0, 0, canvasW, canvasH);

        const bgLayers = [slideLayer, layoutLayer, masterLayer].filter(
          (l): l is ParsedSlideLayer => Boolean(l),
        );
        for (const layer of bgLayers) {
          const cSld = findFirstByLocalName(layer.doc, 'cSld');
          const bgNode = cSld ? findDirectChildrenByLocalName(cSld, 'bg')[0] : findFirstByLocalName(layer.doc, 'bg');
          if (!bgNode) continue;

          let paintedBg = false;
          const bgPr = findDirectChildrenByLocalName(bgNode, 'bgPr')[0];
          const bgRef = findDirectChildrenByLocalName(bgNode, 'bgRef')[0];

          if (bgPr) {
            const solidFill = findDirectChildrenByLocalName(bgPr, 'solidFill')[0];
            const gradFill = findDirectChildrenByLocalName(bgPr, 'gradFill')[0];
            const blipFill = findDirectChildrenByLocalName(bgPr, 'blipFill')[0];

            if (solidFill) {
              const hex = resolveColorNode(solidFill, themeColors, clrMap, null);
              if (hex) {
                slideBgColor = hex;
                ctx.fillStyle = hex;
                ctx.fillRect(0, 0, canvasW, canvasH);
                paintedBg = true;
              }
            } else if (gradFill) {
              const grad = buildCanvasGradient(ctx, gradFill, { x: 0, y: 0, w: canvasW, h: canvasH }, themeColors, clrMap);
              if (grad) {
                ctx.fillStyle = grad;
                ctx.fillRect(0, 0, canvasW, canvasH);
                const firstStop = findFirstByLocalName(gradFill, 'gs');
                const stopHex = resolveColorNode(firstStop, themeColors, clrMap, null);
                if (stopHex) slideBgColor = stopHex;
                paintedBg = true;
              }
            }

            if (blipFill) {
              const blip = findFirstByLocalName(blipFill, 'blip');
              const rId = getEmbedRelId(blip);
              const mediaPath = rId ? layer.rels.byId.get(rId) : null;
              if (mediaPath) {
                const bgImg = await loadZipImageCached(zip, mediaPath, imageCache);
                if (bgImg) {
                  ctx.drawImage(bgImg, 0, 0, canvasW, canvasH);
                  paintedBg = true;
                }
              }
            }
          } else if (bgRef) {
            const hex = resolveColorNode(bgRef, themeColors, clrMap, null);
            if (hex) {
              slideBgColor = hex;
              ctx.fillStyle = hex;
              ctx.fillRect(0, 0, canvasW, canvasH);
              paintedBg = true;
            }
          }

          if (paintedBg) break;
        }

        const emuToX = (emu: number) => (emu / slideCx) * canvasW;
        const emuToY = (emu: number) => (emu / slideCy) * canvasH;

        const getXfrmBox = (
          node: Element,
        ): { x: number; y: number; w: number; h: number; rotDeg: number; flipH: boolean; flipV: boolean } | null => {
          const spPr = findDirectChildrenByLocalName(node, 'spPr')[0] || findFirstByLocalName(node, 'spPr');
          const xfrm = spPr ? findDirectChildrenByLocalName(spPr, 'xfrm')[0] || findFirstByLocalName(spPr, 'xfrm') : findFirstByLocalName(node, 'xfrm');
          if (!xfrm) return null;
          const off = findDirectChildrenByLocalName(xfrm, 'off')[0] || findFirstByLocalName(xfrm, 'off');
          const ext = findDirectChildrenByLocalName(xfrm, 'ext')[0] || findFirstByLocalName(xfrm, 'ext');
          if (!off || !ext) return null;
          const x = emuToX(Number(off.getAttribute('x') || 0));
          const y = emuToY(Number(off.getAttribute('y') || 0));
          const w = emuToX(Number(ext.getAttribute('cx') || 0));
          const h = emuToY(Number(ext.getAttribute('cy') || 0));
          if (!Number.isFinite(w) || !Number.isFinite(h) || w < 0 || h < 0 || (w === 0 && h === 0)) return null;
          const rotRaw = Number(xfrm.getAttribute('rot') || 0);
          const rotDeg = Number.isFinite(rotRaw) ? rotRaw / 60000 : 0;
          const flipH = xfrm.getAttribute('flipH') === '1';
          const flipV = xfrm.getAttribute('flipV') === '1';
          return { x, y, w, h, rotDeg, flipH, flipV };
        };

        const traceShapePath = (
          prst: string,
          x: number,
          y: number,
          w: number,
          h: number,
        ) => {
          ctx.beginPath();
          if (prst === 'ellipse') {
            ctx.ellipse(x + w / 2, y + h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
          } else if (prst === 'roundRect') {
            const r = Math.min(w, h) * 0.14;
            drawRoundedRectPath(ctx, x, y, w, h, r);
          } else if (prst === 'triangle' || prst === 'isoscelesTriangle') {
            ctx.moveTo(x + w / 2, y);
            ctx.lineTo(x + w, y + h);
            ctx.lineTo(x, y + h);
            ctx.closePath();
          } else if (prst === 'rightArrow') {
            const shaftH = h * 0.45;
            const headX = x + w * 0.62;
            ctx.moveTo(x, y + (h - shaftH) / 2);
            ctx.lineTo(headX, y + (h - shaftH) / 2);
            ctx.lineTo(headX, y);
            ctx.lineTo(x + w, y + h / 2);
            ctx.lineTo(headX, y + h);
            ctx.lineTo(headX, y + (h + shaftH) / 2);
            ctx.lineTo(x, y + (h + shaftH) / 2);
            ctx.closePath();
          } else {
            ctx.rect(x, y, w, h);
          }
        };

        const drawShapeText = (
          node: Element,
          box: { x: number; y: number; w: number; h: number },
          shapeFillHex: string | null,
        ) => {
          const txBody = findDirectChildrenByLocalName(node, 'txBody')[0];
          if (!txBody) return;
          const paragraphs = findDirectChildrenByLocalName(txBody, 'p');
          if (paragraphs.length === 0) return;

          const nvSpPr = findDirectChildrenByLocalName(node, 'nvSpPr')[0];
          const ph = nvSpPr ? findFirstByLocalName(nvSpPr, 'ph') : null;
          const phType = ph?.getAttribute('type') || '';

          const defaultPt =
            phType === 'ctrTitle' || phType === 'title' ? 36 : phType === 'subTitle' ? 22 : 18;
          const defaultBold = phType === 'ctrTitle' || phType === 'title';

          const surfaceColor = shapeFillHex || slideBgColor;
          const defaultTextColor = isDarkHex(surfaceColor) ? '#F8FAFC' : '#0F172A';

          const bodyPr = findDirectChildrenByLocalName(txBody, 'bodyPr')[0];
          const anchor = bodyPr?.getAttribute('anchor') || (phType === 'ctrTitle' ? 'ctr' : 't');
          const pad = 10;
          const innerW = Math.max(20, box.w - pad * 2);

          interface RenderedPara {
            lines: string[];
            fontSize: number;
            lineH: number;
            bold: boolean;
            italic: boolean;
            color: string;
            align: string;
          }

          const renderedParas: RenderedPara[] = [];
          for (const p of paragraphs) {
            const pPr = findDirectChildrenByLocalName(p, 'pPr')[0];
            const align = pPr?.getAttribute('algn') || (phType === 'ctrTitle' || phType === 'subTitle' ? 'ctr' : 'l');
            const hasBullet = Boolean(pPr && (findFirstByLocalName(pPr, 'buChar') || findFirstByLocalName(pPr, 'buAutoNum')));

            const defRPr = pPr ? findDirectChildrenByLocalName(pPr, 'defRPr')[0] : null;
            let fontPt = defaultPt;
            let bold = defaultBold;
            let italic = false;
            let textColor = defaultTextColor;

            if (defRPr) {
              const defSz = Number(defRPr.getAttribute('sz'));
              if (Number.isFinite(defSz) && defSz > 0) fontPt = defSz / 100;
              if (defRPr.getAttribute('b') === '1') bold = true;
              if (defRPr.getAttribute('i') === '1') italic = true;
              const defSolid = findDirectChildrenByLocalName(defRPr, 'solidFill')[0];
              const resolvedDef = resolveColorNode(defSolid, themeColors, clrMap, null);
              if (resolvedDef) textColor = resolvedDef;
            }

            const runs = findDirectChildrenByLocalName(p, 'r');
            const fields = findDirectChildrenByLocalName(p, 'fld');
            const allTextNodes = [...runs, ...fields];

            let fullText = '';
            if (allTextNodes.length === 0) {
              fullText = (p.textContent || '').trim();
            } else {
              for (const r of allTextNodes) {
                const tNode = findFirstByLocalName(r, 't');
                const chunk = tNode?.textContent || '';
                fullText += chunk;

                const rPr = findDirectChildrenByLocalName(r, 'rPr')[0];
                if (rPr && chunk.trim()) {
                  const sz = Number(rPr.getAttribute('sz'));
                  if (Number.isFinite(sz) && sz > 0) fontPt = sz / 100;
                  if (rPr.getAttribute('b') === '1') bold = true;
                  else if (rPr.getAttribute('b') === '0') bold = false;
                  if (rPr.getAttribute('i') === '1') italic = true;
                  const solid = findDirectChildrenByLocalName(rPr, 'solidFill')[0];
                  const resolved = resolveColorNode(solid, themeColors, clrMap, null);
                  if (resolved) textColor = resolved;
                }
              }
            }

            const cleanText = fullText.trim();
            if (!cleanText) continue;

            const displayStr = hasBullet ? `• ${cleanText}` : cleanText;
            const pxSize = Math.max(11, Math.min(72, Math.round(fontPt * (canvasW / 960))));
            const lineH = Math.round(pxSize * 1.26);

            ctx.font = `${italic ? 'italic ' : ''}${bold ? '700' : '400'} ${pxSize}px "Plus Jakarta Sans", sans-serif`;
            const lines = wrapTextLines(ctx, displayStr, innerW);
            if (lines.length > 0) {
              renderedParas.push({ lines, fontSize: pxSize, lineH, bold, italic, color: textColor, align });
            }
          }

          if (renderedParas.length === 0) return;
          const totalH = renderedParas.reduce((acc, p) => acc + p.lines.length * p.lineH + 6, 0);
          let cursorY =
            anchor === 'ctr'
              ? box.y + Math.max(pad, (box.h - totalH) / 2)
              : anchor === 'b'
                ? box.y + Math.max(pad, box.h - totalH - pad)
                : box.y + pad;

          ctx.save();
          ctx.beginPath();
          ctx.rect(box.x, box.y, box.w, box.h);
          ctx.clip();
          ctx.textBaseline = 'top';

          for (const para of renderedParas) {
            ctx.font = `${para.italic ? 'italic ' : ''}${para.bold ? '700' : '400'} ${para.fontSize}px "Plus Jakarta Sans", sans-serif`;
            ctx.fillStyle = para.color;
            for (const line of para.lines) {
              let drawX = box.x + pad;
              if (para.align === 'ctr') {
                ctx.textAlign = 'center';
                drawX = box.x + box.w / 2;
              } else if (para.align === 'r') {
                ctx.textAlign = 'right';
                drawX = box.x + box.w - pad;
              } else {
                ctx.textAlign = 'left';
              }
              ctx.fillText(line, drawX, cursorY);
              cursorY += para.lineH;
            }
            cursorY += 6;
          }
          ctx.restore();
        };

        const renderLayerTree = async (
          layer: ParsedSlideLayer,
          skipPlaceholders: boolean,
        ): Promise<void> => {
          const spTree = findFirstByLocalName(layer.doc, 'spTree');
          if (!spTree) return;

          const renderElement = async (node: Element, parentTransform?: { tx: number; ty: number; sx: number; sy: number }): Promise<void> => {
            const name = node.localName;
            if (name === 'grpSp') {
              const grpSpPr = findDirectChildrenByLocalName(node, 'grpSpPr')[0];
              const xfrm = grpSpPr ? findFirstByLocalName(grpSpPr, 'xfrm') : null;
              let nextTransform = parentTransform;
              if (xfrm) {
                const off = findDirectChildrenByLocalName(xfrm, 'off')[0];
                const ext = findDirectChildrenByLocalName(xfrm, 'ext')[0];
                const chOff = findDirectChildrenByLocalName(xfrm, 'chOff')[0];
                const chExt = findDirectChildrenByLocalName(xfrm, 'chExt')[0];
                if (off && ext && chOff && chExt) {
                  const ox = emuToX(Number(off.getAttribute('x') || 0));
                  const oy = emuToY(Number(off.getAttribute('y') || 0));
                  const ow = emuToX(Number(ext.getAttribute('cx') || 1));
                  const oh = emuToY(Number(ext.getAttribute('cy') || 1));
                  const cx = emuToX(Number(chOff.getAttribute('x') || 0));
                  const cy = emuToY(Number(chOff.getAttribute('y') || 0));
                  const cw = emuToX(Number(chExt.getAttribute('cx') || 1));
                  const ch = emuToY(Number(chExt.getAttribute('cy') || 1));
                  if (cw > 0 && ch > 0) {
                    nextTransform = {
                      tx: ox - cx * (ow / cw),
                      ty: oy - cy * (oh / ch),
                      sx: ow / cw,
                      sy: oh / ch,
                    };
                  }
                }
              }
              for (const child of unwrapSpTreeChildren(node)) {
                await renderElement(child, nextTransform);
              }
              return;
            }

            const applyBoxTransform = (box: { x: number; y: number; w: number; h: number; rotDeg: number; flipH: boolean; flipV: boolean }) => {
              if (!parentTransform) return box;
              return {
                ...box,
                x: parentTransform.tx + box.x * parentTransform.sx,
                y: parentTransform.ty + box.y * parentTransform.sy,
                w: box.w * parentTransform.sx,
                h: box.h * parentTransform.sy,
              };
            };

            if (name === 'pic') {
              const rawBox = getXfrmBox(node);
              const blip = findFirstByLocalName(node, 'blip');
              const rId = getEmbedRelId(blip);
              const mediaPath = rId ? layer.rels.byId.get(rId) : null;
              if (rawBox && mediaPath) {
                const box = applyBoxTransform(rawBox);
                const img = await loadZipImageCached(zip, mediaPath, imageCache);
                if (img) {
                  ctx.save();
                  ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
                  if (box.rotDeg) ctx.rotate((box.rotDeg * Math.PI) / 180);
                  if (box.flipH || box.flipV) ctx.scale(box.flipH ? -1 : 1, box.flipV ? -1 : 1);
                  ctx.drawImage(img, -box.w / 2, -box.h / 2, box.w, box.h);
                  ctx.restore();
                }
              }
              return;
            }

            if (name === 'cxnSp') {
              const rawBox = getXfrmBox(node);
              if (!rawBox) return;
              const box = applyBoxTransform(rawBox);
              const spPr = findDirectChildrenByLocalName(node, 'spPr')[0];
              const ln = spPr ? findDirectChildrenByLocalName(spPr, 'ln')[0] : null;
              const styleEl = findDirectChildrenByLocalName(node, 'style')[0];
              const lnRef = styleEl ? findDirectChildrenByLocalName(styleEl, 'lnRef')[0] : null;
              const lnFill = ln ? findDirectChildrenByLocalName(ln, 'solidFill')[0] : null;
              const lnHex =
                resolveColorNode(lnFill, themeColors, clrMap, null) ||
                (lnRef ? resolveColorNode(lnRef, themeColors, clrMap, null) : null) ||
                themeColors[clrMap.tx1] ||
                '#64748B';
              const lnWidth = Math.max(1.5, Math.min(8, Number(ln?.getAttribute('w') || 12700) / 12700 * 1.5));

              ctx.save();
              ctx.strokeStyle = lnHex;
              ctx.lineWidth = lnWidth;
              ctx.beginPath();
              const x1 = box.flipH ? box.x + box.w : box.x;
              const y1 = box.flipV ? box.y + box.h : box.y;
              const x2 = box.flipH ? box.x : box.x + box.w;
              const y2 = box.flipV ? box.y : box.y + box.h;
              ctx.moveTo(x1, y1);
              ctx.lineTo(x2, y2);
              ctx.stroke();
              ctx.restore();
              return;
            }

            if (name === 'sp') {
              if (skipPlaceholders) {
                const nvSpPr = findDirectChildrenByLocalName(node, 'nvSpPr')[0];
                const ph = nvSpPr ? findFirstByLocalName(nvSpPr, 'ph') : null;
                if (ph) return;
              }

              const rawBox = getXfrmBox(node);
              if (!rawBox) return;
              const box = applyBoxTransform(rawBox);
              const spPr = findDirectChildrenByLocalName(node, 'spPr')[0];
              const styleEl = findDirectChildrenByLocalName(node, 'style')[0];
              const prstGeom = spPr ? findDirectChildrenByLocalName(spPr, 'prstGeom')[0] : null;
              const prst = prstGeom?.getAttribute('prst') || 'rect';

              let fillHex: string | null = null;

              ctx.save();
              if (box.rotDeg || box.flipH || box.flipV) {
                ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
                if (box.rotDeg) ctx.rotate((box.rotDeg * Math.PI) / 180);
                if (box.flipH || box.flipV) ctx.scale(box.flipH ? -1 : 1, box.flipV ? -1 : 1);
                ctx.translate(-(box.x + box.w / 2), -(box.y + box.h / 2));
              }

              if (spPr && box.w > 0 && box.h > 0) {
                const noFill = findDirectChildrenByLocalName(spPr, 'noFill')[0];
                const solidFill = findDirectChildrenByLocalName(spPr, 'solidFill')[0];
                const gradFill = findDirectChildrenByLocalName(spPr, 'gradFill')[0];
                const blipFill = findDirectChildrenByLocalName(spPr, 'blipFill')[0];

                if (!noFill) {
                  if (solidFill) {
                    fillHex = resolveColorNode(solidFill, themeColors, clrMap, null);
                    if (fillHex) {
                      traceShapePath(prst, box.x, box.y, box.w, box.h);
                      ctx.fillStyle = fillHex;
                      ctx.fill();
                    }
                  } else if (gradFill) {
                    const grad = buildCanvasGradient(ctx, gradFill, box, themeColors, clrMap);
                    if (grad) {
                      traceShapePath(prst, box.x, box.y, box.w, box.h);
                      ctx.fillStyle = grad;
                      ctx.fill();
                      const firstStop = findFirstByLocalName(gradFill, 'gs');
                      fillHex = resolveColorNode(firstStop, themeColors, clrMap, null);
                    }
                  } else if (blipFill) {
                    const blip = findFirstByLocalName(blipFill, 'blip');
                    const rId = getEmbedRelId(blip);
                    const mediaPath = rId ? layer.rels.byId.get(rId) : null;
                    if (mediaPath) {
                      const fillImg = await loadZipImageCached(zip, mediaPath, imageCache);
                      if (fillImg) {
                        ctx.save();
                        traceShapePath(prst, box.x, box.y, box.w, box.h);
                        ctx.clip();
                        ctx.drawImage(fillImg, box.x, box.y, box.w, box.h);
                        ctx.restore();
                      }
                    }
                  } else if (styleEl) {
                    const fillRef = findDirectChildrenByLocalName(styleEl, 'fillRef')[0];
                    const idxVal = Number(fillRef?.getAttribute('idx') || 0);
                    if (fillRef && idxVal > 0) {
                      fillHex = resolveColorNode(fillRef, themeColors, clrMap, null);
                      if (fillHex) {
                        traceShapePath(prst, box.x, box.y, box.w, box.h);
                        ctx.fillStyle = fillHex;
                        ctx.fill();
                      }
                    }
                  }
                }

                const ln = findDirectChildrenByLocalName(spPr, 'ln')[0];
                const lnNoFill = ln ? findDirectChildrenByLocalName(ln, 'noFill')[0] : null;
                if (ln && !lnNoFill) {
                  const lnFill = findDirectChildrenByLocalName(ln, 'solidFill')[0];
                  const lnHex = resolveColorNode(lnFill, themeColors, clrMap, null);
                  if (lnHex) {
                    traceShapePath(prst, box.x, box.y, box.w, box.h);
                    ctx.strokeStyle = lnHex;
                    ctx.lineWidth = Math.max(1.5, Math.min(8, Number(ln.getAttribute('w') || 12700) / 12700 * 1.5));
                    ctx.stroke();
                  }
                }
              }

              if (!skipPlaceholders) {
                drawShapeText(node, box, fillHex);
              }
              ctx.restore();
              return;
            }

            if (name === 'graphicFrame') {
              const rawBox = getXfrmBox(node);
              const tbl = findFirstByLocalName(node, 'tbl');
              if (!rawBox || !tbl) return;
              const box = applyBoxTransform(rawBox);
              const trNodes = findDirectChildrenByLocalName(tbl, 'tr');
              if (trNodes.length === 0) return;

              const rowH = box.h / trNodes.length;
              for (let rIdx = 0; rIdx < trNodes.length; rIdx++) {
                const tcNodes = findDirectChildrenByLocalName(trNodes[rIdx], 'tc');
                const colW = box.w / Math.max(1, tcNodes.length);
                for (let cIdx = 0; cIdx < tcNodes.length; cIdx++) {
                  const x = box.x + cIdx * colW;
                  const y = box.y + rIdx * rowH;
                  const tcPr = findDirectChildrenByLocalName(tcNodes[cIdx], 'tcPr')[0];
                  const tcFill = tcPr ? findDirectChildrenByLocalName(tcPr, 'solidFill')[0] : null;
                  const cellHex =
                    resolveColorNode(tcFill, themeColors, clrMap, null) ||
                    (rIdx === 0 ? '#E2E8F0' : '#FFFFFF');
                  ctx.fillStyle = cellHex;
                  ctx.fillRect(x, y, colW, rowH);
                  ctx.strokeStyle = '#94A3B8';
                  ctx.lineWidth = 1;
                  ctx.strokeRect(x, y, colW, rowH);
                  const cellText = (tcNodes[cIdx].textContent || '').replace(/\s+/g, ' ').trim();
                  if (cellText) {
                    ctx.save();
                    ctx.beginPath();
                    ctx.rect(x + 4, y + 4, colW - 8, rowH - 8);
                    ctx.clip();
                    ctx.fillStyle = isDarkHex(cellHex) ? '#F8FAFC' : '#0F172A';
                    ctx.font = `${rIdx === 0 ? '700' : '400'} 16px "Plus Jakarta Sans", sans-serif`;
                    ctx.textAlign = 'left';
                    ctx.textBaseline = 'top';
                    const lines = wrapTextLines(ctx, cellText, Math.max(20, colW - 16));
                    lines.forEach((line, lIdx) => {
                      ctx.fillText(line, x + 8, y + 8 + lIdx * 21);
                    });
                    ctx.restore();
                  }
                }
              }
            }
          };

          for (const child of unwrapSpTreeChildren(spTree)) {
            await renderElement(child);
          }
        };

        const slideShowMasterSp = slideLayer.doc.documentElement.getAttribute('showMasterSp') !== '0';
        const layoutShowMasterSp = layoutLayer?.doc.documentElement.getAttribute('showMasterSp') !== '0';

        if (masterLayer && slideShowMasterSp && layoutShowMasterSp) {
          await renderLayerTree(masterLayer, true);
        }
        if (layoutLayer && slideShowMasterSp) {
          await renderLayerTree(layoutLayer, true);
        }
        await renderLayerTree(slideLayer, false);

        pages.push(canvasToCompactDataUrl(canvas, outputQuality));
      } finally {
        releaseCanvas(canvas);
      }
      await yieldToMain();
    }

    return { title, fileType: 'pptx', aspectRatio, pages };
  } finally {
    imageCache.clear();
    layerCache.clear();
    themeCache.clear();
  }
}

export async function parseProjectDocumentFile(
  file: File,
  onProgress?: (status: string) => void,
): Promise<ParsedDocumentResult> {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error('Ukuran file terlalu besar (maksimal 25 MB).');
  }

  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  if (ext === 'ppt' || ext === 'doc') {
    throw new Error(
      `Format .${ext} versi lama belum didukung langsung di browser. Simpan file sebagai .${ext}x atau .pdf lalu unggah kembali.`,
    );
  }

  const buffer = await file.arrayBuffer();
  const cleanTitle = file.name.slice(0, 80) || 'Dokumen Rapat';

  if (ext === 'pdf' || file.type === 'application/pdf') {
    return parsePdfToPages(buffer, cleanTitle, onProgress);
  }
  if (
    ext === 'docx' ||
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return parseDocxToPages(buffer, cleanTitle, onProgress);
  }
  if (
    ext === 'pptx' ||
    file.type === 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ) {
    return parsePptxToPages(buffer, cleanTitle, onProgress);
  }

  throw new Error('Format file belum didukung. Gunakan file PDF (.pdf), Word (.docx), atau PowerPoint (.pptx).');
}
