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
  fileType: 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'html';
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
  if (/^[0-9A-Fa-f]{3}$/.test(clean)) {
    return `#${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`;
  }
  return fallback;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.trim();
  const rgbaMatch = clean.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (rgbaMatch) {
    return { r: Number(rgbaMatch[1]), g: Number(rgbaMatch[2]), b: Number(rgbaMatch[3]) };
  }
  const stripped = clean.replace('#', '');
  const n = parseInt(stripped, 16);
  if (!Number.isFinite(n)) return { r: 15, g: 23, b: 42 };
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h /= 6;
  }
  return { h, s, l };
}

function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  const hue = ((h % 1) + 1) % 1;
  const sat = Math.max(0, Math.min(1, s));
  const lum = Math.max(0, Math.min(1, l));
  if (sat === 0) {
    const v = lum * 255;
    return { r: v, g: v, b: v };
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = lum < 0.5 ? lum * (1 + sat) : lum + sat - lum * sat;
  const p = 2 * lum - q;
  return {
    r: hue2rgb(p, q, hue + 1 / 3) * 255,
    g: hue2rgb(p, q, hue) * 255,
    b: hue2rgb(p, q, hue - 1 / 3) * 255,
  };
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
  dkslate: '#1E293B',
  orange: '#F97316',
  purple: '#8B5CF6',
  navy: '#1E3A8A',
  teal: '#0D9488',
  gold: '#F59E0B',
  silver: '#CBD5E1',
  brown: '#78350F',
  pink: '#EC4899',
  violet: '#7C3AED',
  indigo: '#4F46E5',
  lime: '#84CC16',
  maroon: '#7F1D1D',
  olive: '#65A30D',
  aqua: '#06B6D4',
};

function findFirstByLocalName(parent: Element | Document | null | undefined, localName: string): Element | null {
  if (!parent) return null;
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

function findFirstDirectChild(parent: Element | null | undefined, localName: string): Element | null {
  if (!parent) return null;
  for (let i = 0; i < parent.children.length; i++) {
    if (parent.children[i].localName === localName) return parent.children[i];
  }
  return null;
}

function applyColorModifiers(baseHex: string, colorEl: Element): string {
  let { r, g, b } = hexToRgb(baseHex);
  let alpha = 1;
  const rgbaMatch = baseHex.match(/^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)$/i);
  if (rgbaMatch) alpha = Number(rgbaMatch[1]);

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
    } else if (name === 'lumMod' || name === 'lumOff' || name === 'satMod' || name === 'satOff' || name === 'hueMod' || name === 'hueOff') {
      const hsl = rgbToHsl(r, g, b);
      if (name === 'lumMod') hsl.l = Math.max(0, Math.min(1, hsl.l * frac));
      else if (name === 'lumOff') hsl.l = Math.max(0, Math.min(1, hsl.l + frac));
      else if (name === 'satMod') hsl.s = Math.max(0, Math.min(1, hsl.s * frac));
      else if (name === 'satOff') hsl.s = Math.max(0, Math.min(1, hsl.s + frac));
      else if (name === 'hueMod') hsl.h = hsl.h * frac;
      else if (name === 'hueOff') hsl.h = hsl.h + valNum / (60000 * 360);
      const next = hslToRgb(hsl.h, hsl.s, hsl.l);
      r = next.r;
      g = next.g;
      b = next.b;
    } else if (name === 'alpha') {
      alpha = frac;
    } else if (name === 'alphaMod') {
      alpha *= frac;
    } else if (name === 'alphaOff') {
      alpha += frac;
    } else if (name === 'inv') {
      r = 255 - r;
      g = 255 - g;
      b = 255 - b;
    } else if (name === 'gray') {
      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      r = gray;
      g = gray;
      b = gray;
    }
  }

  return rgbToHex(r, g, b, Math.max(0, Math.min(1, alpha)));
}

function resolveColorNode(
  node: Element | null,
  themeColors: Record<string, string>,
  clrMap: Record<string, string>,
  fallback: string | null = null,
  phClr: string | null = null,
): string | null {
  if (!node) return fallback;
  const srgb = findFirstDirectChild(node, 'srgbClr') || findFirstByLocalName(node, 'srgbClr');
  if (srgb) {
    const base = parseHexColor(srgb.getAttribute('val'), fallback ?? '#0F172A');
    return applyColorModifiers(base, srgb);
  }
  const scheme = findFirstDirectChild(node, 'schemeClr') || findFirstByLocalName(node, 'schemeClr');
  if (scheme) {
    const rawVal = scheme.getAttribute('val') || '';
    if (rawVal === 'phClr' && phClr) {
      return applyColorModifiers(phClr, scheme);
    }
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
    const base = themeColors[mapped] || themeColors[rawVal] || (rawVal === 'phClr' ? phClr : null);
    if (!base) return fallback;
    return applyColorModifiers(base, scheme);
  }
  const prst = findFirstDirectChild(node, 'prstClr') || findFirstByLocalName(node, 'prstClr');
  if (prst) {
    const val = (prst.getAttribute('val') || '').toLowerCase();
    const base = PRESET_COLOR_MAP[val];
    if (base) return applyColorModifiers(base, prst);
  }
  const sys = findFirstDirectChild(node, 'sysClr') || findFirstByLocalName(node, 'sysClr');
  if (sys) {
    const base = parseHexColor(sys.getAttribute('lastClr'), fallback ?? '#0F172A');
    return applyColorModifiers(base, sys);
  }
  const hslEl = findFirstDirectChild(node, 'hslClr') || findFirstByLocalName(node, 'hslClr');
  if (hslEl) {
    const h = Number(hslEl.getAttribute('hue') || 0) / (60000 * 360);
    const s = Number(hslEl.getAttribute('sat') || 0) / 100000;
    const l = Number(hslEl.getAttribute('lum') || 0) / 100000;
    const rgb = hslToRgb(h, s, l);
    return applyColorModifiers(rgbToHex(rgb.r, rgb.g, rgb.b), hslEl);
  }
  return fallback;
}

interface ParsedThemeData {
  colors: Record<string, string>;
  majorFont: string;
  minorFont: string;
  fillStyleLst: Element[];
  bgFillStyleLst: Element[];
  lnStyleLst: Element[];
  rels: ParsedRels;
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
        const mode = relNodes[i].getAttribute('TargetMode') || '';
        if (id && target && mode.toLowerCase() !== 'external') {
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
      const maxCacheEntries = isUltraLowRamDevice() ? 16 : 48;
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
    el.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'link') ||
    null
  );
}

function getRelIdAttr(el: Element | null, localAttr = 'id'): string | null {
  if (!el) return null;
  return (
    el.getAttribute(`r:${localAttr}`) ||
    el.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', localAttr) ||
    null
  );
}

function resolveFontFamily(rawTypeface: string | null | undefined, theme: ParsedThemeData): string {
  const clean = (rawTypeface || '').trim();
  if (!clean) return `"Plus Jakarta Sans", "Segoe UI", Arial, sans-serif`;
  if (clean === '+mj-lt' || clean === '+mj-ea' || clean === '+mj-cs') {
    return theme.majorFont
      ? `"${theme.majorFont}", "Plus Jakarta Sans", "Segoe UI", Arial, sans-serif`
      : `"Plus Jakarta Sans", "Segoe UI", Arial, sans-serif`;
  }
  if (clean === '+mn-lt' || clean === '+mn-ea' || clean === '+mn-cs') {
    return theme.minorFont
      ? `"${theme.minorFont}", "Plus Jakarta Sans", "Segoe UI", Arial, sans-serif`
      : `"Plus Jakarta Sans", "Segoe UI", Arial, sans-serif`;
  }
  const safe = clean.replace(/"/g, '');
  return `"${safe}", "Plus Jakarta Sans", "Segoe UI", Arial, sans-serif`;
}

function buildCanvasGradient(
  ctx: CanvasRenderingContext2D,
  gradEl: Element,
  box: { x: number; y: number; w: number; h: number },
  themeColors: Record<string, string>,
  clrMap: Record<string, string>,
  phClr: string | null = null,
): CanvasGradient | null {
  const gsLst = findFirstDirectChild(gradEl, 'gsLst') || findFirstByLocalName(gradEl, 'gsLst');
  if (!gsLst) return null;
  const stops = findDirectChildrenByLocalName(gsLst, 'gs');
  if (stops.length === 0) return null;

  const parsedStops = stops
    .map((gs) => {
      const pos = Math.max(0, Math.min(1, Number(gs.getAttribute('pos') || 0) / 100000));
      const color = resolveColorNode(gs, themeColors, clrMap, null, phClr);
      return color ? { pos, color } : null;
    })
    .filter((s): s is { pos: number; color: string } => Boolean(s))
    .sort((a, b) => a.pos - b.pos);

  if (parsedStops.length === 0) return null;

  const pathEl = findFirstDirectChild(gradEl, 'path');
  let gradient: CanvasGradient;
  if (pathEl) {
    const fillToRect = findFirstDirectChild(pathEl, 'fillToRect');
    const l = Number(fillToRect?.getAttribute('l') ?? 50000) / 100000;
    const t = Number(fillToRect?.getAttribute('t') ?? 50000) / 100000;
    const r = Number(fillToRect?.getAttribute('r') ?? 50000) / 100000;
    const b = Number(fillToRect?.getAttribute('b') ?? 50000) / 100000;
    const cx = box.x + box.w * ((l + (1 - r)) / 2);
    const cy = box.y + box.h * ((t + (1 - b)) / 2);
    const outerR = Math.max(
      1,
      Math.hypot(Math.max(cx - box.x, box.x + box.w - cx), Math.max(cy - box.y, box.y + box.h - cy)),
    );
    gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, outerR);
  } else {
    const lin = findFirstDirectChild(gradEl, 'lin');
    const angRaw = Number(lin?.getAttribute('ang') ?? 5400000); // default 90deg top->bottom
    const rad = ((Number.isFinite(angRaw) ? angRaw / 60000 : 90) * Math.PI) / 180;
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const halfSpan = (Math.abs(box.w * cos) + Math.abs(box.h * sin)) / 2;
    gradient = ctx.createLinearGradient(
      cx - cos * halfSpan,
      cy - sin * halfSpan,
      cx + cos * halfSpan,
      cy + sin * halfSpan,
    );
  }

  for (const s of parsedStops) {
    gradient.addColorStop(s.pos, s.color);
  }
  return gradient;
}

function buildPatternFill(
  ctx: CanvasRenderingContext2D,
  pattEl: Element,
  themeColors: Record<string, string>,
  clrMap: Record<string, string>,
  phClr: string | null = null,
): CanvasPattern | string | null {
  const prst = (pattEl.getAttribute('prst') || '').toLowerCase();
  const fgClr = resolveColorNode(findFirstDirectChild(pattEl, 'fgClr'), themeColors, clrMap, '#64748B', phClr) || '#64748B';
  const bgClr = resolveColorNode(findFirstDirectChild(pattEl, 'bgClr'), themeColors, clrMap, 'rgba(255,255,255,0)', phClr) || 'rgba(255,255,255,0)';
  if (typeof document === 'undefined') return fgClr;
  const pCanvas = document.createElement('canvas');
  pCanvas.width = 12;
  pCanvas.height = 12;
  const pCtx = pCanvas.getContext('2d');
  if (!pCtx) return fgClr;
  pCtx.fillStyle = bgClr;
  pCtx.fillRect(0, 0, 12, 12);
  pCtx.strokeStyle = fgClr;
  pCtx.fillStyle = fgClr;
  pCtx.lineWidth = 1.5;
  if (prst.includes('horz') || prst.includes('dashhorz')) {
    pCtx.beginPath();
    pCtx.moveTo(0, 6);
    pCtx.lineTo(12, 6);
    pCtx.stroke();
  } else if (prst.includes('vert') || prst.includes('dashvert')) {
    pCtx.beginPath();
    pCtx.moveTo(6, 0);
    pCtx.lineTo(6, 12);
    pCtx.stroke();
  } else if (prst.includes('grid') || prst.includes('cross')) {
    pCtx.beginPath();
    pCtx.moveTo(0, 6);
    pCtx.lineTo(12, 6);
    pCtx.moveTo(6, 0);
    pCtx.lineTo(6, 12);
    pCtx.stroke();
  } else if (prst.includes('pct') || prst.includes('dot') || prst.includes('conf')) {
    pCtx.fillRect(2, 2, 2.5, 2.5);
    pCtx.fillRect(8, 8, 2.5, 2.5);
  } else {
    pCtx.beginPath();
    pCtx.moveTo(-2, 10);
    pCtx.lineTo(10, -2);
    pCtx.moveTo(2, 14);
    pCtx.lineTo(14, 2);
    pCtx.stroke();
  }
  return ctx.createPattern(pCanvas, 'repeat') || fgClr;
}

function getDashPattern(prstDash: string | null | undefined, lineWidth: number): number[] {
  const w = Math.max(1.2, lineWidth);
  switch ((prstDash || '').toLowerCase()) {
    case 'dot':
    case 'sysdot':
      return [w, w * 1.8];
    case 'dash':
    case 'sysdash':
      return [w * 4, w * 2.5];
    case 'lgdash':
      return [w * 7, w * 3];
    case 'dashdot':
    case 'sysdashdot':
      return [w * 4, w * 2, w, w * 2];
    case 'lgdashdot':
      return [w * 7, w * 2.5, w, w * 2.5];
    case 'lgdashdotdot':
    case 'sysdashdotdot':
      return [w * 7, w * 2, w, w * 2, w, w * 2];
    default:
      return [];
  }
}

function drawConnectorMarker(
  ctx: CanvasRenderingContext2D,
  endEl: Element | null,
  tipX: number,
  tipY: number,
  dirX: number,
  dirY: number,
  lineWidth: number,
  strokeColor: string,
): void {
  if (!endEl) return;
  const type = (endEl.getAttribute('type') || 'none').toLowerCase();
  if (type === 'none') return;
  const lenAttr = (endEl.getAttribute('len') || 'med').toLowerCase();
  const wAttr = (endEl.getAttribute('w') || 'med').toLowerCase();
  const lenMul = lenAttr === 'lg' ? 5.2 : lenAttr === 'sm' ? 2.8 : 4;
  const wMul = wAttr === 'lg' ? 3.8 : wAttr === 'sm' ? 2 : 2.9;
  const len = Math.max(7, lineWidth * lenMul);
  const hw = Math.max(4, (lineWidth * wMul) / 2);
  const norm = Math.hypot(dirX, dirY) || 1;
  const ux = dirX / norm;
  const uy = dirY / norm;
  const px = -uy;
  const py = ux;

  ctx.save();
  ctx.fillStyle = strokeColor;
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = Math.max(1.2, lineWidth * 0.9);
  ctx.beginPath();
  if (type === 'oval') {
    ctx.ellipse(tipX - ux * (len * 0.45), tipY - uy * (len * 0.45), len * 0.45, hw * 0.85, Math.atan2(uy, ux), 0, Math.PI * 2);
    ctx.fill();
  } else if (type === 'diamond') {
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(tipX - ux * (len * 0.5) + px * hw, tipY - uy * (len * 0.5) + py * hw);
    ctx.lineTo(tipX - ux * len, tipY - uy * len);
    ctx.lineTo(tipX - ux * (len * 0.5) - px * hw, tipY - uy * (len * 0.5) - py * hw);
    ctx.closePath();
    ctx.fill();
  } else if (type === 'arrow') {
    ctx.moveTo(tipX - ux * len + px * hw, tipY - uy * len + py * hw);
    ctx.lineTo(tipX, tipY);
    ctx.lineTo(tipX - ux * len - px * hw, tipY - uy * len - py * hw);
    ctx.stroke();
  } else if (type === 'stealth') {
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(tipX - ux * len + px * hw, tipY - uy * len + py * hw);
    ctx.lineTo(tipX - ux * (len * 0.72), tipY - uy * (len * 0.72));
    ctx.lineTo(tipX - ux * len - px * hw, tipY - uy * len - py * hw);
    ctx.closePath();
    ctx.fill();
  } else {
    // triangle
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(tipX - ux * len + px * hw, tipY - uy * len + py * hw);
    ctx.lineTo(tipX - ux * len - px * hw, tipY - uy * len - py * hw);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function drawImageWithSrcRect(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  blipFill: Element | null,
): void {
  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  if (!natW || !natH || dw <= 0 || dh <= 0) return;

  const alphaModFix = blipFill ? findFirstByLocalName(blipFill, 'alphaModFix') : null;
  const amt = alphaModFix ? Number(alphaModFix.getAttribute('amt')) : NaN;
  const prevAlpha = ctx.globalAlpha;
  if (Number.isFinite(amt) && amt >= 0) {
    ctx.globalAlpha = prevAlpha * Math.max(0, Math.min(1, amt / 100000));
  }

  // PowerPoint 2013 image color effects: grayscale & brightness/contrast
  const prevFilter = ctx.filter;
  const filters: string[] = [];
  if (blipFill && findFirstByLocalName(blipFill, 'grayscl')) {
    filters.push('grayscale(100%)');
  }
  const lumEl = blipFill ? findFirstByLocalName(blipFill, 'lum') : null;
  if (lumEl) {
    const bright = Number(lumEl.getAttribute('bright') ?? 0) / 100000;
    const contrast = Number(lumEl.getAttribute('contrast') ?? 0) / 100000;
    if (Number.isFinite(bright) && Math.abs(bright) > 0.01) {
      filters.push(`brightness(${Math.max(0.1, Math.min(2.5, 1 + bright)).toFixed(2)})`);
    }
    if (Number.isFinite(contrast) && Math.abs(contrast) > 0.01) {
      filters.push(`contrast(${Math.max(0.1, Math.min(2.5, 1 + contrast)).toFixed(2)})`);
    }
  }
  const applyFilter = filters.length > 0 && 'filter' in ctx;
  if (applyFilter) ctx.filter = filters.join(' ');

  const restoreState = () => {
    ctx.globalAlpha = prevAlpha;
    if (applyFilter) ctx.filter = prevFilter;
  };

  const tile = blipFill ? findFirstDirectChild(blipFill, 'tile') : null;
  if (tile) {
    const sxTile = Number(tile.getAttribute('sx') ?? 100000) / 100000;
    const syTile = Number(tile.getAttribute('sy') ?? 100000) / 100000;
    const pat = ctx.createPattern(img, 'repeat');
    if (pat) {
      ctx.save();
      ctx.translate(dx, dy);
      if (sxTile > 0 && syTile > 0 && (Math.abs(sxTile - 1) > 0.01 || Math.abs(syTile - 1) > 0.01)) {
        const m = new DOMMatrix().scale(sxTile, syTile);
        pat.setTransform(m);
      }
      ctx.fillStyle = pat;
      ctx.fillRect(0, 0, dw, dh);
      ctx.restore();
      restoreState();
      return;
    }
  }

  const srcRect = blipFill ? findFirstDirectChild(blipFill, 'srcRect') : null;
  if (srcRect) {
    const l = Number(srcRect.getAttribute('l') ?? 0) / 100000;
    const t = Number(srcRect.getAttribute('t') ?? 0) / 100000;
    const r = Number(srcRect.getAttribute('r') ?? 0) / 100000;
    const b = Number(srcRect.getAttribute('b') ?? 0) / 100000;
    if (Math.abs(l) > 0.001 || Math.abs(t) > 0.001 || Math.abs(r) > 0.001 || Math.abs(b) > 0.001) {
      const srcWFrac = 1 - l - r;
      const srcHFrac = 1 - t - b;
      if (srcWFrac > 0.01 && srcHFrac > 0.01) {
        const visL = Math.max(0, l);
        const visT = Math.max(0, t);
        const visR = Math.max(0, r);
        const visB = Math.max(0, b);
        const sx = visL * natW;
        const sy = visT * natH;
        const sw = Math.max(1, (1 - visL - visR) * natW);
        const sh = Math.max(1, (1 - visT - visB) * natH);
        const destX = dx + ((visL - l) / srcWFrac) * dw;
        const destY = dy + ((visT - t) / srcHFrac) * dh;
        const destW = ((1 - visL - visR) / srcWFrac) * dw;
        const destH = ((1 - visT - visB) / srcHFrac) * dh;
        ctx.drawImage(img, sx, sy, sw, sh, destX, destY, destW, destH);
        restoreState();
        return;
      }
    }
  }

  ctx.drawImage(img, dx, dy, dw, dh);
  restoreState();
}

function getAdjustValues(geomEl: Element | null): Record<string, number> {
  const out: Record<string, number> = {};
  if (!geomEl) return out;
  const avLst = findFirstDirectChild(geomEl, 'avLst');
  if (!avLst) return out;
  for (const gd of findDirectChildrenByLocalName(avLst, 'gd')) {
    const name = gd.getAttribute('name');
    const fmla = gd.getAttribute('fmla') || '';
    const m = fmla.match(/val\s+(-?[\d.]+)/i);
    if (name && m) {
      const v = Number(m[1]);
      if (Number.isFinite(v)) out[name] = v;
    }
  }
  return out;
}

function traceCustomGeomPath(
  ctx: CanvasRenderingContext2D,
  custGeom: Element,
  x: number,
  y: number,
  w: number,
  h: number,
  emuW?: number,
  emuH?: number,
): boolean {
  const pathLst = findFirstDirectChild(custGeom, 'pathLst');
  if (!pathLst) return false;
  const paths = findDirectChildrenByLocalName(pathLst, 'path');
  if (paths.length === 0) return false;

  // Evaluate simple gdLst values if needed
  const vars: Record<string, number> = {
    w: emuW || w,
    h: emuH || h,
    l: 0,
    t: 0,
    r: emuW || w,
    b: emuH || h,
    hc: (emuW || w) / 2,
    vc: (emuH || h) / 2,
    wd2: (emuW || w) / 2,
    hd2: (emuH || h) / 2,
    ss: Math.min(emuW || w, emuH || h),
    ls: Math.max(emuW || w, emuH || h),
  };
  const evalCoord = (raw: string | null, axisLen: number, pathLen: number): number => {
    if (!raw) return 0;
    const n = Number(raw);
    if (Number.isFinite(n)) return (n / Math.max(1, pathLen)) * axisLen;
    if (raw in vars) return (vars[raw] / Math.max(1, pathLen)) * axisLen;
    return 0;
  };

  ctx.beginPath();
  let drewSomething = false;
  for (const path of paths) {
    const pwAttr = Number(path.getAttribute('w'));
    const phAttr = Number(path.getAttribute('h'));
    const pw = Number.isFinite(pwAttr) && pwAttr > 0 ? pwAttr : emuW || w || 1;
    const ph = Number.isFinite(phAttr) && phAttr > 0 ? phAttr : emuH || h || 1;
    let curX = x;
    let curY = y;

    for (const cmd of Array.from(path.children)) {
      const tag = cmd.localName;
      if (tag === 'moveTo') {
        const pt = findFirstDirectChild(cmd, 'pt');
        if (!pt) continue;
        curX = x + evalCoord(pt.getAttribute('x'), w, pw);
        curY = y + evalCoord(pt.getAttribute('y'), h, ph);
        ctx.moveTo(curX, curY);
        drewSomething = true;
      } else if (tag === 'lnTo') {
        const pt = findFirstDirectChild(cmd, 'pt');
        if (!pt) continue;
        curX = x + evalCoord(pt.getAttribute('x'), w, pw);
        curY = y + evalCoord(pt.getAttribute('y'), h, ph);
        ctx.lineTo(curX, curY);
        drewSomething = true;
      } else if (tag === 'cubicBezTo') {
        const pts = findDirectChildrenByLocalName(cmd, 'pt');
        if (pts.length >= 3) {
          const x1 = x + evalCoord(pts[0].getAttribute('x'), w, pw);
          const y1 = y + evalCoord(pts[0].getAttribute('y'), h, ph);
          const x2 = x + evalCoord(pts[1].getAttribute('x'), w, pw);
          const y2 = y + evalCoord(pts[1].getAttribute('y'), h, ph);
          const x3 = x + evalCoord(pts[2].getAttribute('x'), w, pw);
          const y3 = y + evalCoord(pts[2].getAttribute('y'), h, ph);
          ctx.bezierCurveTo(x1, y1, x2, y2, x3, y3);
          curX = x3;
          curY = y3;
          drewSomething = true;
        }
      } else if (tag === 'quadBezTo') {
        const pts = findDirectChildrenByLocalName(cmd, 'pt');
        if (pts.length >= 2) {
          const x1 = x + evalCoord(pts[0].getAttribute('x'), w, pw);
          const y1 = y + evalCoord(pts[0].getAttribute('y'), h, ph);
          const x2 = x + evalCoord(pts[1].getAttribute('x'), w, pw);
          const y2 = y + evalCoord(pts[1].getAttribute('y'), h, ph);
          ctx.quadraticCurveTo(x1, y1, x2, y2);
          curX = x2;
          curY = y2;
          drewSomething = true;
        }
      } else if (tag === 'arcTo') {
        const rx = Math.max(0.5, evalCoord(cmd.getAttribute('wR'), w, pw));
        const ry = Math.max(0.5, evalCoord(cmd.getAttribute('hR'), h, ph));
        const stAng = ((Number(cmd.getAttribute('stAng') || 0) / 60000) * Math.PI) / 180;
        const swAng = ((Number(cmd.getAttribute('swAng') || 0) / 60000) * Math.PI) / 180;
        const cx = curX - rx * Math.cos(stAng);
        const cy = curY - ry * Math.sin(stAng);
        ctx.ellipse(cx, cy, rx, ry, 0, stAng, stAng + swAng, swAng < 0);
        curX = cx + rx * Math.cos(stAng + swAng);
        curY = cy + ry * Math.sin(stAng + swAng);
        drewSomething = true;
      } else if (tag === 'close') {
        ctx.closePath();
      }
    }
  }
  return drewSomething;
}

function tracePresetShapePath(
  ctx: CanvasRenderingContext2D,
  prst: string,
  x: number,
  y: number,
  w: number,
  h: number,
  adj: Record<string, number>,
): { evenOdd?: boolean; isOpenLine?: boolean } {
  ctx.beginPath();
  const ss = Math.min(w, h);
  const cx = x + w / 2;
  const cy = y + h / 2;
  const drawPolygon = (pts: Array<[number, number]>) => {
    if (pts.length === 0) return;
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
  };
  const drawRegularPoly = (sides: number, rotOffset = -Math.PI / 2) => {
    const pts: Array<[number, number]> = [];
    for (let i = 0; i < sides; i++) {
      const a = rotOffset + (i * Math.PI * 2) / sides;
      pts.push([cx + Math.cos(a) * (w / 2), cy + Math.sin(a) * (h / 2)]);
    }
    drawPolygon(pts);
  };
  const drawStar = (points: number, defaultRatio = 0.382) => {
    const adjVal = adj.adj !== undefined ? Math.max(0.05, Math.min(0.95, adj.adj / 100000)) : defaultRatio;
    const pts: Array<[number, number]> = [];
    for (let i = 0; i < points * 2; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / points;
      const mul = i % 2 === 0 ? 1 : adjVal;
      pts.push([cx + Math.cos(a) * (w / 2) * mul, cy + Math.sin(a) * (h / 2) * mul]);
    }
    drawPolygon(pts);
  };

  switch (prst) {
    case 'ellipse':
    case 'oval':
    case 'flowChartConnector':
      ctx.ellipse(cx, cy, Math.max(0.5, w / 2), Math.max(0.5, h / 2), 0, 0, Math.PI * 2);
      return {};
    case 'roundRect': {
      const frac = adj.adj !== undefined ? adj.adj / 100000 : 0.16667;
      const r = Math.max(0, Math.min(ss * 0.5, ss * frac));
      drawRoundedRectPath(ctx, x, y, w, h, r);
      return {};
    }
    case 'round1Rect': {
      const r = Math.max(0, Math.min(ss * 0.5, ss * ((adj.adj ?? 16667) / 100000)));
      ctx.moveTo(x, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h);
      ctx.lineTo(x, y + h);
      ctx.closePath();
      return {};
    }
    case 'round2SameRect': {
      const r1 = Math.max(0, Math.min(ss * 0.5, ss * ((adj.adj1 ?? 16667) / 100000)));
      const r2 = Math.max(0, Math.min(ss * 0.5, ss * ((adj.adj2 ?? 0) / 100000)));
      ctx.moveTo(x + r1, y);
      ctx.lineTo(x + w - r1, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r1);
      ctx.lineTo(x + w, y + h - r2);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r2, y + h);
      ctx.lineTo(x + r2, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r2);
      ctx.lineTo(x, y + r1);
      ctx.quadraticCurveTo(x, y, x + r1, y);
      ctx.closePath();
      return {};
    }
    case 'round2DiagRect': {
      const r1 = Math.max(0, Math.min(ss * 0.5, ss * ((adj.adj1 ?? 16667) / 100000)));
      const r2 = Math.max(0, Math.min(ss * 0.5, ss * ((adj.adj2 ?? 0) / 100000)));
      ctx.moveTo(x + r1, y);
      ctx.lineTo(x + w - r2, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r2);
      ctx.lineTo(x + w, y + h - r1);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r1, y + h);
      ctx.lineTo(x + r2, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r2);
      ctx.lineTo(x, y + r1);
      ctx.quadraticCurveTo(x, y, x + r1, y);
      ctx.closePath();
      return {};
    }
    case 'snip1Rect': {
      const s = Math.max(0, Math.min(ss * 0.5, ss * ((adj.adj ?? 16667) / 100000)));
      drawPolygon([[x, y], [x + w - s, y], [x + w, y + s], [x + w, y + h], [x, y + h]]);
      return {};
    }
    case 'snip2SameRect': {
      const s1 = Math.max(0, Math.min(ss * 0.5, ss * ((adj.adj1 ?? 16667) / 100000)));
      const s2 = Math.max(0, Math.min(ss * 0.5, ss * ((adj.adj2 ?? 0) / 100000)));
      drawPolygon([
        [x + s1, y], [x + w - s1, y], [x + w, y + s1],
        [x + w, y + h - s2], [x + w - s2, y + h], [x + s2, y + h],
        [x, y + h - s2], [x, y + s1],
      ]);
      return {};
    }
    case 'snip2DiagRect': {
      const s1 = Math.max(0, Math.min(ss * 0.5, ss * ((adj.adj1 ?? 0) / 100000)));
      const s2 = Math.max(0, Math.min(ss * 0.5, ss * ((adj.adj2 ?? 16667) / 100000)));
      drawPolygon([
        [x + s1, y], [x + w - s2, y], [x + w, y + s2],
        [x + w, y + h - s1], [x + w - s1, y + h], [x + s2, y + h],
        [x, y + h - s2], [x, y + s1],
      ]);
      return {};
    }
    case 'snipRoundRect': {
      const r = Math.max(0, Math.min(ss * 0.5, ss * ((adj.adj1 ?? 16667) / 100000)));
      const s = Math.max(0, Math.min(ss * 0.5, ss * ((adj.adj2 ?? 16667) / 100000)));
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - s, y);
      ctx.lineTo(x + w, y + s);
      ctx.lineTo(x + w, y + h);
      ctx.lineTo(x, y + h);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
      return {};
    }
    case 'triangle':
    case 'isoscelesTriangle': {
      const apex = x + w * Math.max(0, Math.min(1, (adj.adj ?? 50000) / 100000));
      drawPolygon([[apex, y], [x + w, y + h], [x, y + h]]);
      return {};
    }
    case 'rtTriangle':
      drawPolygon([[x, y], [x + w, y + h], [x, y + h]]);
      return {};
    case 'diamond':
    case 'flowChartDecision':
      drawPolygon([[cx, y], [x + w, cy], [cx, y + h], [x, cy]]);
      return {};
    case 'parallelogram': {
      const d = Math.min(w * 0.5, ss * ((adj.adj ?? 25000) / 100000));
      drawPolygon([[x + d, y], [x + w, y], [x + w - d, y + h], [x, y + h]]);
      return {};
    }
    case 'trapezoid': {
      const d = Math.min(w * 0.45, ss * ((adj.adj ?? 25000) / 100000));
      drawPolygon([[x + d, y], [x + w - d, y], [x + w, y + h], [x, y + h]]);
      return {};
    }
    case 'pentagon':
      drawRegularPoly(5);
      return {};
    case 'homePlate': {
      const head = Math.min(w * 0.6, ss * ((adj.adj ?? 50000) / 100000));
      drawPolygon([[x, y], [x + w - head, y], [x + w, cy], [x + w - head, y + h], [x, y + h]]);
      return {};
    }
    case 'chevron': {
      const head = Math.min(w * 0.5, ss * ((adj.adj ?? 50000) / 100000));
      drawPolygon([[x, y], [x + w - head, y], [x + w, cy], [x + w - head, y + h], [x, y + h], [x + head, cy]]);
      return {};
    }
    case 'hexagon':
    case 'flowChartPreparation': {
      const d = Math.min(w * 0.45, ss * ((adj.adj ?? 25000) / 100000));
      drawPolygon([[x + d, y], [x + w - d, y], [x + w, cy], [x + w - d, y + h], [x + d, y + h], [x, cy]]);
      return {};
    }
    case 'heptagon':
      drawRegularPoly(7);
      return {};
    case 'octagon': {
      const d = ss * ((adj.adj ?? 29289) / 100000);
      drawPolygon([
        [x + d, y], [x + w - d, y], [x + w, y + d], [x + w, y + h - d],
        [x + w - d, y + h], [x + d, y + h], [x, y + h - d], [x, y + d],
      ]);
      return {};
    }
    case 'decagon':
      drawRegularPoly(10);
      return {};
    case 'dodecagon':
      drawRegularPoly(12);
      return {};
    case 'rightArrow': {
      const shaft = h * Math.max(0.1, Math.min(0.95, (adj.adj1 ?? 50000) / 100000));
      const head = Math.min(w * 0.85, ss * ((adj.adj2 ?? 50000) / 100000));
      const headX = x + w - head;
      drawPolygon([
        [x, cy - shaft / 2], [headX, cy - shaft / 2], [headX, y],
        [x + w, cy], [headX, y + h], [headX, cy + shaft / 2], [x, cy + shaft / 2],
      ]);
      return {};
    }
    case 'leftArrow': {
      const shaft = h * Math.max(0.1, Math.min(0.95, (adj.adj1 ?? 50000) / 100000));
      const head = Math.min(w * 0.85, ss * ((adj.adj2 ?? 50000) / 100000));
      const headX = x + head;
      drawPolygon([
        [x, cy], [headX, y], [headX, cy - shaft / 2],
        [x + w, cy - shaft / 2], [x + w, cy + shaft / 2], [headX, cy + shaft / 2], [headX, y + h],
      ]);
      return {};
    }
    case 'upArrow': {
      const shaft = w * Math.max(0.1, Math.min(0.95, (adj.adj1 ?? 50000) / 100000));
      const head = Math.min(h * 0.85, ss * ((adj.adj2 ?? 50000) / 100000));
      const headY = y + head;
      drawPolygon([
        [cx, y], [x + w, headY], [cx + shaft / 2, headY],
        [cx + shaft / 2, y + h], [cx - shaft / 2, y + h], [cx - shaft / 2, headY], [x, headY],
      ]);
      return {};
    }
    case 'downArrow': {
      const shaft = w * Math.max(0.1, Math.min(0.95, (adj.adj1 ?? 50000) / 100000));
      const head = Math.min(h * 0.85, ss * ((adj.adj2 ?? 50000) / 100000));
      const headY = y + h - head;
      drawPolygon([
        [cx - shaft / 2, y], [cx + shaft / 2, y], [cx + shaft / 2, headY],
        [x + w, headY], [cx, y + h], [x, headY], [cx - shaft / 2, headY],
      ]);
      return {};
    }
    case 'leftRightArrow': {
      const shaft = h * Math.max(0.1, Math.min(0.95, (adj.adj1 ?? 50000) / 100000));
      const head = Math.min(w * 0.45, ss * ((adj.adj2 ?? 50000) / 100000));
      drawPolygon([
        [x, cy], [x + head, y], [x + head, cy - shaft / 2],
        [x + w - head, cy - shaft / 2], [x + w - head, y], [x + w, cy],
        [x + w - head, y + h], [x + w - head, cy + shaft / 2],
        [x + head, cy + shaft / 2], [x + head, y + h],
      ]);
      return {};
    }
    case 'upDownArrow': {
      const shaft = w * Math.max(0.1, Math.min(0.95, (adj.adj1 ?? 50000) / 100000));
      const head = Math.min(h * 0.45, ss * ((adj.adj2 ?? 50000) / 100000));
      drawPolygon([
        [cx, y], [x + w, y + head], [cx + shaft / 2, y + head],
        [cx + shaft / 2, y + h - head], [x + w, y + h - head], [cx, y + h],
        [x, y + h - head], [cx - shaft / 2, y + h - head],
        [cx - shaft / 2, y + head], [x, y + head],
      ]);
      return {};
    }
    case 'notchedRightArrow': {
      const shaft = h * Math.max(0.1, Math.min(0.95, (adj.adj1 ?? 50000) / 100000));
      const head = Math.min(w * 0.85, ss * ((adj.adj2 ?? 50000) / 100000));
      const headX = x + w - head;
      drawPolygon([
        [x, cy - shaft / 2], [headX, cy - shaft / 2], [headX, y],
        [x + w, cy], [headX, y + h], [headX, cy + shaft / 2],
        [x, cy + shaft / 2], [x + head * 0.35, cy],
      ]);
      return {};
    }
    case 'plus':
    case 'mathPlus': {
      const t = ss * Math.max(0.08, Math.min(0.45, (adj.adj ?? 25000) / 100000));
      drawPolygon([
        [cx - t, y], [cx + t, y], [cx + t, cy - t],
        [x + w, cy - t], [x + w, cy + t], [cx + t, cy + t],
        [cx + t, y + h], [cx - t, y + h], [cx - t, cy + t],
        [x, cy + t], [x, cy - t], [cx - t, cy - t],
      ]);
      return {};
    }
    case 'mathMinus':
      ctx.rect(x, cy - h * 0.14, w, h * 0.28);
      return {};
    case 'star4':
      drawStar(4, 0.18);
      return {};
    case 'star5':
      drawStar(5, 0.382);
      return {};
    case 'star6':
      drawStar(6, 0.5);
      return {};
    case 'star7':
      drawStar(7, 0.52);
      return {};
    case 'star8':
      drawStar(8, 0.55);
      return {};
    case 'star10':
      drawStar(10, 0.6);
      return {};
    case 'star12':
      drawStar(12, 0.65);
      return {};
    case 'donut': {
      const innerFrac = Math.max(0.05, Math.min(0.95, 1 - 2 * ((adj.adj ?? 25000) / 100000)));
      ctx.ellipse(cx, cy, Math.max(0.5, w / 2), Math.max(0.5, h / 2), 0, 0, Math.PI * 2);
      ctx.moveTo(cx + (w / 2) * innerFrac, cy);
      ctx.ellipse(cx, cy, Math.max(0.5, (w / 2) * innerFrac), Math.max(0.5, (h / 2) * innerFrac), 0, 0, Math.PI * 2, true);
      return { evenOdd: true };
    }
    case 'frame': {
      const t = Math.max(2, ss * ((adj.adj1 ?? 12500) / 100000));
      ctx.rect(x, y, w, h);
      if (w > t * 2 && h > t * 2) {
        ctx.rect(x + t, y + t, w - t * 2, h - t * 2);
      }
      return { evenOdd: true };
    }
    case 'halfFrame': {
      const t1 = Math.max(2, h * ((adj.adj1 ?? 20000) / 100000));
      const t2 = Math.max(2, w * ((adj.adj2 ?? 20000) / 100000));
      drawPolygon([[x, y], [x + w, y], [x + w - t2, y + t1], [x + t2, y + t1], [x + t2, y + h - t1], [x, y + h]]);
      return {};
    }
    case 'corner': {
      const t1 = Math.max(2, h * ((adj.adj1 ?? 20000) / 100000));
      const t2 = Math.max(2, w * ((adj.adj2 ?? 20000) / 100000));
      drawPolygon([[x, y], [x + t2, y], [x + t2, y + h - t1], [x + w, y + h - t1], [x + w, y + h], [x, y + h]]);
      return {};
    }
    case 'foldedCorner': {
      const f = Math.max(4, ss * ((adj.adj ?? 16667) / 100000));
      drawPolygon([[x, y], [x + w, y], [x + w, y + h - f], [x + w - f, y + h], [x, y + h]]);
      return {};
    }
    case 'teardrop': {
      const rx = w / 2;
      const ry = h / 2;
      ctx.moveTo(cx, y);
      ctx.lineTo(x + w, y);
      ctx.lineTo(x + w, cy);
      ctx.bezierCurveTo(x + w, y + h * 0.78, x + w * 0.78, y + h, cx, y + h);
      ctx.bezierCurveTo(x + w * 0.22, y + h, x, y + h * 0.78, x, cy);
      ctx.bezierCurveTo(x, y + ry * 0.45, x + rx * 0.45, y, cx, y);
      ctx.closePath();
      return {};
    }
    case 'heart': {
      ctx.moveTo(cx, y + h);
      ctx.bezierCurveTo(x + w * 0.08, y + h * 0.68, x, y + h * 0.42, x, y + h * 0.27);
      ctx.bezierCurveTo(x, y + h * 0.08, x + w * 0.16, y, x + w * 0.28, y);
      ctx.bezierCurveTo(x + w * 0.4, y, x + w * 0.47, y + h * 0.08, cx, y + h * 0.2);
      ctx.bezierCurveTo(x + w * 0.53, y + h * 0.08, x + w * 0.6, y, x + w * 0.72, y);
      ctx.bezierCurveTo(x + w * 0.84, y, x + w, y + h * 0.08, x + w, y + h * 0.27);
      ctx.bezierCurveTo(x + w, y + h * 0.42, x + w * 0.92, y + h * 0.68, cx, y + h);
      ctx.closePath();
      return {};
    }
    case 'cloud': {
      ctx.moveTo(x + w * 0.24, y + h * 0.82);
      ctx.bezierCurveTo(x + w * 0.04, y + h * 0.82, x, y + h * 0.56, x + w * 0.14, y + h * 0.46);
      ctx.bezierCurveTo(x + w * 0.12, y + h * 0.22, x + w * 0.32, y + h * 0.08, x + w * 0.48, y + h * 0.18);
      ctx.bezierCurveTo(x + w * 0.6, y + h * 0.02, x + w * 0.84, y + h * 0.12, x + w * 0.84, y + h * 0.34);
      ctx.bezierCurveTo(x + w, y + h * 0.38, x + w, y + h * 0.72, x + w * 0.82, y + h * 0.8);
      ctx.bezierCurveTo(x + w * 0.72, y + h * 0.92, x + w * 0.42, y + h * 0.94, x + w * 0.24, y + h * 0.82);
      ctx.closePath();
      return {};
    }
    case 'pie': {
      const a1 = ((adj.adj1 ?? 0) / 60000) * (Math.PI / 180);
      const a2 = ((adj.adj2 ?? 16200000) / 60000) * (Math.PI / 180);
      ctx.moveTo(cx, cy);
      ctx.ellipse(cx, cy, Math.max(0.5, w / 2), Math.max(0.5, h / 2), 0, a1, a2);
      ctx.closePath();
      return {};
    }
    case 'arc': {
      const a1 = ((adj.adj1 ?? 16200000) / 60000) * (Math.PI / 180);
      const a2 = ((adj.adj2 ?? 0) / 60000) * (Math.PI / 180);
      ctx.ellipse(cx, cy, Math.max(0.5, w / 2), Math.max(0.5, h / 2), 0, a1, a2);
      return { isOpenLine: true };
    }
    case 'chord': {
      const a1 = ((adj.adj1 ?? 2700000) / 60000) * (Math.PI / 180);
      const a2 = ((adj.adj2 ?? 16200000) / 60000) * (Math.PI / 180);
      ctx.ellipse(cx, cy, Math.max(0.5, w / 2), Math.max(0.5, h / 2), 0, a1, a2);
      ctx.closePath();
      return {};
    }
    case 'wedgeRectCallout':
    case 'wedgeRoundRectCallout': {
      const r = prst === 'wedgeRoundRectCallout' ? Math.min(ss * 0.16, 18) : 0;
      const bodyH = h * 0.8;
      if (r > 0) drawRoundedRectPath(ctx, x, y, w, bodyH, r);
      else ctx.rect(x, y, w, bodyH);
      return {};
    }
    case 'line':
    case 'straightConnector1': {
      ctx.moveTo(x, y);
      ctx.lineTo(x + w, y + h);
      return { isOpenLine: true };
    }
    case 'bentConnector2': {
      ctx.moveTo(x, y);
      ctx.lineTo(x + w, y);
      ctx.lineTo(x + w, y + h);
      return { isOpenLine: true };
    }
    case 'bentConnector3': {
      const midX = x + w * ((adj.adj1 ?? 50000) / 100000);
      ctx.moveTo(x, y);
      ctx.lineTo(midX, y);
      ctx.lineTo(midX, y + h);
      ctx.lineTo(x + w, y + h);
      return { isOpenLine: true };
    }
    case 'curvedConnector2': {
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + h);
      return { isOpenLine: true };
    }
    case 'curvedConnector3': {
      const midX = x + w * 0.5;
      ctx.moveTo(x, y);
      ctx.bezierCurveTo(midX, y, midX, y + h, x + w, y + h);
      return { isOpenLine: true };
    }
    case 'leftBracket': {
      const br = Math.min(w, h * 0.12);
      ctx.moveTo(x + w, y);
      ctx.quadraticCurveTo(x, y, x, y + br);
      ctx.lineTo(x, y + h - br);
      ctx.quadraticCurveTo(x, y + h, x + w, y + h);
      return { isOpenLine: true };
    }
    case 'rightBracket': {
      const br = Math.min(w, h * 0.12);
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + br);
      ctx.lineTo(x + w, y + h - br);
      ctx.quadraticCurveTo(x + w, y + h, x, y + h);
      return { isOpenLine: true };
    }
    case 'rect':
    default:
      ctx.rect(x, y, w, h);
      return {};
  }
}

function unwrapSpTreeChildren(container: Element): Element[] {
  const renderableTags = new Set(['sp', 'pic', 'grpSp', 'cxnSp', 'graphicFrame', 'AlternateContent']);
  const result: Element[] = [];
  for (const child of Array.from(container.children)) {
    if (child.localName === 'AlternateContent') {
      const choice = findDirectChildrenByLocalName(child, 'Choice')[0];
      const fallback = findDirectChildrenByLocalName(child, 'Fallback')[0];
      const choiceHasRenderable =
        choice && Array.from(choice.children).some((el) => renderableTags.has(el.localName));
      const picked = choiceHasRenderable ? choice : fallback || choice;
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

interface PlaceholderInfo {
  node: Element;
  type: string;
  idx: string;
}

interface GroupTransform {
  // Affine 2D transform maps local (x, y) -> (a*x + c*y + e, b*x + d*y + f)
  tx: number;
  ty: number;
  sx: number;
  sy: number;
  rotDeg: number;
  flipH: boolean;
  flipV: boolean;
}

interface TextRunStyle {
  fontPt: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: string;
  fontFamily: string;
  highlight?: string | null;
  baseline?: number; // pct * 1000 (e.g. 30000 = superscript)
}

interface StyledTextSegment {
  text: string;
  style: TextRunStyle;
  isBreak?: boolean;
}

function parseAutoNumLabel(type: string, index: number): string {
  const t = (type || '').toLowerCase();
  const n = index + 1;
  if (t.includes('alphalc')) return `${String.fromCharCode(97 + (index % 26))}. `;
  if (t.includes('alphauc')) return `${String.fromCharCode(65 + (index % 26))}. `;
  if (t.includes('romanlc') || t.includes('romanuc')) {
    const map: Array<[number, string]> = [[10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
    let rem = n;
    let str = '';
    for (const [v, s] of map) {
      while (rem >= v) { str += s; rem -= v; }
    }
    return `${t.includes('lc') ? str.toLowerCase() : str}. `;
  }
  if (t.includes('parenr')) return `${n}) `;
  if (t.includes('paren')) return `(${n}) `;
  return `${n}. `;
}

function getDirectPlaceholderInfo(node: Element): { type: string; idx: string } | null {
  const nv =
    findFirstDirectChild(node, 'nvSpPr') ||
    findFirstDirectChild(node, 'nvPicPr') ||
    findFirstDirectChild(node, 'nvGraphicFramePr');
  if (!nv) return null;
  const nvPr = findFirstDirectChild(nv, 'nvPr');
  const ph = findFirstDirectChild(nvPr, 'ph');
  if (!ph) return null;
  return {
    type: ph.getAttribute('type') || '',
    idx: ph.getAttribute('idx') || '',
  };
}

function isShapeHidden(node: Element): boolean {
  const nv =
    findFirstDirectChild(node, 'nvSpPr') ||
    findFirstDirectChild(node, 'nvPicPr') ||
    findFirstDirectChild(node, 'nvGrpSpPr') ||
    findFirstDirectChild(node, 'nvCxnSpPr') ||
    findFirstDirectChild(node, 'nvGraphicFramePr');
  const cNvPr = findFirstDirectChild(nv, 'cNvPr');
  return cNvPr?.getAttribute('hidden') === '1';
}

function collectPlaceholders(layer: ParsedSlideLayer | null): PlaceholderInfo[] {
  if (!layer) return [];
  const spTree = findFirstByLocalName(layer.doc, 'spTree');
  if (!spTree) return [];
  const out: PlaceholderInfo[] = [];
  const walk = (container: Element) => {
    for (const child of unwrapSpTreeChildren(container)) {
      if (child.localName === 'grpSp') {
        walk(child);
        continue;
      }
      const ph = getDirectPlaceholderInfo(child);
      if (ph) {
        out.push({ node: child, type: ph.type, idx: ph.idx });
      }
    }
  };
  walk(spTree);
  return out;
}

function findMatchingPlaceholder(list: PlaceholderInfo[], type: string, idx: string): Element | null {
  if (idx) {
    const exactBoth = list.find((p) => p.idx === idx && (type ? p.type === type : true));
    if (exactBoth) return exactBoth.node;
    const byIdx = list.find((p) => p.idx === idx);
    if (byIdx) return byIdx.node;
  }
  if (type) {
    const byType = list.find((p) => p.type === type);
    if (byType) return byType.node;
    // Common PowerPoint equivalences
    if (type === 'ctrTitle') {
      const alt = list.find((p) => p.type === 'title');
      if (alt) return alt.node;
    } else if (type === 'subTitle' || type === 'obj') {
      const alt = list.find((p) => p.type === 'body' || (type === 'obj' && p.type === ''));
      if (alt) return alt.node;
    }
  }
  return null;
}

function renderEmbeddedChartOnCanvas(
  ctx: CanvasRenderingContext2D,
  chartDoc: Document,
  box: { x: number; y: number; w: number; h: number },
  theme: ParsedThemeData,
  clrMap: Record<string, string>,
  slideBgColor: string,
): boolean {
  const plotArea = findFirstByLocalName(chartDoc, 'plotArea');
  if (!plotArea) return false;

  const barChart = findFirstByLocalName(plotArea, 'barChart') || findFirstByLocalName(plotArea, 'bar3DChart');
  const lineChart = findFirstByLocalName(plotArea, 'lineChart') || findFirstByLocalName(plotArea, 'line3DChart');
  const areaChart = findFirstByLocalName(plotArea, 'areaChart') || findFirstByLocalName(plotArea, 'area3DChart');
  const pieChart = findFirstByLocalName(plotArea, 'pieChart') || findFirstByLocalName(plotArea, 'pie3DChart');
  const doughnutChart = findFirstByLocalName(plotArea, 'doughnutChart');

  const chartEl = barChart || lineChart || areaChart || pieChart || doughnutChart;
  if (!chartEl) return false;

  const serEls = findDirectChildrenByLocalName(chartEl, 'ser');
  if (serEls.length === 0) return false;

  const palette = [
    theme.colors.accent1,
    theme.colors.accent2,
    theme.colors.accent3,
    theme.colors.accent4,
    theme.colors.accent5,
    theme.colors.accent6,
  ];

  interface ChartSeries {
    name: string;
    color: string;
    values: number[];
    labels: string[];
  }

  const seriesList: ChartSeries[] = [];
  let maxCats = 0;

  for (let i = 0; i < serEls.length; i++) {
    const ser = serEls[i];
    const txEl = findFirstDirectChild(ser, 'tx');
    const name = (txEl ? findFirstByLocalName(txEl, 'v')?.textContent : '')?.trim() || `Seri ${i + 1}`;
    const spPr = findFirstDirectChild(ser, 'spPr');
    const solidFill = findFirstDirectChild(spPr, 'solidFill');
    const color =
      resolveColorNode(solidFill, theme.colors, clrMap, null) ||
      palette[i % palette.length] ||
      '#0E72ED';

    const valContainer = findFirstDirectChild(ser, 'val');
    const valPts = valContainer ? Array.from(valContainer.getElementsByTagName('*')).filter((el) => el.localName === 'pt') : [];
    valPts.sort((a, b) => Number(a.getAttribute('idx') || 0) - Number(b.getAttribute('idx') || 0));
    const values = valPts.map((pt) => {
      const v = Number(findFirstByLocalName(pt, 'v')?.textContent || 0);
      return Number.isFinite(v) ? v : 0;
    });

    const catContainer = findFirstDirectChild(ser, 'cat');
    const catPts = catContainer ? Array.from(catContainer.getElementsByTagName('*')).filter((el) => el.localName === 'pt') : [];
    catPts.sort((a, b) => Number(a.getAttribute('idx') || 0) - Number(b.getAttribute('idx') || 0));
    const labels = catPts.map((pt) => (findFirstByLocalName(pt, 'v')?.textContent || '').trim());

    maxCats = Math.max(maxCats, values.length, labels.length);
    if (values.length > 0) {
      seriesList.push({ name, color, values, labels });
    }
  }

  if (seriesList.length === 0 || maxCats === 0) return false;

  const isDarkBg = isDarkHex(slideBgColor);
  const textCol = isDarkBg ? '#F1F5F9' : '#0F172A';
  const gridCol = isDarkBg ? 'rgba(255,255,255,0.14)' : 'rgba(15,23,42,0.12)';

  const titleEl = findFirstByLocalName(chartDoc, 'title');
  const chartTitle = titleEl ? (Array.from(titleEl.getElementsByTagName('*')).filter((e) => e.localName === 't').map((e) => e.textContent || '').join(' ').trim()) : '';

  ctx.save();
  ctx.beginPath();
  ctx.rect(box.x, box.y, box.w, box.h);
  ctx.clip();

  let topPad = box.y + 14;
  if (chartTitle) {
    ctx.fillStyle = textCol;
    ctx.font = `700 ${Math.max(12, Math.min(20, Math.round(box.h * 0.055)))}px ${resolveFontFamily('+mj-lt', theme)}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(chartTitle, box.x + box.w / 2, topPad);
    topPad += Math.max(22, box.h * 0.09);
  }

  const labels = seriesList[0].labels.length > 0
    ? seriesList[0].labels
    : Array.from({ length: maxCats }, (_, idx) => `${idx + 1}`);

  if (pieChart || doughnutChart) {
    const vals = seriesList[0].values.map((v) => Math.max(0, v));
    const sum = vals.reduce((a, b) => a + b, 0) || 1;
    const legendW = box.w > 260 ? Math.min(180, box.w * 0.34) : 0;
    const pieAvailW = box.w - legendW - 24;
    const pieAvailH = box.h - (topPad - box.y) - 18;
    const r = Math.max(20, Math.min(pieAvailW, pieAvailH) * 0.44);
    const pcx = box.x + 12 + pieAvailW / 2;
    const pcy = topPad + pieAvailH / 2;

    let ang = -Math.PI / 2;
    for (let i = 0; i < vals.length; i++) {
      const sliceAng = (vals[i] / sum) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(pcx, pcy);
      ctx.arc(pcx, pcy, r, ang, ang + sliceAng);
      ctx.closePath();
      ctx.fillStyle = palette[i % palette.length] || '#0E72ED';
      ctx.fill();
      ctx.strokeStyle = slideBgColor;
      ctx.lineWidth = 2;
      ctx.stroke();
      ang += sliceAng;
    }

    if (doughnutChart) {
      ctx.beginPath();
      ctx.arc(pcx, pcy, r * 0.52, 0, Math.PI * 2);
      ctx.fillStyle = slideBgColor;
      ctx.fill();
    }

    if (legendW > 0) {
      ctx.font = `500 12px ${resolveFontFamily('+mn-lt', theme)}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      let ly = topPad + 10;
      for (let i = 0; i < Math.min(vals.length, 10); i++) {
        ctx.fillStyle = palette[i % palette.length] || '#0E72ED';
        ctx.fillRect(box.x + box.w - legendW + 6, ly - 5, 10, 10);
        ctx.fillStyle = textCol;
        const pct = Math.round((vals[i] / sum) * 100);
        const lbl = `${labels[i] || `Item ${i + 1}`} (${pct}%)`;
        ctx.fillText(lbl.slice(0, 22), box.x + box.w - legendW + 22, ly);
        ly += 20;
      }
    }
    ctx.restore();
    return true;
  }

  // Bar / Column / Line / Area charts
  const padL = Math.max(38, box.w * 0.08);
  const padR = 18;
  const padB = Math.max(34, box.h * 0.12);
  const chartX = box.x + padL;
  const chartY = topPad + 8;
  const chartW = Math.max(40, box.w - padL - padR);
  const chartH = Math.max(40, box.h - (chartY - box.y) - padB);

  const allVals = seriesList.flatMap((s) => s.values);
  const minVal = Math.min(0, ...allVals);
  const maxVal = Math.max(1, ...allVals) * 1.08;
  const range = Math.max(1e-6, maxVal - minVal);
  const valToY = (v: number) => chartY + chartH - ((v - minVal) / range) * chartH;

  // Grid lines & Y ticks
  ctx.strokeStyle = gridCol;
  ctx.lineWidth = 1;
  ctx.fillStyle = isDarkBg ? '#CBD5E1' : '#475569';
  ctx.font = `400 10px ${resolveFontFamily('+mn-lt', theme)}`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let g = 0; g <= 4; g++) {
    const v = minVal + (range * g) / 4;
    const gy = valToY(v);
    ctx.beginPath();
    ctx.moveTo(chartX, gy);
    ctx.lineTo(chartX + chartW, gy);
    ctx.stroke();
    const labelStr = Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v * 10) / 10}`;
    ctx.fillText(labelStr, chartX - 6, gy);
  }

  const slotW = chartW / maxCats;
  const barDir = barChart ? (findFirstDirectChild(barChart, 'barDir')?.getAttribute('val') || 'col') : 'col';

  if (barChart && barDir !== 'bar') {
    const groupW = slotW * 0.72;
    const bw = Math.max(3, groupW / seriesList.length);
    const y0 = valToY(0);
    for (let c = 0; c < maxCats; c++) {
      const gx = chartX + c * slotW + (slotW - groupW) / 2;
      for (let s = 0; s < seriesList.length; s++) {
        const val = seriesList[s].values[c] ?? 0;
        const yv = valToY(val);
        ctx.fillStyle = seriesList[s].color;
        ctx.fillRect(gx + s * bw, Math.min(yv, y0), Math.max(2, bw - 1), Math.max(1, Math.abs(y0 - yv)));
      }
    }
  } else {
    // Line / Area (also fallback for horizontal bar)
    for (let s = 0; s < seriesList.length; s++) {
      const ser = seriesList[s];
      ctx.beginPath();
      for (let c = 0; c < ser.values.length; c++) {
        const px = chartX + (c + 0.5) * slotW;
        const py = valToY(ser.values[c]);
        if (c === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      if (areaChart) {
        ctx.save();
        ctx.lineTo(chartX + (ser.values.length - 0.5) * slotW, valToY(0));
        ctx.lineTo(chartX + 0.5 * slotW, valToY(0));
        ctx.closePath();
        ctx.globalAlpha = 0.25;
        ctx.fillStyle = ser.color;
        ctx.fill();
        ctx.restore();
      }
      ctx.strokeStyle = ser.color;
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.fillStyle = ser.color;
      for (let c = 0; c < ser.values.length; c++) {
        const px = chartX + (c + 0.5) * slotW;
        const py = valToY(ser.values[c]);
        ctx.beginPath();
        ctx.arc(px, py, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // X labels
  ctx.fillStyle = textCol;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = `400 10px ${resolveFontFamily('+mn-lt', theme)}`;
  for (let c = 0; c < Math.min(maxCats, labels.length); c++) {
    const px = chartX + (c + 0.5) * slotW;
    ctx.fillText((labels[c] || '').slice(0, 12), px, chartY + chartH + 6);
  }

  ctx.restore();
  return true;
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
    hlink: '#2563EB',
    folHlink: '#7C3AED',
  };

  const readThemeData = async (themePath: string): Promise<ParsedThemeData> => {
    const parts = themePath.split('/');
    const fileName = parts.pop() || 'theme1.xml';
    const folder = parts.join('/');
    const themeRels = await parseZipRels(zip, xmlParser, `${folder}/_rels/${fileName}.rels`, folder);
    const data: ParsedThemeData = {
      colors: { ...defaultThemeColors },
      majorFont: '',
      minorFont: '',
      fillStyleLst: [],
      bgFillStyleLst: [],
      lnStyleLst: [],
      rels: themeRels,
    };
    const themeFile = findZipEntry(zip, themePath);
    if (!themeFile) return data;
    try {
      const themeDoc = xmlParser.parseFromString(await themeFile.async('text'), 'application/xml');
      const clrScheme = findFirstByLocalName(themeDoc, 'clrScheme');
      if (clrScheme) {
        for (const child of Array.from(clrScheme.children)) {
          const srgb = findFirstDirectChild(child, 'srgbClr') || findFirstByLocalName(child, 'srgbClr');
          const sys = findFirstDirectChild(child, 'sysClr') || findFirstByLocalName(child, 'sysClr');
          if (srgb) {
            data.colors[child.localName] = parseHexColor(srgb.getAttribute('val'), data.colors[child.localName] || '#0F172A');
          } else if (sys) {
            data.colors[child.localName] = parseHexColor(sys.getAttribute('lastClr'), data.colors[child.localName] || '#0F172A');
          }
        }
      }
      const fontScheme = findFirstByLocalName(themeDoc, 'fontScheme');
      if (fontScheme) {
        const major = findFirstDirectChild(fontScheme, 'majorFont');
        const minor = findFirstDirectChild(fontScheme, 'minorFont');
        data.majorFont = findFirstDirectChild(major, 'latin')?.getAttribute('typeface') || '';
        data.minorFont = findFirstDirectChild(minor, 'latin')?.getAttribute('typeface') || '';
      }
      const fmtScheme = findFirstByLocalName(themeDoc, 'fmtScheme');
      if (fmtScheme) {
        const fillStyleLst = findFirstDirectChild(fmtScheme, 'fillStyleLst');
        if (fillStyleLst) data.fillStyleLst = Array.from(fillStyleLst.children);
        const bgFillStyleLst = findFirstDirectChild(fmtScheme, 'bgFillStyleLst');
        if (bgFillStyleLst) data.bgFillStyleLst = Array.from(bgFillStyleLst.children);
        const lnStyleLst = findFirstDirectChild(fmtScheme, 'lnStyleLst');
        if (lnStyleLst) data.lnStyleLst = Array.from(lnStyleLst.children);
      }
    } catch {
      // keep defaults
    }
    return data;
  };

  const baseTheme = await readThemeData('ppt/theme/theme1.xml');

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
        : 980
      : total > 18
        ? 1120
        : 1280;
  const canvasH = Math.max(200, Math.round(canvasW / aspectRatio));
  const outputQuality = ultraLowRam ? 0.68 : lowSpec ? 0.74 : total > 24 ? 0.77 : 0.84;
  const pages: string[] = [];

  const layerCache = new Map<string, ParsedSlideLayer | null>();
  const themeCache = new Map<string, ParsedThemeData>();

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
      let theme = baseTheme;
      if (masterLayer) {
        const masterThemePath = findRelBySuffix(masterLayer.rels, '/theme');
        if (masterThemePath) {
          if (!themeCache.has(masterThemePath)) {
            themeCache.set(masterThemePath, await readThemeData(masterThemePath));
          }
          theme = themeCache.get(masterThemePath) ?? baseTheme;
        }
      }
      const themeColors = theme.colors;

      // Read clrMap from slideMaster, then apply clrMapOvr from layout & slide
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
        hlink: 'hlink',
        folHlink: 'folHlink',
      };
      const applyClrMapEl = (el: Element | null) => {
        if (!el) return;
        for (const attr of Array.from(el.attributes)) {
          clrMap[attr.name] = attr.value;
        }
      };
      if (masterLayer) applyClrMapEl(findFirstByLocalName(masterLayer.doc, 'clrMap'));
      for (const layer of [layoutLayer, slideLayer]) {
        if (!layer) continue;
        const ovr = findFirstDirectChild(layer.doc.documentElement, 'clrMapOvr');
        const overrideMapping = findFirstDirectChild(ovr, 'overrideClrMapping');
        if (overrideMapping) applyClrMapEl(overrideMapping);
      }

      const layoutPhList = collectPlaceholders(layoutLayer);
      const masterPhList = collectPlaceholders(masterLayer);
      const masterTxStyles = masterLayer ? findFirstByLocalName(masterLayer.doc, 'txStyles') : null;

      const canvas = document.createElement('canvas');
      canvas.width = canvasW;
      canvas.height = canvasH;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Gagal membuat kanvas slide.');

      try {
        const emuToX = (emu: number) => (emu / slideCx) * canvasW;
        const emuToY = (emu: number) => (emu / slideCy) * canvasH;
        const ptScale = canvasW / ((slideCx / 914400) * 72); // exact slide inches * 72pt -> canvas px

        const paintFillElement = async (
          fillEl: Element,
          layer: ParsedSlideLayer,
          box: { x: number; y: number; w: number; h: number },
          tracePathFn: () => { evenOdd?: boolean; isOpenLine?: boolean } | void,
          phClr: string | null = null,
        ): Promise<{ painted: boolean; sampleHex: string | null }> => {
          const tag = fillEl.localName;
          if (tag === 'noFill') return { painted: false, sampleHex: null };
          if (tag === 'solidFill') {
            const hex = resolveColorNode(fillEl, themeColors, clrMap, null, phClr);
            if (hex) {
              const info = tracePathFn();
              ctx.fillStyle = hex;
              ctx.fill(info && info.evenOdd ? 'evenodd' : 'nonzero');
              return { painted: true, sampleHex: hex };
            }
          } else if (tag === 'gradFill') {
            const grad = buildCanvasGradient(ctx, fillEl, box, themeColors, clrMap, phClr);
            if (grad) {
              const info = tracePathFn();
              ctx.fillStyle = grad;
              ctx.fill(info && info.evenOdd ? 'evenodd' : 'nonzero');
              const firstStop = findFirstByLocalName(fillEl, 'gs');
              return { painted: true, sampleHex: resolveColorNode(firstStop, themeColors, clrMap, null, phClr) };
            }
          } else if (tag === 'pattFill') {
            const pat = buildPatternFill(ctx, fillEl, themeColors, clrMap, phClr);
            if (pat) {
              const info = tracePathFn();
              ctx.fillStyle = pat;
              ctx.fill(info && info.evenOdd ? 'evenodd' : 'nonzero');
              return {
                painted: true,
                sampleHex: resolveColorNode(findFirstDirectChild(fillEl, 'bgClr'), themeColors, clrMap, null, phClr),
              };
            }
          } else if (tag === 'blipFill') {
            const blip = findFirstByLocalName(fillEl, 'blip');
            const rId = getEmbedRelId(blip);
            const mediaPath = rId ? layer.rels.byId.get(rId) : null;
            if (mediaPath) {
              const fillImg = await loadZipImageCached(zip, mediaPath, imageCache);
              if (fillImg) {
                ctx.save();
                const info = tracePathFn();
                ctx.clip(info && info.evenOdd ? 'evenodd' : 'nonzero');
                drawImageWithSrcRect(ctx, fillImg, box.x, box.y, box.w, box.h, fillEl);
                ctx.restore();
                return { painted: true, sampleHex: null };
              }
            }
          }
          return { painted: false, sampleHex: null };
        };

        // 1. Background resolution: slide -> layout -> master
        let slideBgColor = themeColors[clrMap.bg1] || '#FFFFFF';
        ctx.fillStyle = slideBgColor;
        ctx.fillRect(0, 0, canvasW, canvasH);
        const bgBox = { x: 0, y: 0, w: canvasW, h: canvasH };
        const traceBg = () => {
          ctx.beginPath();
          ctx.rect(0, 0, canvasW, canvasH);
        };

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
            const fillChild =
              findFirstDirectChild(bgPr, 'solidFill') ||
              findFirstDirectChild(bgPr, 'gradFill') ||
              findFirstDirectChild(bgPr, 'blipFill') ||
              findFirstDirectChild(bgPr, 'pattFill');
            if (fillChild) {
              const res = await paintFillElement(fillChild, layer, bgBox, traceBg);
              if (res.painted) {
                if (res.sampleHex) slideBgColor = res.sampleHex;
                paintedBg = true;
              }
            }
          } else if (bgRef) {
            const phClr = resolveColorNode(bgRef, themeColors, clrMap, null);
            const idx = Number(bgRef.getAttribute('idx') || 0);
            if (idx >= 1001 && idx - 1001 < theme.bgFillStyleLst.length) {
              const themeBgFill = theme.bgFillStyleLst[idx - 1001];
              const themeLayer: ParsedSlideLayer = { doc: layer.doc, rels: theme.rels };
              const res = await paintFillElement(themeBgFill, themeLayer, bgBox, traceBg, phClr);
              if (res.painted) {
                if (res.sampleHex) slideBgColor = res.sampleHex;
                paintedBg = true;
              }
            } else if (phClr) {
              slideBgColor = phClr;
              ctx.fillStyle = phClr;
              ctx.fillRect(0, 0, canvasW, canvasH);
              paintedBg = true;
            }
          }

          if (paintedBg) break;
        }

        const getDirectSpPr = (node: Element): Element | null =>
          findFirstDirectChild(node, 'spPr');

        const getRawXfrmBox = (
          node: Element,
        ): { x: number; y: number; w: number; h: number; emuW: number; emuH: number; rotDeg: number; flipH: boolean; flipV: boolean } | null => {
          const spPr = getDirectSpPr(node);
          const xfrm = spPr
            ? findFirstDirectChild(spPr, 'xfrm')
            : findFirstDirectChild(node, 'xfrm') || findFirstByLocalName(node, 'xfrm');
          if (!xfrm) return null;
          const off = findFirstDirectChild(xfrm, 'off');
          const ext = findFirstDirectChild(xfrm, 'ext');
          if (!off || !ext) return null;
          const emuX = Number(off.getAttribute('x') || 0);
          const emuY = Number(off.getAttribute('y') || 0);
          const emuW = Number(ext.getAttribute('cx') || 0);
          const emuH = Number(ext.getAttribute('cy') || 0);
          const x = emuToX(emuX);
          const y = emuToY(emuY);
          const w = emuToX(emuW);
          const h = emuToY(emuH);
          if (!Number.isFinite(w) || !Number.isFinite(h) || w < 0 || h < 0 || (w === 0 && h === 0)) return null;
          const rotRaw = Number(xfrm.getAttribute('rot') || 0);
          const rotDeg = Number.isFinite(rotRaw) ? rotRaw / 60000 : 0;
          const flipH = xfrm.getAttribute('flipH') === '1';
          const flipV = xfrm.getAttribute('flipV') === '1';
          return { x, y, w, h, emuW, emuH, rotDeg, flipH, flipV };
        };

        const applyOuterShadow = (spPr: Element | null) => {
          if (ultraLowRam || !spPr) return;
          const effectLst = findFirstDirectChild(spPr, 'effectLst');
          const outerShdw = findFirstDirectChild(effectLst, 'outerShdw');
          if (!outerShdw) return;
          const shdwColor = resolveColorNode(outerShdw, themeColors, clrMap, 'rgba(0,0,0,0.28)');
          if (!shdwColor) return;
          const blur = emuToX(Number(outerShdw.getAttribute('blurRad') || 0));
          const dist = emuToX(Number(outerShdw.getAttribute('dist') || 0));
          const dirRad = ((Number(outerShdw.getAttribute('dir') || 0) / 60000) * Math.PI) / 180;
          ctx.shadowColor = shdwColor;
          ctx.shadowBlur = Math.max(0, Math.min(28, blur * 1.1));
          ctx.shadowOffsetX = Math.cos(dirRad) * dist;
          ctx.shadowOffsetY = Math.sin(dirRad) * dist;
        };

        const clearShadow = () => {
          ctx.shadowColor = 'transparent';
          ctx.shadowBlur = 0;
          ctx.shadowOffsetX = 0;
          ctx.shadowOffsetY = 0;
        };

        const resolveTextLevelProps = (
          lstStyleChain: Array<Element | null>,
          lvl: number,
        ): {
          pPrs: Element[];
          rPrs: Element[];
        } => {
          const pPrs: Element[] = [];
          const rPrs: Element[] = [];
          const tag = `lvl${Math.max(1, Math.min(9, lvl + 1))}pPr`;
          for (const lst of lstStyleChain) {
            if (!lst) continue;
            const pPr = findFirstDirectChild(lst, tag) || findFirstDirectChild(lst, 'defPPr');
            if (pPr) {
              pPrs.push(pPr);
              const defRPr = findFirstDirectChild(pPr, 'defRPr');
              if (defRPr) rPrs.push(defRPr);
            }
          }
          return { pPrs, rPrs };
        };

        const drawShapeText = (
          node: Element,
          layoutPh: Element | null,
          masterPh: Element | null,
          box: { x: number; y: number; w: number; h: number },
          shapeFillHex: string | null,
          scaleHint = 1,
        ) => {
          const txBody = findFirstDirectChild(node, 'txBody');
          if (!txBody) return;
          const paragraphs = findDirectChildrenByLocalName(txBody, 'p');
          if (paragraphs.length === 0) return;

          const ph = getDirectPlaceholderInfo(node);
          const phType = ph?.type || '';
          const styleEl = findFirstDirectChild(node, 'style');
          const fontRef = findFirstDirectChild(styleEl, 'fontRef');
          const fontRefColor = fontRef ? resolveColorNode(fontRef, themeColors, clrMap, null) : null;

          const layoutTxBody = layoutPh ? findFirstDirectChild(layoutPh, 'txBody') : null;
          const masterTxBody = masterPh ? findFirstDirectChild(masterPh, 'txBody') : null;
          const masterStyleBlock =
            phType === 'ctrTitle' || phType === 'title'
              ? findFirstDirectChild(masterTxStyles, 'titleStyle')
              : phType === 'body' || phType === 'subTitle' || phType === 'obj' || (ph && !phType)
                ? findFirstDirectChild(masterTxStyles, 'bodyStyle')
                : findFirstDirectChild(masterTxStyles, 'otherStyle');

          // Highest priority first
          const lstStyleChain = [
            findFirstDirectChild(txBody, 'lstStyle'),
            findFirstDirectChild(layoutTxBody, 'lstStyle'),
            findFirstDirectChild(masterTxBody, 'lstStyle'),
            masterStyleBlock,
          ];

          const bodyPrs = [
            findFirstDirectChild(txBody, 'bodyPr'),
            findFirstDirectChild(layoutTxBody, 'bodyPr'),
            findFirstDirectChild(masterTxBody, 'bodyPr'),
          ];
          const getBodyAttr = (attr: string): string | null => {
            for (const bp of bodyPrs) {
              const v = bp?.getAttribute(attr);
              if (v !== null && v !== undefined && v !== '') return v;
            }
            return null;
          };

          const padL = getBodyAttr('lIns') !== null ? emuToX(Number(getBodyAttr('lIns'))) : Math.min(12, box.w * 0.04);
          const padR = getBodyAttr('rIns') !== null ? emuToX(Number(getBodyAttr('rIns'))) : Math.min(12, box.w * 0.04);
          const padT = getBodyAttr('tIns') !== null ? emuToY(Number(getBodyAttr('tIns'))) : Math.min(8, box.h * 0.04);
          const padB = getBodyAttr('bIns') !== null ? emuToY(Number(getBodyAttr('bIns'))) : Math.min(8, box.h * 0.04);
          const anchor = getBodyAttr('anchor') || (phType === 'ctrTitle' ? 'ctr' : 't');
          const noWrap = getBodyAttr('wrap') === 'none';
          const textRotRaw = Number(getBodyAttr('rot') || 0);
          const vert = getBodyAttr('vert') || '';

          let normFontScale = 1;
          for (const bp of bodyPrs) {
            const normAutofit = findFirstDirectChild(bp, 'normAutofit');
            if (normAutofit) {
              const fs = Number(normAutofit.getAttribute('fontScale'));
              if (Number.isFinite(fs) && fs > 0) {
                normFontScale = Math.max(0.45, Math.min(1.5, fs / 100000));
                break;
              }
            }
          }

          const basePt = phType === 'ctrTitle' || phType === 'title' ? 36 : phType === 'subTitle' ? 22 : 18;
          const surfaceColor = shapeFillHex || slideBgColor;
          const contrastFallback = isDarkHex(surfaceColor) ? '#F8FAFC' : '#0F172A';
          const defaultFontFamily = resolveFontFamily(
            phType === 'ctrTitle' || phType === 'title' ? '+mj-lt' : '+mn-lt',
            theme,
          );

          const innerW = Math.max(12, box.w - padL - padR);
          const innerH = Math.max(12, box.h - padT - padB);

          const extractRunStyle = (rPrs: Array<Element | null>, fallbackStyle: TextRunStyle): TextRunStyle => {
            const s: TextRunStyle = { ...fallbackStyle };
            // Apply from lowest priority -> highest priority
            for (let i = rPrs.length - 1; i >= 0; i--) {
              const rPr = rPrs[i];
              if (!rPr) continue;
              const sz = Number(rPr.getAttribute('sz'));
              if (Number.isFinite(sz) && sz > 0) s.fontPt = sz / 100;
              if (rPr.getAttribute('b') === '1') s.bold = true;
              else if (rPr.getAttribute('b') === '0') s.bold = false;
              if (rPr.getAttribute('i') === '1') s.italic = true;
              else if (rPr.getAttribute('i') === '0') s.italic = false;
              const u = rPr.getAttribute('u');
              if (u && u !== 'none') s.underline = true;
              else if (u === 'none') s.underline = false;
              const strike = rPr.getAttribute('strike');
              if (strike && strike !== 'noStrike') s.strike = true;
              else if (strike === 'noStrike') s.strike = false;
              const baseline = Number(rPr.getAttribute('baseline'));
              if (Number.isFinite(baseline) && baseline !== 0) s.baseline = baseline;

              const solid = findFirstDirectChild(rPr, 'solidFill');
              const grad = findFirstDirectChild(rPr, 'gradFill');
              const c =
                resolveColorNode(solid, themeColors, clrMap, null) ||
                resolveColorNode(findFirstByLocalName(grad, 'gs'), themeColors, clrMap, null);
              if (c) s.color = c;

              const hl = findFirstDirectChild(rPr, 'highlight');
              if (hl) {
                const hlc = resolveColorNode(hl, themeColors, clrMap, null);
                if (hlc) s.highlight = hlc;
              }

              const latin = findFirstDirectChild(rPr, 'latin') || findFirstDirectChild(rPr, 'ea');
              const tf = latin?.getAttribute('typeface');
              if (tf) s.fontFamily = resolveFontFamily(tf, theme);
            }
            return s;
          };

          const setCtxFont = (style: TextRunStyle, shrink = 1): number => {
            const subScale = style.baseline && Math.abs(style.baseline) >= 10000 ? 0.68 : 1;
            const px = Math.max(7, Math.min(110, style.fontPt * ptScale * normFontScale * scaleHint * shrink * subScale));
            ctx.font = `${style.italic ? 'italic ' : ''}${style.bold ? '700' : '400'} ${px}px ${style.fontFamily}`;
            return px;
          };

          interface ParsedPara {
            segments: StyledTextSegment[];
            align: string;
            marL: number;
            indent: number;
            spcBef: number;
            spcAft: number;
            lnSpcMul: number;
            lnSpcPts: number | null;
            bulletText: string;
            bulletColor: string;
            bulletSizePct: number;
            paraBaseStyle: TextRunStyle;
          }

          const parsedParas: ParsedPara[] = [];
          const autoNumCounter: Record<number, number> = {};

          for (const p of paragraphs) {
            const pPr = findFirstDirectChild(p, 'pPr');
            const lvl = Number(pPr?.getAttribute('lvl') || 0);
            const { pPrs: inheritedPPrs, rPrs: inheritedRPrs } = resolveTextLevelProps(lstStyleChain, lvl);
            const pPrChain = pPr ? [pPr, ...inheritedPPrs] : inheritedPPrs;
            const getPAttr = (attr: string): string | null => {
              for (const el of pPrChain) {
                const v = el.getAttribute(attr);
                if (v !== null && v !== undefined && v !== '') return v;
              }
              return null;
            };

            const align = getPAttr('algn') || (phType === 'ctrTitle' || phType === 'subTitle' ? 'ctr' : 'l');
            const marLRaw = getPAttr('marL');
            const indentRaw = getPAttr('indent');
            const marL = marLRaw !== null ? emuToX(Number(marLRaw)) : 0;
            const indent = indentRaw !== null ? emuToX(Number(indentRaw)) : 0;

            let spcBef = 0;
            let spcAft = 0;
            let lnSpcMul = 1.22;
            let lnSpcPts: number | null = null;
            for (const el of pPrChain) {
              if (spcBef === 0) {
                const sb = findFirstDirectChild(el, 'spcBef');
                const pts = findFirstDirectChild(sb, 'spcPts');
                if (pts) spcBef = (Number(pts.getAttribute('val') || 0) / 100) * ptScale;
              }
              if (spcAft === 0) {
                const sa = findFirstDirectChild(el, 'spcAft');
                const pts = findFirstDirectChild(sa, 'spcPts');
                if (pts) spcAft = (Number(pts.getAttribute('val') || 0) / 100) * ptScale;
              }
              const ls = findFirstDirectChild(el, 'lnSpc');
              if (ls && lnSpcPts === null && lnSpcMul === 1.22) {
                const pct = findFirstDirectChild(ls, 'spcPct');
                const pts = findFirstDirectChild(ls, 'spcPts');
                if (pct) lnSpcMul = Math.max(0.85, Math.min(2.6, Number(pct.getAttribute('val') || 120000) / 100000 * 1.12));
                else if (pts) lnSpcPts = (Number(pts.getAttribute('val') || 0) / 100) * ptScale;
              }
            }

            const paraDefRPr = findFirstDirectChild(pPr, 'defRPr');
            const paraBaseStyle = extractRunStyle(
              paraDefRPr ? [paraDefRPr, ...inheritedRPrs] : inheritedRPrs,
              {
                fontPt: basePt,
                bold: phType === 'ctrTitle' || phType === 'title',
                italic: false,
                underline: false,
                strike: false,
                color: fontRefColor || contrastFallback,
                fontFamily: defaultFontFamily,
              },
            );

            // Bullet detection along pPr chain
            let bulletText = '';
            let bulletColor = paraBaseStyle.color;
            let bulletSizePct = 1;
            let decidedBullet = false;
            for (const el of pPrChain) {
              if (!decidedBullet) {
                if (findFirstDirectChild(el, 'buNone')) {
                  bulletText = '';
                  decidedBullet = true;
                } else {
                  const buChar = findFirstDirectChild(el, 'buChar');
                  const buAuto = findFirstDirectChild(el, 'buAutoNum');
                  if (buChar) {
                    const ch = buChar.getAttribute('char') || '•';
                    bulletText = `${ch} `;
                    decidedBullet = true;
                  } else if (buAuto) {
                    const idx = autoNumCounter[lvl] || 0;
                    autoNumCounter[lvl] = idx + 1;
                    bulletText = parseAutoNumLabel(buAuto.getAttribute('type') || 'arabicPeriod', idx);
                    decidedBullet = true;
                  }
                }
              }
              const buClr = findFirstDirectChild(el, 'buClr');
              if (buClr && bulletColor === paraBaseStyle.color) {
                const resolved = resolveColorNode(buClr, themeColors, clrMap, null);
                if (resolved) bulletColor = resolved;
              }
              const buSzPct = findFirstDirectChild(el, 'buSzPct');
              if (buSzPct) {
                const v = Number(buSzPct.getAttribute('val'));
                if (Number.isFinite(v) && v > 0) bulletSizePct = Math.max(0.5, Math.min(1.6, v / 100000));
              }
            }

            const segments: StyledTextSegment[] = [];
            for (const child of Array.from(p.children)) {
              if (child.localName === 'r' || child.localName === 'fld') {
                const tNode = findFirstDirectChild(child, 't') || findFirstByLocalName(child, 't');
                const txt = tNode?.textContent || '';
                if (!txt) continue;
                const rPr = findFirstDirectChild(child, 'rPr');
                const runStyle = extractRunStyle(rPr ? [rPr] : [], paraBaseStyle);
                segments.push({ text: txt, style: runStyle });
              } else if (child.localName === 'br') {
                segments.push({ text: '', style: paraBaseStyle, isBreak: true });
              }
            }

            if (segments.length === 0) {
              // Empty paragraph acts as spacing unless it's the only one
              if (paragraphs.length > 1) {
                parsedParas.push({
                  segments: [{ text: ' ', style: paraBaseStyle }],
                  align,
                  marL,
                  indent,
                  spcBef,
                  spcAft,
                  lnSpcMul,
                  lnSpcPts,
                  bulletText: '',
                  bulletColor,
                  bulletSizePct,
                  paraBaseStyle,
                });
              }
              continue;
            }

            const hasVisibleText = segments.some((s) => s.text.trim().length > 0);
            if (!hasVisibleText) bulletText = '';

            parsedParas.push({
              segments,
              align,
              marL,
              indent,
              spcBef,
              spcAft,
              lnSpcMul,
              lnSpcPts,
              bulletText,
              bulletColor,
              bulletSizePct,
              paraBaseStyle,
            });
          }

          if (parsedParas.length === 0) return;

          interface LayoutLine {
            tokens: Array<{ text: string; style: TextRunStyle; width: number; px: number }>;
            width: number;
            maxPx: number;
            lineH: number;
            align: string;
            marL: number;
            isFirstLine: boolean;
            bulletText: string;
            bulletColor: string;
            bulletPx: number;
            indent: number;
          }

          const buildLayout = (shrink: number): { lines: LayoutLine[]; totalH: number; paraGaps: number[] } => {
            const lines: LayoutLine[] = [];
            const paraGaps: number[] = [];
            let totalH = 0;

            for (const para of parsedParas) {
              const availW = noWrap
                ? 1e6
                : Math.max(20, innerW - Math.max(0, para.marL));
              const lineGroups: Array<Array<{ text: string; style: TextRunStyle; width: number; px: number }>> = [[]];
              let curW = 0;

              for (const seg of para.segments) {
                if (seg.isBreak) {
                  lineGroups.push([]);
                  curW = 0;
                  continue;
                }
                const px = setCtxFont(seg.style, shrink);
                const pieces = seg.text.split(/(\s+)/);
                for (const piece of pieces) {
                  if (!piece) continue;
                  const pw = ctx.measureText(piece).width;
                  const isSpace = /^\s+$/.test(piece);
                  if (!noWrap && curW > 0 && curW + pw > availW && !isSpace) {
                    // Trim trailing spaces on previous line
                    const prevLine = lineGroups[lineGroups.length - 1];
                    while (prevLine.length > 0 && /^\s+$/.test(prevLine[prevLine.length - 1].text)) {
                      prevLine.pop();
                    }
                    lineGroups.push([{ text: piece, style: seg.style, width: pw, px }]);
                    curW = pw;
                  } else if (!noWrap && curW === 0 && pw > availW && !isSpace) {
                    // Hard-wrap ultra-long word
                    let buf = '';
                    let bufW = 0;
                    for (const ch of piece) {
                      const cw = ctx.measureText(ch).width;
                      if (buf && bufW + cw > availW) {
                        lineGroups[lineGroups.length - 1].push({ text: buf, style: seg.style, width: bufW, px });
                        lineGroups.push([]);
                        buf = ch;
                        bufW = cw;
                      } else {
                        buf += ch;
                        bufW += cw;
                      }
                    }
                    if (buf) {
                      lineGroups[lineGroups.length - 1].push({ text: buf, style: seg.style, width: bufW, px });
                      curW = bufW;
                    }
                  } else {
                    if (curW === 0 && isSpace && lineGroups.length > 1) continue;
                    lineGroups[lineGroups.length - 1].push({ text: piece, style: seg.style, width: pw, px });
                    curW += pw;
                  }
                }
              }

              totalH += para.spcBef * shrink;
              const basePx = setCtxFont(para.paraBaseStyle, shrink);
              for (let li = 0; li < lineGroups.length; li++) {
                const toks = lineGroups[li];
                while (toks.length > 0 && /^\s+$/.test(toks[toks.length - 1].text)) toks.pop();
                const lineW = toks.reduce((a, t) => a + t.width, 0);
                const maxPx = toks.reduce((m, t) => Math.max(m, t.px), basePx);
                const lineH = para.lnSpcPts !== null ? para.lnSpcPts * shrink : maxPx * para.lnSpcMul;
                lines.push({
                  tokens: toks,
                  width: lineW,
                  maxPx,
                  lineH,
                  align: para.align,
                  marL: Math.max(0, para.marL),
                  isFirstLine: li === 0,
                  bulletText: li === 0 ? para.bulletText : '',
                  bulletColor: para.bulletColor,
                  bulletPx: Math.max(7, basePx * para.bulletSizePct),
                  indent: para.indent,
                });
                paraGaps.push(li === lineGroups.length - 1 ? para.spcAft * shrink : 0);
                totalH += lineH;
              }
              totalH += para.spcAft * shrink;
            }

            return { lines, totalH, paraGaps };
          };

          // Auto-shrink safeguard if text slightly overflows box height (common with font substitution)
          let shrink = 1;
          let layout = buildLayout(shrink);
          if (layout.totalH > innerH * 1.08 && innerH >= 24 && !noWrap) {
            const est = Math.max(0.6, Math.sqrt(innerH / layout.totalH));
            shrink = est;
            layout = buildLayout(shrink);
            if (layout.totalH > innerH * 1.08 && shrink > 0.55) {
              shrink = Math.max(0.52, shrink * (innerH / layout.totalH));
              layout = buildLayout(shrink);
            }
          }

          ctx.save();
          if (Math.abs(textRotRaw) > 10000 || vert === 'vert' || vert === 'vert270') {
            ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
            const rot = vert === 'vert' ? Math.PI / 2 : vert === 'vert270' ? -Math.PI / 2 : ((textRotRaw / 60000) * Math.PI) / 180;
            ctx.rotate(rot);
            ctx.translate(-(box.x + box.w / 2), -(box.y + box.h / 2));
          }

          ctx.beginPath();
          ctx.rect(box.x - 4, box.y - 4, box.w + 8, box.h + 8);
          ctx.clip();
          ctx.textBaseline = 'alphabetic';

          let cursorY =
            anchor === 'ctr'
              ? box.y + padT + Math.max(0, (innerH - layout.totalH) / 2)
              : anchor === 'b'
                ? box.y + box.h - padB - layout.totalH
                : box.y + padT;

          for (let i = 0; i < layout.lines.length; i++) {
            const line = layout.lines[i];
            const availW = Math.max(12, innerW - line.marL);
            let drawX = box.x + padL + line.marL;
            if (line.align === 'ctr') {
              drawX = box.x + padL + line.marL + (availW - line.width) / 2;
            } else if (line.align === 'r') {
              drawX = box.x + box.w - padR - line.width;
            }

            const baselineY = cursorY + line.maxPx * 0.88;

            if (line.isFirstLine && line.bulletText) {
              ctx.font = `700 ${line.bulletPx}px ${defaultFontFamily}`;
              ctx.fillStyle = line.bulletColor;
              ctx.textAlign = 'left';
              const bulletX = line.align === 'ctr'
                ? drawX - ctx.measureText(line.bulletText).width
                : box.x + padL + Math.max(0, line.marL + line.indent);
              ctx.fillText(line.bulletText, bulletX, baselineY);
            }

            ctx.textAlign = 'left';
            for (const tok of line.tokens) {
              const px = setCtxFont(tok.style, shrink);
              const yShift = tok.style.baseline ? -(tok.style.baseline / 100000) * px * 0.8 : 0;
              if (tok.style.highlight) {
                ctx.fillStyle = tok.style.highlight;
                ctx.fillRect(drawX, cursorY + (line.maxPx - px) * 0.4, tok.width, px * 1.12);
              }
              ctx.fillStyle = tok.style.color;
              ctx.fillText(tok.text, drawX, baselineY + yShift);
              if (tok.style.underline) {
                ctx.fillRect(drawX, baselineY + yShift + Math.max(1, px * 0.09), tok.width, Math.max(1, px * 0.06));
              }
              if (tok.style.strike) {
                ctx.fillRect(drawX, baselineY + yShift - px * 0.28, tok.width, Math.max(1, px * 0.06));
              }
              drawX += tok.width;
            }

            cursorY += line.lineH + (layout.paraGaps[i] || 0);
          }
          ctx.restore();
        };

        const renderLayerTree = async (
          layer: ParsedSlideLayer,
          skipPlaceholders: boolean,
        ): Promise<void> => {
          const spTree = findFirstByLocalName(layer.doc, 'spTree');
          if (!spTree) return;

          const renderElement = async (node: Element, parentTransform?: GroupTransform): Promise<void> => {
            if (isShapeHidden(node)) return;
            const name = node.localName;

            if (name === 'grpSp') {
              const grpSpPr = findFirstDirectChild(node, 'grpSpPr');
              const xfrm = findFirstDirectChild(grpSpPr, 'xfrm');
              let nextTransform = parentTransform;
              if (xfrm) {
                const off = findFirstDirectChild(xfrm, 'off');
                const ext = findFirstDirectChild(xfrm, 'ext');
                const chOff = findFirstDirectChild(xfrm, 'chOff');
                const chExt = findFirstDirectChild(xfrm, 'chExt');
                if (off && ext && chOff && chExt) {
                  const ox = emuToX(Number(off.getAttribute('x') || 0));
                  const oy = emuToY(Number(off.getAttribute('y') || 0));
                  const ow = emuToX(Number(ext.getAttribute('cx') || 1));
                  const oh = emuToY(Number(ext.getAttribute('cy') || 1));
                  const cx = emuToX(Number(chOff.getAttribute('x') || 0));
                  const cy = emuToY(Number(chOff.getAttribute('y') || 0));
                  const cw = emuToX(Number(chExt.getAttribute('cx') || 1));
                  const ch = emuToY(Number(chExt.getAttribute('cy') || 1));
                  const rotRaw = Number(xfrm.getAttribute('rot') || 0);
                  const rotDeg = Number.isFinite(rotRaw) ? rotRaw / 60000 : 0;
                  const flipH = xfrm.getAttribute('flipH') === '1';
                  const flipV = xfrm.getAttribute('flipV') === '1';

                  if (cw > 0 && ch > 0) {
                    const localSx = ow / cw;
                    const localSy = oh / ch;
                    const localTx = ox - cx * localSx;
                    const localTy = oy - cy * localSy;

                    // If group has rotation or flip, isolate with canvas transform cleanly
                    if (rotDeg || flipH || flipV) {
                      ctx.save();
                      const gcx = parentTransform ? parentTransform.tx + (ox + ow / 2) * parentTransform.sx : ox + ow / 2;
                      const gcy = parentTransform ? parentTransform.ty + (oy + oh / 2) * parentTransform.sy : oy + oh / 2;
                      ctx.translate(gcx, gcy);
                      if (rotDeg) ctx.rotate((rotDeg * Math.PI) / 180);
                      if (flipH || flipV) ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
                      ctx.translate(-gcx, -gcy);

                      const composed: GroupTransform = parentTransform
                        ? {
                            tx: parentTransform.tx + localTx * parentTransform.sx,
                            ty: parentTransform.ty + localTy * parentTransform.sy,
                            sx: parentTransform.sx * localSx,
                            sy: parentTransform.sy * localSy,
                            rotDeg: 0,
                            flipH: false,
                            flipV: false,
                          }
                        : { tx: localTx, ty: localTy, sx: localSx, sy: localSy, rotDeg: 0, flipH: false, flipV: false };

                      for (const child of unwrapSpTreeChildren(node)) {
                        await renderElement(child, composed);
                      }
                      ctx.restore();
                      return;
                    }

                    nextTransform = parentTransform
                      ? {
                          tx: parentTransform.tx + localTx * parentTransform.sx,
                          ty: parentTransform.ty + localTy * parentTransform.sy,
                          sx: parentTransform.sx * localSx,
                          sy: parentTransform.sy * localSy,
                          rotDeg: 0,
                          flipH: false,
                          flipV: false,
                        }
                      : { tx: localTx, ty: localTy, sx: localSx, sy: localSy, rotDeg: 0, flipH: false, flipV: false };
                  }
                }
              }
              for (const child of unwrapSpTreeChildren(node)) {
                await renderElement(child, nextTransform);
              }
              return;
            }

            const applyBoxTransform = (box: { x: number; y: number; w: number; h: number; emuW: number; emuH: number; rotDeg: number; flipH: boolean; flipV: boolean }) => {
              if (!parentTransform) return box;
              return {
                ...box,
                x: parentTransform.tx + box.x * parentTransform.sx,
                y: parentTransform.ty + box.y * parentTransform.sy,
                w: box.w * parentTransform.sx,
                h: box.h * parentTransform.sy,
              };
            };

            const scaleHint = parentTransform ? Math.sqrt(Math.max(0.01, Math.abs(parentTransform.sx * parentTransform.sy))) : 1;

            const resolvePlaceholderParents = (el: Element): { layoutPh: Element | null; masterPh: Element | null } => {
              if (layer !== slideLayer) return { layoutPh: null, masterPh: null };
              const ph = getDirectPlaceholderInfo(el);
              if (!ph) return { layoutPh: null, masterPh: null };
              return {
                layoutPh: findMatchingPlaceholder(layoutPhList, ph.type, ph.idx),
                masterPh: findMatchingPlaceholder(masterPhList, ph.type, ph.idx),
              };
            };

            if (name === 'pic') {
              const { layoutPh, masterPh } = resolvePlaceholderParents(node);
              const rawBox =
                getRawXfrmBox(node) ||
                (layoutPh ? getRawXfrmBox(layoutPh) : null) ||
                (masterPh ? getRawXfrmBox(masterPh) : null);
              const blipFill = findFirstDirectChild(node, 'blipFill');
              const blip = findFirstByLocalName(blipFill || node, 'blip');
              const rId = getEmbedRelId(blip);
              const mediaPath = rId ? layer.rels.byId.get(rId) : null;
              if (rawBox && mediaPath) {
                const box = applyBoxTransform(rawBox);
                const img = await loadZipImageCached(zip, mediaPath, imageCache);
                if (img) {
                  const spPr = getDirectSpPr(node);
                  const prstGeom = findFirstDirectChild(spPr, 'prstGeom');
                  const custGeom = findFirstDirectChild(spPr, 'custGeom');
                  const prst = prstGeom?.getAttribute('prst') || '';
                  const adj = getAdjustValues(prstGeom);

                  ctx.save();
                  ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
                  if (box.rotDeg) ctx.rotate((box.rotDeg * Math.PI) / 180);
                  if (box.flipH || box.flipV) ctx.scale(box.flipH ? -1 : 1, box.flipV ? -1 : 1);

                  applyOuterShadow(spPr);

                  const localBox = { x: -box.w / 2, y: -box.h / 2, w: box.w, h: box.h };
                  const hasCustomClip = Boolean(custGeom || (prst && prst !== 'rect'));
                  if (hasCustomClip) {
                    ctx.save();
                    let clipEvenOdd = false;
                    if (custGeom && traceCustomGeomPath(ctx, custGeom, localBox.x, localBox.y, localBox.w, localBox.h, rawBox.emuW, rawBox.emuH)) {
                      // traced
                    } else if (prst) {
                      const info = tracePresetShapePath(ctx, prst, localBox.x, localBox.y, localBox.w, localBox.h, adj);
                      clipEvenOdd = Boolean(info.evenOdd);
                    }
                    ctx.clip(clipEvenOdd ? 'evenodd' : 'nonzero');
                    drawImageWithSrcRect(ctx, img, localBox.x, localBox.y, localBox.w, localBox.h, blipFill);
                    ctx.restore();
                  } else {
                    drawImageWithSrcRect(ctx, img, localBox.x, localBox.y, localBox.w, localBox.h, blipFill);
                  }
                  clearShadow();

                  // Optional image border stroke
                  const ln = findFirstDirectChild(spPr, 'ln');
                  if (ln && !findFirstDirectChild(ln, 'noFill')) {
                    const lnHex = resolveColorNode(findFirstDirectChild(ln, 'solidFill'), themeColors, clrMap, null);
                    if (lnHex) {
                      if (custGeom) traceCustomGeomPath(ctx, custGeom, localBox.x, localBox.y, localBox.w, localBox.h, rawBox.emuW, rawBox.emuH);
                      else tracePresetShapePath(ctx, prst || 'rect', localBox.x, localBox.y, localBox.w, localBox.h, adj);
                      const lw = Math.max(1, emuToX(Number(ln.getAttribute('w') || 12700)) * scaleHint);
                      ctx.strokeStyle = lnHex;
                      ctx.lineWidth = lw;
                      const dashEl = findFirstDirectChild(ln, 'prstDash');
                      if (dashEl) ctx.setLineDash(getDashPattern(dashEl.getAttribute('val'), lw));
                      ctx.stroke();
                    }
                  }
                  ctx.restore();
                }
              }
              return;
            }

            if (name === 'cxnSp') {
              const rawBox = getRawXfrmBox(node);
              if (!rawBox) return;
              const box = applyBoxTransform(rawBox);
              const spPr = getDirectSpPr(node);
              const prstGeom = findFirstDirectChild(spPr, 'prstGeom');
              const custGeom = findFirstDirectChild(spPr, 'custGeom');
              const prst = prstGeom?.getAttribute('prst') || 'line';
              const adj = getAdjustValues(prstGeom);
              const ln = findFirstDirectChild(spPr, 'ln');
              if (ln && findFirstDirectChild(ln, 'noFill')) return;
              const styleEl = findFirstDirectChild(node, 'style');
              const lnRef = findFirstDirectChild(styleEl, 'lnRef');
              const lnFill = findFirstDirectChild(ln, 'solidFill');
              const lnHex =
                resolveColorNode(lnFill, themeColors, clrMap, null) ||
                (lnRef ? resolveColorNode(lnRef, themeColors, clrMap, null) : null) ||
                themeColors[clrMap.tx1] ||
                '#64748B';
              const rawW = Number(ln?.getAttribute('w') || 12700);
              const lnWidth = Math.max(1.2, Math.min(18, emuToX(rawW) * scaleHint));

              ctx.save();
              ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
              if (box.rotDeg) ctx.rotate((box.rotDeg * Math.PI) / 180);
              if (box.flipH || box.flipV) ctx.scale(box.flipH ? -1 : 1, box.flipV ? -1 : 1);

              ctx.strokeStyle = lnHex;
              ctx.lineWidth = lnWidth;
              ctx.lineCap = 'round';
              const dashEl = findFirstDirectChild(ln, 'prstDash');
              if (dashEl) ctx.setLineDash(getDashPattern(dashEl.getAttribute('val'), lnWidth));

              const lx = -box.w / 2;
              const ly = -box.h / 2;
              if (custGeom && traceCustomGeomPath(ctx, custGeom, lx, ly, box.w, box.h, rawBox.emuW, rawBox.emuH)) {
                ctx.stroke();
              } else {
                tracePresetShapePath(ctx, prst, lx, ly, box.w, box.h, adj);
                ctx.stroke();
              }

              ctx.setLineDash([]);
              const headEnd = findFirstDirectChild(ln, 'headEnd');
              const tailEnd = findFirstDirectChild(ln, 'tailEnd');
              drawConnectorMarker(ctx, headEnd, lx, ly, -box.w || -1, -box.h, lnWidth, lnHex);
              drawConnectorMarker(ctx, tailEnd, lx + box.w, ly + box.h, box.w || 1, box.h, lnWidth, lnHex);
              ctx.restore();
              return;
            }

            if (name === 'sp') {
              if (skipPlaceholders && getDirectPlaceholderInfo(node)) return;

              const { layoutPh, masterPh } = resolvePlaceholderParents(node);
              const rawBox =
                getRawXfrmBox(node) ||
                (layoutPh ? getRawXfrmBox(layoutPh) : null) ||
                (masterPh ? getRawXfrmBox(masterPh) : null);
              if (!rawBox) return;

              const box = applyBoxTransform(rawBox);
              const spPr = getDirectSpPr(node);
              const layoutSpPr = layoutPh ? getDirectSpPr(layoutPh) : null;
              const masterSpPr = masterPh ? getDirectSpPr(masterPh) : null;
              const spPrChain = [spPr, layoutSpPr, masterSpPr].filter((x): x is Element => Boolean(x));

              const styleEl =
                findFirstDirectChild(node, 'style') ||
                (layoutPh ? findFirstDirectChild(layoutPh, 'style') : null) ||
                (masterPh ? findFirstDirectChild(masterPh, 'style') : null);

              let custGeom: Element | null = null;
              let prstGeom: Element | null = null;
              for (const sp of spPrChain) {
                if (!custGeom) custGeom = findFirstDirectChild(sp, 'custGeom');
                if (!prstGeom) prstGeom = findFirstDirectChild(sp, 'prstGeom');
                if (custGeom || prstGeom) break;
              }
              const prst = prstGeom?.getAttribute('prst') || 'rect';
              const adj = getAdjustValues(prstGeom);

              const tracePath = () => {
                if (custGeom && traceCustomGeomPath(ctx, custGeom, box.x, box.y, box.w, box.h, rawBox.emuW, rawBox.emuH)) {
                  return {};
                }
                return tracePresetShapePath(ctx, prst, box.x, box.y, box.w, box.h, adj);
              };

              let fillHex: string | null = null;

              ctx.save();
              if (box.rotDeg || box.flipH || box.flipV) {
                ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
                if (box.rotDeg) ctx.rotate((box.rotDeg * Math.PI) / 180);
                if (box.flipH || box.flipV) ctx.scale(box.flipH ? -1 : 1, box.flipV ? -1 : 1);
                ctx.translate(-(box.x + box.w / 2), -(box.y + box.h / 2));
              }

              const isOpenLineShape =
                prst === 'line' ||
                prst === 'straightConnector1' ||
                prst === 'bentConnector2' ||
                prst === 'bentConnector3' ||
                prst === 'curvedConnector2' ||
                prst === 'curvedConnector3' ||
                prst === 'arc' ||
                prst === 'leftBracket' ||
                prst === 'rightBracket';

              if (box.w > 0 || box.h > 0) {
                // Find first explicit fill declaration across slide -> layout -> master
                let explicitFill: Element | null = null;
                let fillSourceLayer: ParsedSlideLayer = layer;
                for (let i = 0; i < spPrChain.length; i++) {
                  const sp = spPrChain[i];
                  const f =
                    findFirstDirectChild(sp, 'noFill') ||
                    findFirstDirectChild(sp, 'solidFill') ||
                    findFirstDirectChild(sp, 'gradFill') ||
                    findFirstDirectChild(sp, 'blipFill') ||
                    findFirstDirectChild(sp, 'pattFill');
                  if (f) {
                    explicitFill = f;
                    fillSourceLayer =
                      sp === layoutSpPr && layoutLayer
                        ? layoutLayer
                        : sp === masterSpPr && masterLayer
                          ? masterLayer
                          : layer;
                    break;
                  }
                }

                const useBgFill = node.getAttribute('useBgFill') === '1';

                if (!isOpenLineShape && box.w > 0 && box.h > 0) {
                  applyOuterShadow(spPr || layoutSpPr || masterSpPr);

                  if (useBgFill) {
                    tracePath();
                    ctx.fillStyle = slideBgColor;
                    ctx.fill();
                    fillHex = slideBgColor;
                  } else if (explicitFill) {
                    if (explicitFill.localName !== 'noFill') {
                      const res = await paintFillElement(explicitFill, fillSourceLayer, box, tracePath);
                      if (res.sampleHex) fillHex = res.sampleHex;
                    }
                  } else if (styleEl) {
                    const fillRef = findFirstDirectChild(styleEl, 'fillRef');
                    const idxVal = Number(fillRef?.getAttribute('idx') || 0);
                    if (fillRef && idxVal > 0) {
                      const phClr = resolveColorNode(fillRef, themeColors, clrMap, null);
                      if (idxVal <= theme.fillStyleLst.length) {
                        const themeLayer: ParsedSlideLayer = { doc: layer.doc, rels: theme.rels };
                        const res = await paintFillElement(theme.fillStyleLst[idxVal - 1], themeLayer, box, tracePath, phClr);
                        if (res.sampleHex) fillHex = res.sampleHex;
                      } else if (phClr) {
                        const info = tracePath();
                        ctx.fillStyle = phClr;
                        ctx.fill(info && info.evenOdd ? 'evenodd' : 'nonzero');
                        fillHex = phClr;
                      }
                    }
                  }
                  clearShadow();
                }

                // Border / line resolution across slide -> layout -> master -> style lnRef
                let ln: Element | null = null;
                for (const sp of spPrChain) {
                  const candidate = findFirstDirectChild(sp, 'ln');
                  if (candidate) {
                    ln = candidate;
                    break;
                  }
                }
                const lnNoFill = ln ? findFirstDirectChild(ln, 'noFill') : null;
                if (ln && !lnNoFill) {
                  const lnSolid = findFirstDirectChild(ln, 'solidFill');
                  const lnGrad = findFirstDirectChild(ln, 'gradFill');
                  const lnRef = findFirstDirectChild(styleEl, 'lnRef');
                  const lnHex =
                    resolveColorNode(lnSolid, themeColors, clrMap, null) ||
                    resolveColorNode(findFirstByLocalName(lnGrad, 'gs'), themeColors, clrMap, null) ||
                    (lnRef && Number(lnRef.getAttribute('idx') || 0) > 0
                      ? resolveColorNode(lnRef, themeColors, clrMap, null)
                      : null);
                  if (lnHex) {
                    tracePath();
                    const rawW = Number(ln.getAttribute('w') || 12700);
                    const lw = Math.max(1, Math.min(20, emuToX(rawW) * scaleHint));
                    ctx.strokeStyle = lnHex;
                    ctx.lineWidth = lw;
                    const dashEl = findFirstDirectChild(ln, 'prstDash');
                    if (dashEl) ctx.setLineDash(getDashPattern(dashEl.getAttribute('val'), lw));
                    ctx.stroke();
                    ctx.setLineDash([]);
                  }
                } else if (!ln && styleEl) {
                  const lnRef = findFirstDirectChild(styleEl, 'lnRef');
                  const lnIdx = Number(lnRef?.getAttribute('idx') || 0);
                  if (lnRef && lnIdx > 0 && lnIdx < 1000) {
                    const phClr = resolveColorNode(lnRef, themeColors, clrMap, null);
                    const themeLn = lnIdx - 1 < theme.lnStyleLst.length ? theme.lnStyleLst[lnIdx - 1] : null;
                    const lnHex = phClr || resolveColorNode(findFirstDirectChild(themeLn, 'solidFill'), themeColors, clrMap, null);
                    if (lnHex) {
                      tracePath();
                      const rawW = Number(themeLn?.getAttribute('w') || 12700);
                      ctx.strokeStyle = lnHex;
                      ctx.lineWidth = Math.max(1, Math.min(12, emuToX(rawW) * scaleHint));
                      ctx.stroke();
                    }
                  }
                }
              }

              if (!skipPlaceholders) {
                drawShapeText(node, layoutPh, masterPh, box, fillHex, scaleHint);
              }
              ctx.restore();
              return;
            }

            if (name === 'graphicFrame') {
              const rawBox = getRawXfrmBox(node);
              if (!rawBox) return;
              const box = applyBoxTransform(rawBox);

              // 1) SmartArt diagrams (pre-rendered drawing*.xml linked in rels)
              const dgmRelIds = findFirstByLocalName(node, 'relIds');
              if (dgmRelIds) {
                const drawingPath = findRelBySuffix(layer.rels, '/diagramDrawing');
                if (drawingPath) {
                  const dgmLayer = await loadLayer(drawingPath);
                  if (dgmLayer) {
                    ctx.save();
                    ctx.translate(box.x, box.y);
                    await renderLayerTree(dgmLayer, false);
                    ctx.restore();
                    return;
                  }
                }
              }

              // 2) Embedded Charts (c:chart)
              const chartRef = findFirstByLocalName(node, 'chart');
              if (chartRef) {
                const cRelId = getRelIdAttr(chartRef, 'id');
                const chartPath = cRelId ? layer.rels.byId.get(cRelId) : null;
                if (chartPath) {
                  const chartFile = findZipEntry(zip, chartPath);
                  if (chartFile) {
                    try {
                      const chartDoc = xmlParser.parseFromString(await chartFile.async('text'), 'application/xml');
                      if (renderEmbeddedChartOnCanvas(ctx, chartDoc, box, theme, clrMap, slideBgColor)) {
                        return;
                      }
                    } catch {
                      // fall through
                    }
                  }
                }
              }

              // 3) Tables (a:tbl) with gridCol widths, row heights, merged cells, borders & styles
              const tbl = findFirstByLocalName(node, 'tbl');
              if (!tbl) return;
              const trNodes = findDirectChildrenByLocalName(tbl, 'tr');
              if (trNodes.length === 0) return;

              const tblPr = findFirstDirectChild(tbl, 'tblPr');
              const firstRowStyle = tblPr?.getAttribute('firstRow') === '1';
              const bandRowStyle = tblPr?.getAttribute('bandRow') === '1';

              const tblGrid = findFirstDirectChild(tbl, 'tblGrid');
              const gridCols = tblGrid
                ? findDirectChildrenByLocalName(tblGrid, 'gridCol').map((gc) => Math.max(1, Number(gc.getAttribute('w') || 1)))
                : [];
              const firstRowCells = findDirectChildrenByLocalName(trNodes[0], 'tc').length;
              const colCount = Math.max(gridCols.length, firstRowCells, 1);
              const totalGridW = gridCols.reduce((a, b) => a + b, 0);
              const colWidths =
                gridCols.length > 0 && totalGridW > 0
                  ? gridCols.map((w) => (w / totalGridW) * box.w)
                  : Array.from({ length: colCount }, () => box.w / colCount);
              const colX: number[] = [];
              let accX = box.x;
              for (let i = 0; i < colWidths.length; i++) {
                colX.push(accX);
                accX += colWidths[i];
              }

              const rawRowHeights = trNodes.map((tr) => Math.max(1, Number(tr.getAttribute('h') || 1)));
              const totalRawH = rawRowHeights.reduce((a, b) => a + b, 0);
              const rowHeights = rawRowHeights.map((rh) => (rh / totalRawH) * box.h);
              const rowY: number[] = [];
              let accY = box.y;
              for (let i = 0; i < rowHeights.length; i++) {
                rowY.push(accY);
                accY += rowHeights[i];
              }

              const headerFill = themeColors[clrMap.accent1] || themeColors.accent1 || '#1E3A8A';
              const bandFill = isDarkHex(slideBgColor) ? 'rgba(255,255,255,0.08)' : '#F1F5F9';

              for (let rIdx = 0; rIdx < trNodes.length; rIdx++) {
                const tcNodes = findDirectChildrenByLocalName(trNodes[rIdx], 'tc');
                for (let cIdx = 0; cIdx < tcNodes.length; cIdx++) {
                  const tc = tcNodes[cIdx];
                  if (tc.getAttribute('hMerge') === '1' || tc.getAttribute('vMerge') === '1') continue;
                  const gridSpan = Math.max(1, Number(tc.getAttribute('gridSpan') || 1));
                  const rowSpan = Math.max(1, Number(tc.getAttribute('rowSpan') || 1));

                  const x = colX[cIdx] ?? box.x + (cIdx * box.w) / Math.max(1, colCount);
                  const y = rowY[rIdx];
                  let cellW = 0;
                  for (let s = 0; s < gridSpan && cIdx + s < colWidths.length; s++) cellW += colWidths[cIdx + s];
                  if (cellW <= 0) cellW = box.w / Math.max(1, colCount);
                  let cellH = 0;
                  for (let s = 0; s < rowSpan && rIdx + s < rowHeights.length; s++) cellH += rowHeights[rIdx + s];
                  if (cellH <= 0) cellH = box.h / trNodes.length;

                  const tcPr = findFirstDirectChild(tc, 'tcPr');
                  const tcNoFill = findFirstDirectChild(tcPr, 'noFill');
                  const tcSolid = findFirstDirectChild(tcPr, 'solidFill');
                  const cellHex = tcNoFill
                    ? null
                    : resolveColorNode(tcSolid, themeColors, clrMap, null) ||
                      (firstRowStyle && rIdx === 0
                        ? headerFill
                        : bandRowStyle && rIdx % 2 === 1
                          ? bandFill
                          : isDarkHex(slideBgColor)
                            ? 'rgba(255,255,255,0.04)'
                            : '#FFFFFF');

                  if (cellHex) {
                    ctx.fillStyle = cellHex;
                    ctx.fillRect(x, y, cellW, cellH);
                  }

                  // Cell borders (lnL, lnR, lnT, lnB)
                  const defaultBorderCol = isDarkHex(slideBgColor) ? 'rgba(255,255,255,0.22)' : '#CBD5E1';
                  const drawBorder = (tag: string, x1: number, y1: number, x2: number, y2: number) => {
                    const bEl = findFirstDirectChild(tcPr, tag);
                    if (bEl && findFirstDirectChild(bEl, 'noFill')) return;
                    const bHex =
                      resolveColorNode(findFirstDirectChild(bEl, 'solidFill'), themeColors, clrMap, null) ||
                      defaultBorderCol;
                    ctx.strokeStyle = bHex;
                    ctx.lineWidth = bEl ? Math.max(0.8, emuToX(Number(bEl.getAttribute('w') || 12700))) : 0.9;
                    ctx.beginPath();
                    ctx.moveTo(x1, y1);
                    ctx.lineTo(x2, y2);
                    ctx.stroke();
                  };
                  drawBorder('lnT', x, y, x + cellW, y);
                  drawBorder('lnB', x, y + cellH, x + cellW, y + cellH);
                  drawBorder('lnL', x, y, x, y + cellH);
                  drawBorder('lnR', x + cellW, y, x + cellW, y + cellH);

                  // Cell text with real alignment/color/font size
                  const txBody = findFirstDirectChild(tc, 'txBody');
                  const cellParas = txBody ? findDirectChildrenByLocalName(txBody, 'p') : [];
                  if (cellParas.length > 0) {
                    const vAnchor = tcPr?.getAttribute('anchor') || 'ctr';
                    const effectiveBg = cellHex || slideBgColor;
                    const fallbackTextColor = isDarkHex(effectiveBg) ? '#F8FAFC' : '#0F172A';
                    const renderedLines: Array<{ text: string; font: string; color: string; align: string; lh: number }> = [];

                    for (const cp of cellParas) {
                      const cpPr = findFirstDirectChild(cp, 'pPr');
                      const cAlign = cpPr?.getAttribute('algn') || 'l';
                      let cFontPt = rIdx === 0 ? 13 : 12;
                      let cBold = firstRowStyle && rIdx === 0;
                      let cColor = fallbackTextColor;
                      let txt = '';
                      for (const r of findDirectChildrenByLocalName(cp, 'r')) {
                        const tEl = findFirstDirectChild(r, 't');
                        txt += tEl?.textContent || '';
                        const rPr = findFirstDirectChild(r, 'rPr');
                        if (rPr && tEl?.textContent?.trim()) {
                          const sz = Number(rPr.getAttribute('sz'));
                          if (Number.isFinite(sz) && sz > 0) cFontPt = sz / 100;
                          if (rPr.getAttribute('b') === '1') cBold = true;
                          else if (rPr.getAttribute('b') === '0') cBold = false;
                          const cRes = resolveColorNode(findFirstDirectChild(rPr, 'solidFill'), themeColors, clrMap, null);
                          if (cRes) cColor = cRes;
                        }
                      }
                      const clean = txt.trim();
                      if (!clean) continue;
                      const px = Math.max(9, Math.min(28, cFontPt * ptScale));
                      const font = `${cBold ? '700' : '400'} ${px}px ${resolveFontFamily('+mn-lt', theme)}`;
                      ctx.font = font;
                      const wrapped = wrapTextLines(ctx, clean, Math.max(16, cellW - 14));
                      for (const wl of wrapped) {
                        renderedLines.push({ text: wl, font, color: cColor, align: cAlign, lh: px * 1.24 });
                      }
                    }

                    if (renderedLines.length > 0) {
                      const totH = renderedLines.reduce((a, l) => a + l.lh, 0);
                      let cy =
                        vAnchor === 'ctr'
                          ? y + Math.max(4, (cellH - totH) / 2)
                          : vAnchor === 'b'
                            ? y + Math.max(4, cellH - totH - 4)
                            : y + 5;
                      ctx.save();
                      ctx.beginPath();
                      ctx.rect(x + 2, y + 2, Math.max(1, cellW - 4), Math.max(1, cellH - 4));
                      ctx.clip();
                      ctx.textBaseline = 'top';
                      for (const rl of renderedLines) {
                        ctx.font = rl.font;
                        ctx.fillStyle = rl.color;
                        if (rl.align === 'ctr') {
                          ctx.textAlign = 'center';
                          ctx.fillText(rl.text, x + cellW / 2, cy);
                        } else if (rl.align === 'r') {
                          ctx.textAlign = 'right';
                          ctx.fillText(rl.text, x + cellW - 7, cy);
                        } else {
                          ctx.textAlign = 'left';
                          ctx.fillText(rl.text, x + 7, cy);
                        }
                        cy += rl.lh;
                      }
                      ctx.restore();
                    }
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

interface ParsedExcelCell {
  text: string;
  isNumeric: boolean;
  isBold: boolean;
  bgHex?: string;
}

interface ParsedExcelSheet {
  name: string;
  rows: ParsedExcelCell[][];
  maxCols: number;
  colWidths: number[];
}

function colRefToIndex(colLetters: string): number {
  let idx = 0;
  const upper = colLetters.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    const code = upper.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      idx = idx * 26 + (code - 64);
    }
  }
  return Math.max(0, idx - 1);
}

function indexToColLetter(idx: number): string {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function formatExcelSerialDate(serial: number): string {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2958465) return String(serial);
  // Excel 1900 date epoch (compensating for 1900 leap-year bug)
  const utcDays = Math.floor(serial) - 25569;
  const date = new Date(utcDays * 86400 * 1000);
  if (Number.isNaN(date.getTime())) return String(serial);
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = date.getUTCFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function formatExcelNumeric(raw: string, numFmtCode: string | null, numFmtId: number): string {
  const num = Number(raw);
  if (!Number.isFinite(num)) return raw;

  const isBuiltinDate =
    (numFmtId >= 14 && numFmtId <= 22) ||
    (numFmtId >= 45 && numFmtId <= 47);
  const codeLower = (numFmtCode || '').replace(/"[^"]*"/g, '').toLowerCase();
  const looksLikeDate =
    isBuiltinDate ||
    (/[ymd]/.test(codeLower) && !/[#0]/.test(codeLower) && !codeLower.includes('general'));

  if (looksLikeDate && num >= 1 && num <= 2958465) {
    return formatExcelSerialDate(num);
  }

  const isPercent = numFmtId === 9 || numFmtId === 10 || codeLower.includes('%');
  if (isPercent) {
    const pct = Math.round(num * 10000) / 100;
    return `${pct}%`;
  }

  if (Number.isInteger(num)) {
    return Math.abs(num) >= 1000 ? num.toLocaleString('id-ID') : String(num);
  }

  const rounded = Math.round(num * 1_000_000) / 1_000_000;
  return Math.abs(rounded) >= 1000
    ? rounded.toLocaleString('id-ID', { maximumFractionDigits: 4 })
    : String(rounded);
}

function renderExcelSheetsToPages(
  sheets: ParsedExcelSheet[],
  title: string,
  onProgress?: (status: string) => void,
): ParsedDocumentResult {
  const nonEmptySheets = sheets.filter((s) => s.rows.length > 0 && s.maxCols > 0);
  if (nonEmptySheets.length === 0) {
    throw new Error('File Excel tidak memiliki isi sel yang dapat ditampilkan.');
  }

  const lowSpec = isLowSpecDevice();
  const pageW = lowSpec ? 1080 : 1280;
  const pageH = lowSpec ? 608 : 720;
  const padX = 28;
  const headerH = 52;
  const footerH = 30;
  const colHeadH = 26;
  const rowNumW = 46;
  const rowH = 30;
  const maxRowsPerPage = Math.max(8, Math.floor((pageH - headerH - footerH - colHeadH - 12) / rowH));
  const tableAvailW = pageW - padX * 2 - rowNumW;
  const pages: string[] = [];

  for (let sIdx = 0; sIdx < nonEmptySheets.length; sIdx++) {
    if (pages.length >= MAX_PAGES) break;
    const sheet = nonEmptySheets[sIdx];
    onProgress?.(`Menyusun sheet "${sheet.name}"...`);

    const safeMaxCols = Math.min(sheet.maxCols, 40);
    // Compute visual pixel width per column bounded cleanly for legibility
    const measuredColWidths: number[] = [];
    for (let c = 0; c < safeMaxCols; c++) {
      let maxLen = 4;
      for (let r = 0; r < Math.min(sheet.rows.length, 80); r++) {
        const txt = sheet.rows[r]?.[c]?.text || '';
        if (txt.length > maxLen) maxLen = txt.length;
      }
      const hint = sheet.colWidths[c] ? sheet.colWidths[c] * 7.5 : 0;
      const estimated = Math.max(88, Math.min(240, Math.max(hint, maxLen * 7.5 + 22)));
      measuredColWidths.push(estimated);
    }

    // Group columns into horizontal chunks so each page stays crisp and readable
    const colChunks: Array<{ startCol: number; endCol: number; widths: number[] }> = [];
    let cCursor = 0;
    while (cCursor < safeMaxCols) {
      let usedW = 0;
      const startCol = cCursor;
      const chunkWidths: number[] = [];
      while (cCursor < safeMaxCols) {
        const w = measuredColWidths[cCursor];
        if (chunkWidths.length > 0 && (usedW + w > tableAvailW || chunkWidths.length >= 9)) {
          break;
        }
        chunkWidths.push(Math.min(w, tableAvailW));
        usedW += w;
        cCursor++;
      }
      // Expand chunk widths proportionally if fewer columns leave extra space
      const totalChunkW = chunkWidths.reduce((a, b) => a + b, 0);
      const scaleUp = totalChunkW > 0 && totalChunkW < tableAvailW ? Math.min(1.85, tableAvailW / totalChunkW) : 1;
      const finalWidths = chunkWidths.map((w) => Math.floor(w * scaleUp));
      // Trim last column if rounding slightly exceeded
      const sumW = finalWidths.reduce((a, b) => a + b, 0);
      if (sumW > tableAvailW && finalWidths.length > 0) {
        finalWidths[finalWidths.length - 1] -= sumW - tableAvailW;
      }
      colChunks.push({ startCol, endCol: cCursor - 1, widths: finalWidths });
    }

    const totalRowPages = Math.ceil(sheet.rows.length / maxRowsPerPage);
    for (let rPage = 0; rPage < totalRowPages; rPage++) {
      if (pages.length >= MAX_PAGES) break;
      const rowStart = rPage * maxRowsPerPage;
      const rowEnd = Math.min(sheet.rows.length, rowStart + maxRowsPerPage);

      for (let chunkIdx = 0; chunkIdx < colChunks.length; chunkIdx++) {
        if (pages.length >= MAX_PAGES) break;
        const chunk = colChunks[chunkIdx];
        const canvas = document.createElement('canvas');
        canvas.width = pageW;
        canvas.height = pageH;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Gagal menyiapkan kanvas Excel.');

        try {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, pageW, pageH);

          // Top spreadsheet header bar
          ctx.fillStyle = '#ECFDF5';
          ctx.fillRect(0, 0, pageW, headerH);
          ctx.strokeStyle = '#A7F3D0';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(0, headerH);
          ctx.lineTo(pageW, headerH);
          ctx.stroke();

          ctx.fillStyle = '#065F46';
          ctx.font = '700 17px "Plus Jakarta Sans", sans-serif';
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'left';
          ctx.fillText(title.slice(0, 52), padX, headerH / 2);

          const colRangeLabel =
            colChunks.length > 1
              ? ` · Kolom ${indexToColLetter(chunk.startCol)}–${indexToColLetter(chunk.endCol)}`
              : '';
          const sheetTag = `${sheet.name}${colRangeLabel}`;
          ctx.font = '600 13px "Plus Jakarta Sans", sans-serif';
          ctx.textAlign = 'right';
          ctx.fillStyle = '#047857';
          ctx.fillText(sheetTag, pageW - padX, headerH / 2);

          const gridTop = headerH + 8;
          const totalGridW = rowNumW + chunk.widths.reduce((a, b) => a + b, 0);

          // Column header row (A, B, C...)
          ctx.fillStyle = '#F1F5F9';
          ctx.fillRect(padX, gridTop, totalGridW, colHeadH);
          ctx.strokeStyle = '#CBD5E1';
          ctx.lineWidth = 1;
          ctx.strokeRect(padX, gridTop, rowNumW, colHeadH);

          let curX = padX + rowNumW;
          for (let i = 0; i < chunk.widths.length; i++) {
            const cw = chunk.widths[i];
            const colLetter = indexToColLetter(chunk.startCol + i);
            ctx.fillStyle = '#F1F5F9';
            ctx.fillRect(curX, gridTop, cw, colHeadH);
            ctx.strokeStyle = '#CBD5E1';
            ctx.strokeRect(curX, gridTop, cw, colHeadH);

            ctx.fillStyle = '#475569';
            ctx.font = '700 12px "Plus Jakarta Sans", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(colLetter, curX + cw / 2, gridTop + colHeadH / 2);
            curX += cw;
          }

          // Data rows
          for (let r = rowStart; r < rowEnd; r++) {
            const y = gridTop + colHeadH + (r - rowStart) * rowH;
            const rowCells = sheet.rows[r] || [];
            const isHeaderRow = r === 0;

            // Row index gutter
            ctx.fillStyle = '#F8FAFC';
            ctx.fillRect(padX, y, rowNumW, rowH);
            ctx.strokeStyle = '#CBD5E1';
            ctx.strokeRect(padX, y, rowNumW, rowH);

            ctx.fillStyle = '#64748B';
            ctx.font = '500 12px "Plus Jakarta Sans", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(String(r + 1), padX + rowNumW / 2, y + rowH / 2);

            let cellX = padX + rowNumW;
            for (let i = 0; i < chunk.widths.length; i++) {
              const colIdx = chunk.startCol + i;
              const cw = chunk.widths[i];
              const cell = rowCells[colIdx];

              ctx.fillStyle = cell?.bgHex || (isHeaderRow ? '#F1F5F9' : r % 2 === 1 ? '#FFFFFF' : '#F8FAFC');
              ctx.fillRect(cellX, y, cw, rowH);
              ctx.strokeStyle = '#CBD5E1';
              ctx.strokeRect(cellX, y, cw, rowH);

              if (cell && cell.text) {
                ctx.save();
                ctx.beginPath();
                ctx.rect(cellX + 5, y + 2, Math.max(4, cw - 10), rowH - 4);
                ctx.clip();

                const bold = isHeaderRow || cell.isBold;
                ctx.fillStyle = isHeaderRow ? '#0F172A' : '#1E293B';
                ctx.font = `${bold ? '700' : '400'} 13px "Plus Jakarta Sans", sans-serif`;
                ctx.textBaseline = 'middle';

                const maxTextW = Math.max(8, cw - 14);
                let display = cell.text.replace(/\s+/g, ' ').trim();
                if (ctx.measureText(display).width > maxTextW) {
                  while (display.length > 1 && ctx.measureText(`${display}…`).width > maxTextW) {
                    display = display.slice(0, -1);
                  }
                  display = `${display}…`;
                }

                if (cell.isNumeric && !isHeaderRow) {
                  ctx.textAlign = 'right';
                  ctx.fillText(display, cellX + cw - 7, y + rowH / 2);
                } else {
                  ctx.textAlign = 'left';
                  ctx.fillText(display, cellX + 7, y + rowH / 2);
                }
                ctx.restore();
              }

              cellX += cw;
            }
          }

          // Footer note
          ctx.fillStyle = '#64748B';
          ctx.font = '500 12px "Plus Jakarta Sans", sans-serif';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(
            `Baris ${rowStart + 1}–${rowEnd} dari ${sheet.rows.length}`,
            padX,
            pageH - footerH / 2,
          );
          ctx.textAlign = 'right';
          ctx.fillText(`Slide ${pages.length + 1}`, pageW - padX, pageH - footerH / 2);

          pages.push(canvasToCompactDataUrl(canvas, 0.86));
        } finally {
          releaseCanvas(canvas);
        }
      }
    }
  }

  return {
    title,
    fileType: 'xlsx',
    aspectRatio: pageW / pageH,
    pages,
  };
}

async function parseXlsxToPages(
  arrayBuffer: ArrayBuffer,
  title: string,
  onProgress?: (status: string) => void,
): Promise<ParsedDocumentResult> {
  onProgress?.('Membaca file Excel (.xlsx)...');
  const zip = await JSZip.loadAsync(arrayBuffer);
  const xmlParser = new DOMParser();

  // 1. Parse sharedStrings.xml
  const sharedStrings: string[] = [];
  const ssFile = findZipEntry(zip, 'xl/sharedStrings.xml');
  if (ssFile) {
    try {
      const ssDoc = xmlParser.parseFromString(await ssFile.async('text'), 'application/xml');
      const siNodes = ssDoc.getElementsByTagName('*');
      for (let i = 0; i < siNodes.length; i++) {
        if (siNodes[i].localName !== 'si') continue;
        const tNodes = siNodes[i].getElementsByTagName('*');
        let text = '';
        for (let j = 0; j < tNodes.length; j++) {
          if (tNodes[j].localName === 't') {
            text += tNodes[j].textContent || '';
          }
        }
        sharedStrings.push(text);
      }
    } catch {
      // ignore malformed sharedStrings
    }
  }

  // 2. Parse styles.xml for basic date/percent number formats & bold fonts
  const numFmtMap = new Map<number, string>();
  const cellXfs: Array<{ numFmtId: number; fontId: number }> = [];
  const boldFontIds = new Set<number>();
  const stylesFile = findZipEntry(zip, 'xl/styles.xml');
  if (stylesFile) {
    try {
      const stylesDoc = xmlParser.parseFromString(await stylesFile.async('text'), 'application/xml');
      const all = stylesDoc.getElementsByTagName('*');
      let fontIdx = 0;
      for (let i = 0; i < all.length; i++) {
        const el = all[i];
        if (el.localName === 'numFmt') {
          const id = Number(el.getAttribute('numFmtId'));
          const code = el.getAttribute('formatCode') || '';
          if (Number.isFinite(id)) numFmtMap.set(id, code);
        } else if (el.localName === 'font' && el.parentElement?.localName === 'fonts') {
          if (findDirectChildrenByLocalName(el, 'b').length > 0) {
            boldFontIds.add(fontIdx);
          }
          fontIdx++;
        } else if (el.localName === 'xf' && el.parentElement?.localName === 'cellXfs') {
          const numFmtId = Number(el.getAttribute('numFmtId') || 0);
          const fontId = Number(el.getAttribute('fontId') || 0);
          cellXfs.push({
            numFmtId: Number.isFinite(numFmtId) ? numFmtId : 0,
            fontId: Number.isFinite(fontId) ? fontId : 0,
          });
        }
      }
    } catch {
      // ignore styles parsing errors
    }
  }

  // 3. Resolve ordered sheets via workbook.xml + workbook.xml.rels
  const wbRels = await parseZipRels(zip, xmlParser, 'xl/_rels/workbook.xml.rels', 'xl');
  const orderedSheets: Array<{ name: string; path: string }> = [];
  const wbFile = findZipEntry(zip, 'xl/workbook.xml');
  if (wbFile) {
    try {
      const wbDoc = xmlParser.parseFromString(await wbFile.async('text'), 'application/xml');
      const nodes = wbDoc.getElementsByTagName('*');
      for (let i = 0; i < nodes.length; i++) {
        if (nodes[i].localName !== 'sheet') continue;
        const name = nodes[i].getAttribute('name') || `Sheet ${orderedSheets.length + 1}`;
        const rId =
          nodes[i].getAttribute('r:id') ||
          nodes[i].getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
        const target = rId ? wbRels.byId.get(rId) : null;
        if (target && findZipEntry(zip, target)) {
          orderedSheets.push({ name, path: target });
        }
      }
    } catch {
      // fallback below
    }
  }

  if (orderedSheets.length === 0) {
    const sheetKeys = Object.keys(zip.files)
      .filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(p))
      .sort((a, b) => {
        const na = Number(a.match(/sheet(\d+)\.xml/i)?.[1] || 0);
        const nb = Number(b.match(/sheet(\d+)\.xml/i)?.[1] || 0);
        return na - nb;
      });
    sheetKeys.forEach((p, idx) => orderedSheets.push({ name: `Sheet ${idx + 1}`, path: p }));
  }

  const parsedSheets: ParsedExcelSheet[] = [];
  for (const sheetInfo of orderedSheets.slice(0, 12)) {
    const sheetFile = findZipEntry(zip, sheetInfo.path);
    if (!sheetFile) continue;
    const sheetDoc = xmlParser.parseFromString(await sheetFile.async('text'), 'application/xml');

    const colWidths: number[] = [];
    const colNodes = sheetDoc.getElementsByTagName('*');
    for (let i = 0; i < colNodes.length; i++) {
      if (colNodes[i].localName !== 'col') continue;
      const min = Number(colNodes[i].getAttribute('min') || 1);
      const max = Number(colNodes[i].getAttribute('max') || min);
      const w = Number(colNodes[i].getAttribute('width') || 0);
      if (Number.isFinite(w) && w > 0) {
        for (let c = Math.max(1, min); c <= Math.min(40, max); c++) {
          colWidths[c - 1] = w;
        }
      }
    }

    const rowMap = new Map<number, ParsedExcelCell[]>();
    let maxRowIdx = -1;
    let maxColIdx = -1;

    const rowNodes = sheetDoc.getElementsByTagName('*');
    let sequentialRow = 0;
    for (let i = 0; i < rowNodes.length; i++) {
      if (rowNodes[i].localName !== 'row') continue;
      const rAttr = Number(rowNodes[i].getAttribute('r'));
      const rowIdx = Number.isFinite(rAttr) && rAttr > 0 ? rAttr - 1 : sequentialRow;
      sequentialRow = rowIdx + 1;
      if (rowIdx > 1200) continue; // cap huge sheets sensibly

      const rowArr: ParsedExcelCell[] = rowMap.get(rowIdx) || [];
      let sequentialCol = 0;

      for (const cellEl of findDirectChildrenByLocalName(rowNodes[i], 'c')) {
        const ref = cellEl.getAttribute('r') || '';
        const refMatch = /^([A-Za-z]+)(\d+)$/.exec(ref);
        const colIdx = refMatch ? colRefToIndex(refMatch[1]) : sequentialCol;
        sequentialCol = colIdx + 1;
        if (colIdx >= 40) continue;

        const t = cellEl.getAttribute('t') || 'n';
        const styleIdx = Number(cellEl.getAttribute('s') || -1);
        const xf = styleIdx >= 0 ? cellXfs[styleIdx] : undefined;
        const isBold = xf ? boldFontIds.has(xf.fontId) : false;

        let text = '';
        let isNumeric = false;

        if (t === 's') {
          const vEl = findDirectChildrenByLocalName(cellEl, 'v')[0];
          const ssIdx = Number(vEl?.textContent || -1);
          text = Number.isInteger(ssIdx) && ssIdx >= 0 ? (sharedStrings[ssIdx] ?? '') : '';
        } else if (t === 'inlineStr') {
          const isEl = findDirectChildrenByLocalName(cellEl, 'is')[0];
          text = isEl?.textContent || '';
        } else if (t === 'b') {
          const vEl = findDirectChildrenByLocalName(cellEl, 'v')[0];
          text = vEl?.textContent === '1' ? 'TRUE' : 'FALSE';
        } else if (t === 'str' || t === 'e') {
          const vEl = findDirectChildrenByLocalName(cellEl, 'v')[0];
          text = vEl?.textContent || '';
        } else {
          const vEl = findDirectChildrenByLocalName(cellEl, 'v')[0];
          const rawVal = (vEl?.textContent || '').trim();
          if (rawVal) {
            const numFmtId = xf?.numFmtId ?? 0;
            const numFmtCode = numFmtMap.get(numFmtId) || null;
            text = formatExcelNumeric(rawVal, numFmtCode, numFmtId);
            isNumeric = !text.includes('/') || /^[0-9.,%-]+$/.test(text);
          }
        }

        if (text.trim()) {
          rowArr[colIdx] = { text: text.trim(), isNumeric, isBold };
          if (rowIdx > maxRowIdx) maxRowIdx = rowIdx;
          if (colIdx > maxColIdx) maxColIdx = colIdx;
        }
      }

      if (rowArr.length > 0) {
        rowMap.set(rowIdx, rowArr);
      }
    }

    if (maxRowIdx >= 0 && maxColIdx >= 0) {
      const compactRows: ParsedExcelCell[][] = [];
      for (let r = 0; r <= maxRowIdx; r++) {
        const existing = rowMap.get(r);
        if (existing) {
          compactRows.push(existing);
        } else if (compactRows.length > 0) {
          compactRows.push([]);
        }
      }
      // Trim trailing blank rows
      while (compactRows.length > 0 && compactRows[compactRows.length - 1].every((c) => !c || !c.text)) {
        compactRows.pop();
      }
      if (compactRows.length > 0) {
        parsedSheets.push({
          name: sheetInfo.name,
          rows: compactRows,
          maxCols: maxColIdx + 1,
          colWidths,
        });
      }
    }
  }

  return renderExcelSheetsToPages(parsedSheets, title, onProgress);
}

function parseDelimitedText(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/, 1)[0] || '';
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const semiCount = (firstLine.match(/;/g) || []).length;
  const commaCount = (firstLine.match(/,/g) || []).length;
  const delimiter = tabCount >= semiCount && tabCount >= commaCount && tabCount > 0
    ? '\t'
    : semiCount > commaCount
      ? ';'
      : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
      cell = '';
      if (rows.length >= 1200) break;
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((v) => v.length > 0)) rows.push(row);
  }
  return rows;
}

function parseTextSpreadsheetToPages(
  rawText: string,
  title: string,
  onProgress?: (status: string) => void,
): ParsedDocumentResult {
  onProgress?.('Membaca data tabel Excel / CSV...');
  const trimmed = rawText.trim();
  const sheets: ParsedExcelSheet[] = [];

  if (/<\s*(table|tr|html)/i.test(trimmed)) {
    const doc = new DOMParser().parseFromString(trimmed, 'text/html');
    const tables = Array.from(doc.querySelectorAll('table'));
    tables.slice(0, 6).forEach((tbl, tIdx) => {
      const rows: ParsedExcelCell[][] = [];
      let maxCols = 0;
      tbl.querySelectorAll('tr').forEach((tr) => {
        if (rows.length >= 1200) return;
        const cells = Array.from(tr.querySelectorAll('th, td')).slice(0, 40).map((td) => {
          const text = (td.textContent || '').replace(/\s+/g, ' ').trim();
          const isNumeric = Boolean(text) && /^-?[0-9.,]+%?$/.test(text);
          return { text, isNumeric, isBold: td.tagName.toLowerCase() === 'th' };
        });
        if (cells.some((c) => c.text)) {
          rows.push(cells);
          if (cells.length > maxCols) maxCols = cells.length;
        }
      });
      if (rows.length > 0) {
        sheets.push({ name: `Sheet ${tIdx + 1}`, rows, maxCols, colWidths: [] });
      }
    });
  } else if (/<\s*Workbook/i.test(trimmed) || /<\s*Worksheet/i.test(trimmed)) {
    const xmlDoc = new DOMParser().parseFromString(trimmed, 'application/xml');
    const wsNodes = xmlDoc.getElementsByTagName('*');
    for (let i = 0; i < wsNodes.length; i++) {
      if (wsNodes[i].localName !== 'Worksheet') continue;
      const wsName = wsNodes[i].getAttribute('ss:Name') || wsNodes[i].getAttribute('Name') || `Sheet ${sheets.length + 1}`;
      const rows: ParsedExcelCell[][] = [];
      let maxCols = 0;
      const trNodes = wsNodes[i].getElementsByTagName('*');
      for (let r = 0; r < trNodes.length; r++) {
        if (trNodes[r].localName !== 'Row' || rows.length >= 1200) continue;
        const rowCells: ParsedExcelCell[] = [];
        let colCursor = 0;
        for (const cNode of findDirectChildrenByLocalName(trNodes[r], 'Cell')) {
          const idxAttr = Number(cNode.getAttribute('ss:Index') || cNode.getAttribute('Index'));
          if (Number.isFinite(idxAttr) && idxAttr > 0) colCursor = idxAttr - 1;
          if (colCursor >= 40) break;
          const dataEl = findFirstByLocalName(cNode, 'Data');
          const text = (dataEl?.textContent || cNode.textContent || '').trim();
          const typeAttr = (dataEl?.getAttribute('ss:Type') || dataEl?.getAttribute('Type') || '').toLowerCase();
          rowCells[colCursor] = {
            text,
            isNumeric: typeAttr === 'number' || /^-?[0-9.,]+%?$/.test(text),
            isBold: false,
          };
          colCursor++;
          if (colCursor > maxCols) maxCols = colCursor;
        }
        if (rowCells.some((c) => c?.text)) rows.push(rowCells);
      }
      if (rows.length > 0) {
        sheets.push({ name: wsName, rows, maxCols, colWidths: [] });
      }
    }
  } else {
    const rawRows = parseDelimitedText(trimmed);
    const maxCols = rawRows.reduce((m, r) => Math.max(m, r.length), 0);
    const rows: ParsedExcelCell[][] = rawRows.map((r) =>
      r.slice(0, 40).map((text) => ({
        text,
        isNumeric: Boolean(text) && /^-?[0-9.,]+%?$/.test(text),
        isBold: false,
      })),
    );
    if (rows.length > 0) {
      sheets.push({ name: 'Data', rows, maxCols: Math.min(40, maxCols), colWidths: [] });
    }
  }

  return renderExcelSheetsToPages(sheets, title, onProgress);
}

export async function parseProjectDocumentFile(
  file: File,
  onProgress?: (status: string) => void,
): Promise<ParsedDocumentResult> {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error('Ukuran file terlalu besar (maksimal 25 MB).');
  }

  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  if (ext === 'doc') {
    throw new Error(
      `Format .doc versi lama belum didukung langsung di browser. Simpan file sebagai .docx atau .pdf lalu unggah kembali.`,
    );
  }

  const buffer = await file.arrayBuffer();
  const cleanTitle = file.name.slice(0, 80) || 'Dokumen Rapat';

  const head = new Uint8Array(buffer.slice(0, 8));
  const isZipArchive = head.length >= 2 && head[0] === 0x50 && head[1] === 0x4b;
  const isOle2Binary =
    head.length >= 4 && head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0;

  if (ext === 'ppt') {
    if (isZipArchive) {
      return parsePptxToPages(buffer, cleanTitle, onProgress);
    }
    throw new Error(
      'File .ppt (format biner 97–2003) belum bisa dibaca langsung di browser. Di PowerPoint 2013, silakan klik File → Save As → pilih PowerPoint Presentation (.pptx) atau PDF (.pdf), lalu unggah kembali.',
    );
  }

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
    ext === 'pptm' ||
    ext === 'ppsx' ||
    ext === 'potx' ||
    file.type === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    file.type === 'application/vnd.openxmlformats-officedocument.presentationml.slideshow' ||
    file.type === 'application/vnd.openxmlformats-officedocument.presentationml.template' ||
    file.type === 'application/vnd.ms-powerpoint.presentation.macroEnabled.12'
  ) {
    if (isOle2Binary) {
      throw new Error(
        'File PowerPoint ini memakai format biner lama atau terenkripsi password. Di PowerPoint 2013, simpan ulang sebagai .pptx tanpa password atau .pdf.',
      );
    }
    return parsePptxToPages(buffer, cleanTitle, onProgress);
  }
  if (
    ext === 'xlsx' ||
    file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ) {
    return parseXlsxToPages(buffer, cleanTitle, onProgress);
  }
  if (ext === 'csv' || file.type === 'text/csv') {
    const text = new TextDecoder('utf-8').decode(buffer);
    return parseTextSpreadsheetToPages(text, cleanTitle, onProgress);
  }
  if (ext === 'xls' || file.type === 'application/vnd.ms-excel') {
    const head = new Uint8Array(buffer.slice(0, 8));
    const isOle2Binary =
      head.length >= 4 && head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0;
    const isZip = head.length >= 2 && head[0] === 0x50 && head[1] === 0x4b;
    if (isZip) {
      return parseXlsxToPages(buffer, cleanTitle, onProgress);
    }
    if (isOle2Binary) {
      throw new Error(
        'Format .xls biner versi lama belum didukung langsung di browser. Simpan file sebagai .xlsx, .csv, atau .pdf lalu unggah kembali.',
      );
    }
    const text = new TextDecoder('utf-8').decode(buffer);
    return parseTextSpreadsheetToPages(text, cleanTitle, onProgress);
  }

  if (ext === 'html' || ext === 'htm' || file.type === 'text/html') {
    const MAX_HTML_BYTES = 5 * 1024 * 1024;
    if (buffer.byteLength > MAX_HTML_BYTES) {
      throw new Error('Ukuran file HTML terlalu besar (maksimal 5 MB).');
    }
    const rawHtml = new TextDecoder('utf-8').decode(buffer);
    return parseHtmlToPages(rawHtml, cleanTitle, onProgress);
  }

  throw new Error(
    'Format file belum didukung. Gunakan file PDF (.pdf), Word (.docx), Excel (.xlsx / .csv), PowerPoint (.pptx), atau HTML (.html).',
  );
}

const BLOCKED_HTML_TAGS = new Set([
  'script',
  'noscript',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'base',
  'meta',
  'link',
  'form',
  'audio',
  'video',
  'canvas',
  'portal',
  'textarea',
]);

function sanitizeCssText(rawCss: string): string {
  return rawCss
    .replace(/@import[^;]*;?/gi, '')
    .replace(/@font-face\s*\{[^}]*\}/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/behavior\s*:[^;}]*/gi, '')
    .replace(/-moz-binding\s*:[^;}]*/gi, '')
    .replace(/url\s*\(\s*['"]?\s*(?!data:image\/(?:png|jpeg|jpg|gif|webp);base64,)[^)]*\)/gi, 'none');
}

function sanitizeInlineStyle(rawStyle: string): string {
  return sanitizeCssText(rawStyle)
    .replace(/position\s*:\s*fixed/gi, 'position: relative');
}

function sanitizeHtmlElement(root: Element): void {
  const toRemove: Element[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  let node = walker.nextNode();
  while (node) {
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (BLOCKED_HTML_TAGS.has(tag)) {
      toRemove.push(el);
      node = walker.nextNode();
      continue;
    }
    if (tag === 'input') {
      const inputType = (el.getAttribute('type') || '').toLowerCase();
      if (inputType === 'password' || inputType === 'file' || inputType === 'hidden') {
        toRemove.push(el);
        node = walker.nextNode();
        continue;
      }
    }
    if (tag === 'style') {
      el.textContent = sanitizeCssText(el.textContent || '');
    }
    const attrs = Array.from(el.attributes);
    for (const attr of attrs) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim();
      if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction' || name === 'action' || name === 'ping') {
        el.removeAttribute(attr.name);
        continue;
      }
      if (name === 'style') {
        el.setAttribute('style', sanitizeInlineStyle(val));
        continue;
      }
      if (name === 'src' || name === 'poster' || name === 'background') {
        const isSafeDataImage = /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(val);
        if (!isSafeDataImage) {
          el.removeAttribute(attr.name);
        }
        continue;
      }
      if (name === 'href' || name === 'xlink:href') {
        if (!val.startsWith('#')) {
          el.removeAttribute(attr.name);
        }
        continue;
      }
    }
    node = walker.nextNode();
  }
  for (const el of toRemove) {
    el.remove();
  }
}

function estimateHtmlElementHeight(el: Element): number {
  const tag = el.tagName.toLowerCase();
  const textLen = (el.textContent || '').trim().length;
  if (tag === 'h1') return Math.max(60, Math.ceil(textLen / 38) * 44 + 28);
  if (tag === 'h2') return Math.max(48, Math.ceil(textLen / 46) * 34 + 22);
  if (tag === 'h3' || tag === 'h4') return Math.max(38, Math.ceil(textLen / 56) * 28 + 18);
  if (tag === 'table') {
    const rows = el.querySelectorAll('tr').length;
    return Math.max(60, rows * 38 + 24);
  }
  if (tag === 'ul' || tag === 'ol') {
    const items = el.querySelectorAll('li').length;
    return Math.max(44, items * 30 + Math.ceil(textLen / 90) * 18 + 16);
  }
  if (tag === 'pre') {
    const lines = (el.textContent || '').split(/\r?\n/).length;
    return Math.max(50, lines * 22 + 28);
  }
  if (tag === 'hr') return 26;
  if (tag === 'img') return 260;
  return Math.max(30, Math.ceil(textLen / 95) * 24 + 18);
}

async function renderHtmlPageViaForeignObject(
  stylesCss: string,
  bodyBg: string,
  innerXhtml: string,
  pageW: number,
  pageH: number,
  pageNum: number,
  totalPages: number,
): Promise<string> {
  const footerXhtml =
    totalPages > 1
      ? `<div style="position:absolute;bottom:14px;right:28px;font-size:12px;color:#64748b;font-family:'Plus Jakarta Sans',system-ui,sans-serif;">${pageNum} / ${totalPages}</div>`
      : '';
  const safeCss = stylesCss.replace(/]]>/g, '');
  const wrapperXhtml =
    `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${pageW}px;height:${pageH}px;box-sizing:border-box;overflow:hidden;position:relative;padding:36px 44px;background:${bodyBg};color:#0f172a;font-family:'Plus Jakarta Sans',system-ui,-apple-system,sans-serif;font-size:15px;line-height:1.55;">` +
    (safeCss ? `<style><![CDATA[${safeCss}]]></style>` : '') +
    `${innerXhtml}${footerXhtml}</div>`;
  const svgMarkup =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${pageW}" height="${pageH}" viewBox="0 0 ${pageW} ${pageH}">` +
    `<foreignObject x="0" y="0" width="${pageW}" height="${pageH}">${wrapperXhtml}</foreignObject>` +
    `</svg>`;
  const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
  const img = await loadImage(svgUrl);
  const canvas = document.createElement('canvas');
  canvas.width = pageW;
  canvas.height = pageH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas tidak tersedia.');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, pageW, pageH);
  ctx.drawImage(img, 0, 0, pageW, pageH);
  try {
    return canvasToCompactDataUrl(canvas, 0.84);
  } finally {
    releaseCanvas(canvas);
  }
}

function renderHtmlBlocksFallbackCanvas(
  doc: Document,
  title: string,
  pageW: number,
  pageH: number,
): string[] {
  const padX = 56;
  const padY = 52;
  const contentW = pageW - padX * 2;
  const maxY = pageH - 56;

  type BlockItem =
    | { kind: 'heading'; level: number; text: string }
    | { kind: 'paragraph'; text: string }
    | { kind: 'code'; text: string }
    | { kind: 'list-item'; text: string }
    | { kind: 'table'; rows: string[][] };

  const blocks: BlockItem[] = [];
  const collect = (parent: Element) => {
    for (const child of Array.from(parent.children)) {
      const tag = child.tagName.toLowerCase();
      if (tag === 'style' || tag === 'title') continue;
      if (/^h[1-6]$/.test(tag)) {
        const text = (child.textContent || '').replace(/\s+/g, ' ').trim();
        if (text) blocks.push({ kind: 'heading', level: Number(tag[1]), text });
      } else if (tag === 'p') {
        const text = (child.textContent || '').replace(/\s+/g, ' ').trim();
        if (text) blocks.push({ kind: 'paragraph', text });
      } else if (tag === 'pre') {
        const text = (child.textContent || '').trim();
        if (text) blocks.push({ kind: 'code', text });
      } else if (tag === 'ul' || tag === 'ol') {
        Array.from(child.querySelectorAll(':scope > li')).forEach((li, idx) => {
          const text = (li.textContent || '').replace(/\s+/g, ' ').trim();
          if (text) {
            blocks.push({
              kind: 'list-item',
              text: tag === 'ol' ? `${idx + 1}. ${text}` : `• ${text}`,
            });
          }
        });
      } else if (tag === 'table') {
        const rows = Array.from(child.querySelectorAll('tr')).map((tr) =>
          Array.from(tr.querySelectorAll('th, td')).map((cell) =>
            (cell.textContent || '').replace(/\s+/g, ' ').trim(),
          ),
        );
        if (rows.length > 0) blocks.push({ kind: 'table', rows });
      } else if (child.children.length > 0) {
        collect(child);
      } else {
        const text = (child.textContent || '').replace(/\s+/g, ' ').trim();
        if (text) blocks.push({ kind: 'paragraph', text });
      }
    }
  };
  collect(doc.body);
  if (blocks.length === 0) {
    const rawText = (doc.body.textContent || '').replace(/\s+/g, ' ').trim();
    blocks.push({ kind: 'paragraph', text: rawText || title });
  }

  const canvases: Array<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; y: number }> = [];
  const createPage = () => {
    const canvas = document.createElement('canvas');
    canvas.width = pageW;
    canvas.height = pageH;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, pageW, pageH);
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    const page = { canvas, ctx, y: padY };
    canvases.push(page);
    return page;
  };

  let page = createPage();
  const ensureSpace = (needed: number): boolean => {
    if (page.y + needed <= maxY) return true;
    if (canvases.length >= MAX_PAGES) return false;
    page = createPage();
    return true;
  };

  for (const block of blocks) {
    if (block.kind === 'heading') {
      const size = block.level === 1 ? 30 : block.level === 2 ? 24 : 20;
      const lineH = size + 10;
      page.ctx.font = `700 ${size}px "Plus Jakarta Sans", sans-serif`;
      const lines = wrapTextLines(page.ctx, block.text, contentW);
      if (!ensureSpace(lines.length * lineH + 14)) break;
      page.ctx.fillStyle = '#0f172a';
      for (const line of lines) {
        page.ctx.fillText(line, padX, page.y);
        page.y += lineH;
      }
      page.y += 12;
    } else if (block.kind === 'paragraph' || block.kind === 'list-item') {
      page.ctx.font = '400 17px "Plus Jakarta Sans", sans-serif';
      const indent = block.kind === 'list-item' ? 18 : 0;
      const lines = wrapTextLines(page.ctx, block.text, contentW - indent);
      const lineH = 26;
      for (const line of lines) {
        if (!ensureSpace(lineH)) break;
        page.ctx.fillStyle = '#1e293b';
        page.ctx.fillText(line, padX + indent, page.y);
        page.y += lineH;
      }
      page.y += block.kind === 'list-item' ? 6 : 12;
    } else if (block.kind === 'code') {
      page.ctx.font = '400 14px ui-monospace, SFMono-Regular, Menlo, monospace';
      const rawLines = block.text.split(/\r?\n/).slice(0, 24);
      const boxH = rawLines.length * 20 + 20;
      if (!ensureSpace(boxH)) break;
      page.ctx.fillStyle = '#f1f5f9';
      page.ctx.fillRect(padX, page.y, contentW, boxH);
      page.ctx.strokeStyle = '#cbd5e1';
      page.ctx.strokeRect(padX, page.y, contentW, boxH);
      page.ctx.fillStyle = '#0f172a';
      rawLines.forEach((line, idx) => {
        page.ctx.fillText(line.slice(0, 110), padX + 12, page.y + 10 + idx * 20);
      });
      page.y += boxH + 14;
    } else if (block.kind === 'table') {
      const colCount = Math.max(1, ...block.rows.map((r) => r.length));
      const colW = contentW / colCount;
      const lineH = 22;
      const pad = 8;
      for (let rIdx = 0; rIdx < block.rows.length; rIdx++) {
        const row = block.rows[rIdx];
        page.ctx.font = `${rIdx === 0 ? '600' : '400'} 15px "Plus Jakarta Sans", sans-serif`;
        const wrapped = row.map((c) => wrapTextLines(page.ctx, c, colW - pad * 2));
        const maxLines = Math.max(1, ...wrapped.map((l) => l.length));
        const rowH = maxLines * lineH + pad * 2;
        if (!ensureSpace(rowH)) break;
        for (let cIdx = 0; cIdx < colCount; cIdx++) {
          const x = padX + cIdx * colW;
          page.ctx.fillStyle = rIdx === 0 ? '#f1f5f9' : '#ffffff';
          page.ctx.fillRect(x, page.y, colW, rowH);
          page.ctx.strokeStyle = '#cbd5e1';
          page.ctx.strokeRect(x, page.y, colW, rowH);
          page.ctx.fillStyle = '#0f172a';
          (wrapped[cIdx] || []).forEach((line, lIdx) => {
            page.ctx.fillText(line, x + pad, page.y + pad + lIdx * lineH);
          });
        }
        page.y += rowH;
      }
      page.y += 14;
    }
  }

  const total = canvases.length;
  return canvases.map((p, idx) => {
    if (total > 1) {
      p.ctx.fillStyle = '#64748b';
      p.ctx.font = '500 14px "Plus Jakarta Sans", sans-serif';
      p.ctx.textAlign = 'right';
      p.ctx.fillText(`${idx + 1} / ${total}`, pageW - 36, pageH - 30);
    }
    const url = canvasToCompactDataUrl(p.canvas, 0.84);
    releaseCanvas(p.canvas);
    return url;
  });
}

async function parseHtmlToPages(
  rawHtml: string,
  fallbackTitle: string,
  onProgress?: (status: string) => void,
): Promise<ParsedDocumentResult> {
  onProgress?.('Membaca & membersihkan file HTML...');
  const parser = new DOMParser();
  const parsedDoc = parser.parseFromString(rawHtml, 'text/html');
  const htmlTitle = parsedDoc.title?.trim();
  const title = (htmlTitle || fallbackTitle || 'Dokumen HTML').slice(0, 80);

  sanitizeHtmlElement(parsedDoc.documentElement);

  const pageW = isUltraLowRamDevice() ? 960 : 1280;
  const pageH = isUltraLowRamDevice() ? 540 : 720;

  // Collect sanitized <style> blocks
  const styleTexts = Array.from(parsedDoc.querySelectorAll('style'))
    .map((s) => sanitizeCssText(s.textContent || ''))
    .filter(Boolean)
    .join('\n');

  // Remove <style> nodes from body before slicing blocks
  parsedDoc.querySelectorAll('body style').forEach((s) => s.remove());

  const serializer = new XMLSerializer();
  const slideNodes = Array.from(
    parsedDoc.body.querySelectorAll(':scope > section, :scope > .slide, :scope > .page, :scope > [data-slide]'),
  );

  let pageGroups: Node[][];
  if (slideNodes.length > 1) {
    pageGroups = slideNodes.slice(0, MAX_PAGES).map((n) => [n]);
  } else {
    const bodyChildren = Array.from(parsedDoc.body.childNodes).filter((node) => {
      if (node.nodeType === Node.TEXT_NODE) return Boolean(node.textContent?.trim());
      return node.nodeType === Node.ELEMENT_NODE;
    });
    if (bodyChildren.length === 0) {
      pageGroups = [[parsedDoc.createTextNode(title)]];
    } else {
      pageGroups = [];
      let currentGroup: Node[] = [];
      let currentH = 0;
      const maxContentH = pageH - 110;
      for (const child of bodyChildren) {
        const estH =
          child.nodeType === Node.ELEMENT_NODE
            ? estimateHtmlElementHeight(child as Element)
            : Math.max(24, Math.ceil((child.textContent?.trim().length || 0) / 95) * 24 + 12);
        if (currentGroup.length > 0 && currentH + estH > maxContentH && pageGroups.length < MAX_PAGES - 1) {
          pageGroups.push(currentGroup);
          currentGroup = [child];
          currentH = estH;
        } else {
          currentGroup.push(child);
          currentH += estH;
        }
      }
      if (currentGroup.length > 0) pageGroups.push(currentGroup);
    }
  }

  const rawBodyBg = (parsedDoc.body.getAttribute('bgcolor') || '#ffffff').trim();
  const safeBodyBg = /^#[0-9a-fA-F]{3,8}$|^[a-zA-Z]+$/.test(rawBodyBg) ? rawBodyBg : '#ffffff';

  const pages: string[] = [];
  let foreignObjectFailed = false;
  for (let i = 0; i < pageGroups.length && i < MAX_PAGES; i++) {
    onProgress?.(`Merender halaman HTML ${i + 1} / ${Math.min(pageGroups.length, MAX_PAGES)}...`);
    const container = parsedDoc.createElement('div');
    for (const node of pageGroups[i]) {
      container.appendChild(node.cloneNode(true));
    }
    const innerXhtml = serializer.serializeToString(container);
    try {
      const pageUrl = await renderHtmlPageViaForeignObject(
        styleTexts,
        safeBodyBg,
        innerXhtml,
        pageW,
        pageH,
        i + 1,
        Math.min(pageGroups.length, MAX_PAGES),
      );
      pages.push(pageUrl);
    } catch {
      foreignObjectFailed = true;
      break;
    }
  }

  if (foreignObjectFailed || pages.length === 0) {
    onProgress?.('Merender konten HTML dengan mode kompatibilitas...');
    const fallbackPages = renderHtmlBlocksFallbackCanvas(parsedDoc, title, pageW, pageH);
    return {
      title,
      fileType: 'html',
      aspectRatio: pageW / pageH,
      pages: fallbackPages,
    };
  }

  return {
    title,
    fileType: 'html',
    aspectRatio: pageW / pageH,
    pages,
  };
}
